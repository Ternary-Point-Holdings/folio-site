'use strict';

/*
 * The StudyNotebook portal: where a student gives the tutor their course.
 *
 * They sign in with the same account as on the tablet, name a course, and drop in its syllabus,
 * lecture notes and question sheets. Each file goes to their own folder in storage, a row in
 * "materials" says what it is, and the "course-reader" function has Claude read it. What Claude
 * took from it (topics, formulas, the questions it sets) is shown here and is what the tutor on
 * the tablet works from.
 *
 * Plain JavaScript, no build step. Everything the page shows that came from a file or from the
 * tutor is put in as text, never as HTML.
 */

const $ = (id) => document.getElementById(id);
const SVG_NS = 'http://www.w3.org/2000/svg';

const sb = supabase.createClient(STUDYNOTEBOOK.url, STUDYNOTEBOOK.key, {
  auth: { flowType: 'pkce', detectSessionInUrl: true, persistSession: true },
});

/** The three things a student can give the tutor, in the order the page shows them. */
const KINDS = {
  syllabus: { label: 'Syllabus', icon: 'icon-syllabus', blurb: 'What the course covers, and in what order.' },
  notes: { label: 'Lecture notes', icon: 'icon-notes', blurb: 'Slides or notes from your classes.' },
  questions: { label: 'Questions', icon: 'icon-questions', blurb: 'Problem sheets, homework and past papers.' },
};

/** The kinds of file the tutor can read, by the ending of the file's name. */
const TYPES = {
  pdf: 'application/pdf', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp',
  txt: 'text/plain', md: 'text/markdown',
};
const MAX_BYTES = 30 * 1024 * 1024;

// Files whose words can be taken out here and sent as plain text: Word, slides, web pages, and
// the code and data files a course hands out.
const CODE = /^(csv|tex|m|py|c|h|cpp|hpp|java|v|sv|vhd|vhdl|r|js|ts|asm|s|ipynb)$/;
const MEDIA = /^(mp4|mov|m4v|avi|mkv|webm|mp3|wav|m4a|aac|flac)$/;
const MAX_TEXT_BYTES = 400 * 1024;
const MAX_TEXT_CHARS = 300000;
const MIN_TEXT_CHARS = 40;

// A whole course at once: how many of its files are read, and how many at a time.
const MAX_ZIP_FILES = 200;
const AT_ONCE = 3;
const JUNK = /(^|\/)(__MACOSX\/|\.[^\/]*$)|thumbs\.db$|desktop\.ini$/i;
const ADMIN = /seating[ _-]?chart|accommodat/i;

/** A file left "reading" this long was interrupted (the page was closed, or the server gave up). */
const STALLED_MS = 4 * 60 * 1000;

const state = {
  user: null,
  courses: [],
  materials: [],
  current: null, // id of the course being shown
  busy: new Map(), // material id -> 'uploading' | 'reading', for work this page is doing right now
  picking: null, // which kind the file chooser was opened for
  // A whole course being added from a zip: { course, name, total, done, added, skipped: Map, finished }
  bulk: null,
  open: new Set(), // which groups of files are unfolded, in a course with too many to list flat
};

/** A course with more files than this lists them in folding groups. */
const FLAT_UP_TO = 12;

// ---- small helpers ------------------------------------------------------------------------

function element(tag, className, text) {
  const el = document.createElement(tag);
  if (className) el.className = className;
  if (text != null) el.textContent = text;
  return el;
}

function icon(name) {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('aria-hidden', 'true');
  const use = document.createElementNS(SVG_NS, 'use');
  use.setAttribute('href', `#${name}`);
  svg.append(use);
  return svg;
}

const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;

/** x^2 and x^(n+1) shown with a raised power, as the tutor's handwriting draws them. */
function mathsText(text) {
  const out = document.createDocumentFragment();
  const power = /\^(?:\(([^()]*)\)|(-?[0-9A-Za-z]+))/g;
  let last = 0;
  for (let match = power.exec(text); match; match = power.exec(text)) {
    out.append(text.slice(last, match.index), element('sup', '', match[1] || match[2]));
    last = match.index + match[0].length;
  }
  out.append(text.slice(last));
  return out;
}

let noticeTimer = 0;
function notice(text) {
  const el = $('notice');
  el.textContent = text;
  el.hidden = false;
  clearTimeout(noticeTimer);
  noticeTimer = setTimeout(() => { el.hidden = true; }, 7000);
}

/** The server's own words for what went wrong when a function call is refused. */
async function reason(error, fallback) {
  try {
    const body = await error.context.json();
    if (body && body.message) return body.message;
  } catch (e) { /* not a refusal with a body */ }
  return fallback;
}

// ---- signing in ---------------------------------------------------------------------------

$('sign-in').addEventListener('click', async () => {
  $('welcome-error').textContent = '';
  $('sign-in').disabled = true;
  const { error } = await sb.auth.signInWithOAuth({
    provider: 'google',
    options: { redirectTo: location.origin + location.pathname },
  });
  if (error) {
    $('welcome-error').textContent = 'Signing in with Google did not start. Please try again.';
    $('sign-in').disabled = false;
  }
});

$('sign-out').addEventListener('click', () => sb.auth.signOut());

function setUser(user) {
  const same = (state.user && state.user.id) === (user && user.id);
  state.user = user || null;
  $('welcome').hidden = Boolean(user);
  $('app').hidden = !user;
  if (!user) {
    state.courses = [];
    state.materials = [];
    state.current = null;
    $('sign-in').disabled = false;
    return;
  }
  $('who').textContent = user.email || '';
  if (!same) load();
}

// The library asks that nothing else of its own is called from inside this callback, hence the timeout.
sb.auth.onAuthStateChange((event, session) => setTimeout(() => setUser(session && session.user), 0));

// A failed return from Google leaves the reason in the address.
{
  const back = new URLSearchParams(location.search);
  const failed = back.get('error_description');
  if (failed) {
    $('welcome-error').textContent = failed;
    history.replaceState(null, '', location.pathname);
  }
}

// ---- loading ------------------------------------------------------------------------------

async function load() {
  const owner = state.user.id;
  const [courses, materials] = await Promise.all([
    sb.from('courses').select('id, title, created_at').eq('owner', owner).order('created_at'),
    sb.from('materials')
      .select('id, course_id, kind, title, path, mime, bytes, status, problem, digest, created_at, updated_at')
      .eq('owner', owner).order('created_at'),
  ]);
  if (courses.error || materials.error) {
    notice('Could not load your courses. Check the internet connection and reload the page.');
    return;
  }
  state.courses = courses.data;
  state.materials = materials.data;
  if (!state.courses.some((c) => c.id === state.current)) state.current = state.courses.length ? state.courses[0].id : null;
  render();
}

const materialsOf = (courseId) => state.materials.filter((m) => m.course_id === courseId);
const topicsIn = (list) => list.reduce((n, m) => n + ((m.digest && m.digest.topics) || []).length, 0);
const questionsIn = (list) => list.reduce((n, m) => n + ((m.digest && m.digest.questions) || []).length, 0);

// ---- drawing the page ---------------------------------------------------------------------

function render() {
  renderCourses();
  renderCourse();
}

function renderCourses() {
  const box = $('course-list');
  box.replaceChildren();
  for (const course of state.courses) {
    const mine = materialsOf(course.id);
    const button = element('button', 'course-button');
    button.type = 'button';
    button.setAttribute('aria-current', String(course.id === state.current));
    const topics = topicsIn(mine);
    button.append(
      element('b', '', course.title),
      element('span', '', mine.length ? `${plural(mine.length, 'file', 'files')} · ${plural(topics, 'topic', 'topics')}` : 'Nothing added yet'),
    );
    button.addEventListener('click', () => { state.current = course.id; render(); });
    box.append(button);
  }
}

function renderCourse() {
  const box = $('course');
  box.replaceChildren();
  const course = state.courses.find((c) => c.id === state.current);
  if (!course) {
    const blank = element('div', 'blank');
    const mark = icon('owl');
    mark.setAttribute('class', 'mark');
    blank.append(mark, element('b', '', 'Start with a course'), element('p', '', 'Name one on the left, for example "Calculus II". Or drop the whole course here as one zip.'));
    box.append(blank, wholeCourse(null));
    if (state.bulk) box.append(bulkPanel());
    $('new-course-title').focus();
    return;
  }

  const head = element('div', 'course-head');
  head.append(element('h1', '', course.title), element('span', 'grow'));
  const remove = element('button', 'quiet', 'Remove course');
  remove.type = 'button';
  remove.addEventListener('click', () => removeCourse(course));
  head.append(remove);
  box.append(head, element('p', 'lede', 'Add what your teacher gave you. Your tutor reads each file once, and from then on explains things and sets practice the way your course does.'));

  if (state.bulk && state.bulk.course === course.id) box.append(bulkPanel());
  box.append(wholeCourse(course));
  const tiles = element('div', 'tiles');
  for (const [kind, info] of Object.entries(KINDS)) tiles.append(tile(kind, info));
  box.append(tiles, element('p', 'formats', 'PDF, slides, Word, a photo or a text file, up to 30 MB each. From slides and Word files the words are read, not the pictures.'));

  const mine = materialsOf(course.id);
  if (!mine.length) return;
  const known = element('section', 'known');
  const ready = mine.filter((m) => m.status === 'ready');
  known.append(element('h2', '', 'What your tutor knows'));
  known.append(element('p', 'tally', ready.length
    ? `${plural(topicsIn(ready), 'topic', 'topics')} and ${plural(questionsIn(ready), 'question', 'questions')} from ${plural(ready.length, 'file', 'files')}.`
    : 'Nothing read yet.'));
  const files = element('div', 'files');
  if (mine.length <= FLAT_UP_TO) {
    for (const material of mine) files.append(fileCard(material));
  } else {
    // A whole course is too many files to read down a flat list: one folding group for each kind.
    for (const [kind, info] of Object.entries(KINDS)) {
      const group = mine.filter((m) => m.kind === kind);
      if (!group.length) continue;
      const fold = element('details', 'group');
      fold.open = state.open.has(kind);
      fold.addEventListener('toggle', () => { if (fold.open) state.open.add(kind); else state.open.delete(kind); });
      const unread = group.filter((m) => standing(m).kind === 'failed').length;
      const head = element('summary');
      head.append(
        element('b', '', info.label),
        element('span', '', `${plural(group.length, 'file', 'files')} · ${plural(topicsIn(group), 'topic', 'topics')} · ${plural(questionsIn(group), 'question', 'questions')}`),
      );
      if (unread) head.append(element('em', '', `${unread} not read`));
      fold.append(head);
      // Only an open group is filled in, so a course of a hundred files stays quick to redraw.
      if (fold.open) for (const material of group) fold.append(fileCard(material));
      files.append(fold);
    }
  }
  known.append(files);
  box.append(known);
}

/** One of the three places to drop a file: click it to choose one, or drag one onto it. */
function tile(kind, info) {
  const el = element('button', 'tile');
  el.type = 'button';
  const glyph = element('span', 'glyph');
  glyph.append(icon(info.icon));
  el.append(glyph, element('b', '', info.label), element('span', '', info.blurb), element('em', '', 'Choose a file or drop it here'));
  el.addEventListener('click', () => {
    state.picking = kind;
    $('picker').value = '';
    $('picker').click();
  });
  el.addEventListener('dragover', (event) => { event.preventDefault(); el.classList.add('over'); });
  el.addEventListener('dragleave', () => el.classList.remove('over'));
  el.addEventListener('drop', (event) => {
    event.preventDefault();
    el.classList.remove('over');
    for (const file of event.dataTransfer.files) upload(kind, file);
  });
  return el;
}

$('picker').addEventListener('change', () => {
  for (const file of $('picker').files) upload(state.picking, file);
});

/**
 * The place to drop a whole course: the zip a course site (Brightspace, Canvas, Moodle) gives
 * when asked to download everything. With no course open yet, the zip's name becomes the course.
 */
function wholeCourse(course) {
  const el = element('button', 'whole');
  el.type = 'button';
  const glyph = element('span', 'glyph');
  glyph.append(icon('icon-course'));
  const words = element('span', 'words');
  words.append(
    element('b', '', 'Add the whole course at once'),
    element('span', '', 'Drop the zip you downloaded from your course site. Your tutor sorts and reads everything in it.'),
  );
  el.append(glyph, words, element('em', '', 'Choose a zip'));
  const take = (file) => { if (file) addCourseZip(file, course); };
  el.addEventListener('click', () => {
    const picker = $('zip-picker');
    picker.value = '';
    picker.onchange = () => take(picker.files[0]);
    picker.click();
  });
  el.addEventListener('dragover', (event) => { event.preventDefault(); el.classList.add('over'); });
  el.addEventListener('dragleave', () => el.classList.remove('over'));
  el.addEventListener('drop', (event) => {
    event.preventDefault();
    el.classList.remove('over');
    take(event.dataTransfer.files[0]);
  });
  return el;
}

/** How adding a whole course is going, and at the end what was left out and why. */
function bulkPanel() {
  const bulk = state.bulk;
  const panel = element('section', 'bulk');
  const left = bulk.total - bulk.done;
  panel.append(element('b', '', bulk.finished
    ? `Added ${plural(bulk.added, 'file', 'files')} from "${bulk.name}"`
    : `Adding "${bulk.name}"`));
  if (!bulk.finished) {
    panel.append(element('p', '', bulk.total
      ? `Reading ${plural(bulk.total, 'file', 'files')}: ${bulk.done} done, ${left} to go. Keep this page open.`
      : 'Opening the zip.'));
    const bar = element('div', 'bar');
    const fill = element('i');
    fill.style.width = `${bulk.total ? Math.round((bulk.done / bulk.total) * 100) : 0}%`;
    bar.append(fill);
    panel.append(bar);
    // A big course takes a while. What has been read so far is kept if it is stopped.
    const stop = element('button', 'quiet', bulk.stopped ? 'Stopping after the files being read now' : 'Stop');
    stop.type = 'button';
    stop.disabled = Boolean(bulk.stopped);
    stop.addEventListener('click', () => { bulk.stopped = true; render(); });
    panel.append(stop);
    return panel;
  }
  const skipped = [...bulk.skipped].map(([why, n]) => `${n} ${why}`);
  panel.append(element('p', '', skipped.length
    ? `Left out: ${skipped.join(', ')}.`
    : 'Everything in it could be read.'));
  const done = element('button', 'quiet', 'Done');
  done.type = 'button';
  done.addEventListener('click', () => { state.bulk = null; render(); });
  panel.append(done);
  return panel;
}

// A file dropped beside a tile must not make the browser leave the page to show it.
window.addEventListener('dragover', (event) => event.preventDefault());
window.addEventListener('drop', (event) => event.preventDefault());

/** Where a file stands, as the student sees it. */
function standing(material) {
  const doing = state.busy.get(material.id);
  if (doing === 'uploading') return { kind: 'busy', text: 'Uploading' };
  if (doing === 'reading') return { kind: 'busy', text: 'Reading' };
  if (material.status === 'ready') return { kind: 'ready', text: 'Read' };
  if (material.status === 'failed') return { kind: 'failed', text: 'Not read', problem: material.problem || 'The tutor could not read this file.' };
  if (material.status === 'reading' && Date.now() - Date.parse(material.updated_at) < STALLED_MS) return { kind: 'busy', text: 'Reading' };
  if (material.status === 'reading') return { kind: 'failed', text: 'Not read', problem: 'Reading this file was interrupted.' };
  return { kind: 'failed', text: 'Not read yet', problem: '' };
}

function fileCard(material) {
  const card = element('article', 'file');
  const where = standing(material);

  const head = element('div', 'file-head');
  head.append(element('span', 'kind', KINDS[material.kind] ? KINDS[material.kind].label : 'File'), element('b', '', material.title), element('span', 'grow'));
  const status = element('span', `state ${where.kind}`);
  if (where.kind === 'busy') {
    const dots = element('span', 'dots');
    dots.append(element('i'), element('i'), element('i'));
    status.append(dots);
  }
  status.append(where.kind === 'ready' ? '✓ Read' : where.text);
  head.append(status);
  if (where.kind !== 'busy') {
    const remove = element('button', 'quiet', 'Remove');
    remove.type = 'button';
    remove.addEventListener('click', () => removeMaterial(material));
    head.append(remove);
  }
  card.append(head);

  if (where.kind === 'failed') {
    if (where.problem) card.append(element('p', 'problem', where.problem));
    const again = element('button', 'again', material.status === 'uploaded' ? 'Read it' : 'Try again');
    again.type = 'button';
    again.addEventListener('click', () => read(material));
    card.append(again);
    return card;
  }
  if (where.kind !== 'ready' || !material.digest) return card;

  const digest = material.digest;
  if (digest.summary) {
    const summary = element('p', 'summary');
    summary.append(mathsText(digest.summary));
    card.append(summary);
  }

  const topics = digest.topics || [];
  if (topics.length) {
    const found = element('details', 'found');
    found.append(element('summary', '', plural(topics.length, 'topic', 'topics')));
    const list = element('ul', 'topics');
    for (const topic of topics) {
      const row = element('li');
      const covers = element('p');
      covers.append(mathsText(topic.covers));
      row.append(element('b', '', topic.name), covers);
      if (topic.formulas && topic.formulas.length) {
        const formulas = element('div', 'formulas');
        for (const formula of topic.formulas) {
          const code = element('code');
          code.append(mathsText(formula));
          formulas.append(code);
        }
        row.append(formulas);
      }
      list.append(row);
    }
    found.append(list);
    card.append(found);
  }

  const questions = digest.questions || [];
  if (questions.length) {
    const found = element('details', 'found');
    found.append(element('summary', '', plural(questions.length, 'question', 'questions')));
    const list = element('ol', 'questions');
    for (const question of questions) {
      const row = element('li');
      const body = element('div');
      const text = element('p');
      text.append(mathsText(question.text));
      body.append(text);
      if (question.topic) body.append(element('small', '', question.topic));
      row.append(element('span', 'label', question.label), body);
      list.append(row);
    }
    found.append(list);
    card.append(found);
  }
  return card;
}

// ---- courses ------------------------------------------------------------------------------

$('new-course').addEventListener('submit', async (event) => {
  event.preventDefault();
  const input = $('new-course-title');
  const title = input.value.trim();
  if (!title) return;
  const { data, error } = await sb.from('courses').insert({ title }).select('id, title, created_at').single();
  if (error) {
    notice('Could not add the course. Please try again.');
    return;
  }
  input.value = '';
  state.courses.push(data);
  state.current = data.id;
  render();
});

async function removeCourse(course) {
  const mine = materialsOf(course.id);
  const warning = mine.length
    ? `Remove "${course.title}" and the ${plural(mine.length, 'file', 'files')} in it? Your tutor will forget this course. This can't be undone.`
    : `Remove "${course.title}"?`;
  if (!confirm(warning)) return;
  // The files first: once the course's rows are gone, nothing says where they were.
  // Material added through an assistant has no file behind it, only what was taken from it.
  const stored = mine.map((m) => m.path).filter(Boolean);
  if (stored.length) await sb.storage.from('materials').remove(stored);
  const { error } = await sb.from('courses').delete().eq('id', course.id);
  if (error) {
    notice('Could not remove the course. Please try again.');
    return;
  }
  state.courses = state.courses.filter((c) => c.id !== course.id);
  state.materials = state.materials.filter((m) => m.course_id !== course.id);
  state.current = state.courses.length ? state.courses[0].id : null;
  render();
}

// ---- files --------------------------------------------------------------------------------

/**
 * Adds one file to a course and has the tutor read it. Returns '' when it went in, or the reason
 * it was left out. When [quiet], the reason is only returned, for a caller adding many at once.
 */
async function upload(kind, original, courseId = state.current, quiet = false) {
  const course = state.courses.find((c) => c.id === courseId);
  if (!course || !KINDS[kind] || !original) return 'could not be added';
  const left = (why, words) => {
    if (!quiet) notice(words);
    return why;
  };
  const was = (original.name.split('.').pop() || '').toLowerCase();
  if (MEDIA.test(was)) return left('videos and recordings', `"${original.name}" is a recording. Your tutor reads documents, not video or sound.`);
  if (original.size > MAX_BYTES) return left('over 30 MB', `"${original.name}" is over 30 MB. Split it into smaller files.`);
  if (original.size === 0) return left('empty', `"${original.name}" is empty.`);
  const file = await readable(original.name, original);
  if (file === NOTHING) return left('with nothing to read in them', `"${original.name}" has no words in it to read.`);
  if (!file) {
    return left('of a kind it cannot read', /^(ppt|doc|key|pages|odt|odp|xlsx?)$/.test(was)
      ? `"${original.name}": save it as a PDF first, then add the PDF.`
      : `"${original.name}" is not a kind of file your tutor can read.`);
  }
  const ending = (file.name.split('.').pop() || '').toLowerCase();
  const mime = TYPES[ending];
  const name = file.name.replace(/\.[^.]+$/, '').slice(0, 120) || file.name;
  if (state.materials.some((m) => m.course_id === course.id && m.title === name && m.bytes === file.size)) {
    return left('already added', `"${original.name}" is already in this course.`);
  }

  const id = crypto.randomUUID();
  const material = {
    id, course_id: course.id, kind, title: name,
    path: `${state.user.id}/${course.id}/${id}.${ending}`, mime, bytes: file.size,
    status: 'uploaded', problem: '', digest: null, updated_at: new Date().toISOString(),
  };
  state.materials.push(material);
  state.busy.set(id, 'uploading');
  render();

  const stored = await sb.storage.from('materials').upload(material.path, file, { contentType: mime });
  if (stored.error) return dropped(material, `"${original.name}" could not be uploaded. Please try again.`, quiet);
  const row = { id, course_id: material.course_id, kind, title: material.title, path: material.path, mime, bytes: material.bytes };
  const saved = await sb.from('materials').insert(row);
  if (saved.error) {
    await sb.storage.from('materials').remove([material.path]);
    return dropped(material, `"${original.name}" could not be added. Please try again.`, quiet);
  }
  state.busy.delete(id);
  await read(material);
  return '';
}

/** An upload that did not get as far as being saved: take it off the page again. */
function dropped(material, why, quiet) {
  state.busy.delete(material.id);
  state.materials = state.materials.filter((m) => m.id !== material.id);
  render();
  if (!quiet) notice(why);
  return 'could not be uploaded';
}

// ---- making a file readable ---------------------------------------------------------------

/** What [readable] gives for a file of a kind it knows that turned out to have no words in it. */
const NOTHING = Symbol('nothing to read');

/**
 * A file as the tutor can take it: the file itself for a PDF, photo or text file, or a text file
 * of the words inside a Word document, a set of slides, a web page or a code file. Null for a
 * kind it cannot read at all.
 */
async function readable(name, blob) {
  const ending = (name.split('.').pop() || '').toLowerCase();
  // A file taken out of a zip has no type on it, and storage refuses a file it cannot place.
  if (TYPES[ending]) return blob instanceof File && blob.type === TYPES[ending] ? blob : new File([blob], name, { type: TYPES[ending] });
  let text = null;
  try {
    if (ending === 'docx') text = await wordText(blob);
    else if (ending === 'pptx') text = await slidesText(blob);
    else if (ending === 'html' || ending === 'htm') text = pageText(await blob.text());
    else if (CODE.test(ending) && blob.size <= MAX_TEXT_BYTES) text = await blob.text();
  } catch (e) {
    return NOTHING; // damaged, or not really what its name says
  }
  if (text == null) return null;
  text = text.replace(/\u0000/g, '').replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
  if (text.length < MIN_TEXT_CHARS) return NOTHING;
  return new File([text.slice(0, MAX_TEXT_CHARS)], `${name.replace(/\.[^.]+$/, '')}.txt`, { type: 'text/plain' });
}

/** The words of each paragraph in a piece of Office XML, one paragraph to a line. Equations keep their symbols. */
function paragraphs(xml, paragraphTag) {
  const doc = new DOMParser().parseFromString(xml, 'application/xml');
  const lines = [];
  for (const p of doc.getElementsByTagName(paragraphTag)) {
    let line = '';
    for (const el of p.getElementsByTagName('*')) {
      if (el.localName === 't') line += el.textContent;
      else if (el.localName === 'tab') line += ' ';
      else if (el.localName === 'br') line += ' ';
    }
    if (line.trim()) lines.push(line.trim());
  }
  return lines;
}

/** A Word document is a zip; its words are in word/document.xml. */
async function wordText(blob) {
  const zip = await JSZip.loadAsync(blob);
  const body = zip.file('word/document.xml');
  if (!body) throw new Error('not a Word document');
  return paragraphs(await body.async('string'), 'w:p').join('\n');
}

/** A set of slides is a zip with one file per slide; they are read in slide order. */
async function slidesText(blob) {
  const zip = await JSZip.loadAsync(blob);
  const slides = Object.keys(zip.files)
    .map((path) => ({ path, n: Number((/^ppt\/slides\/slide(\d+)\.xml$/.exec(path) || [])[1]) }))
    .filter((s) => s.n)
    .sort((a, b) => a.n - b.n);
  if (!slides.length) throw new Error('not a set of slides');
  const out = [];
  for (const slide of slides) {
    const lines = paragraphs(await zip.file(slide.path).async('string'), 'a:p');
    if (lines.length) out.push(`Slide ${slide.n}\n${lines.join('\n')}`);
  }
  return out.join('\n\n');
}

/** The words on a saved web page, without its scripts, styles and menus. */
function pageText(html) {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  for (const el of doc.querySelectorAll('script, style, noscript, nav, header, footer, svg')) el.remove();
  for (const el of doc.querySelectorAll('p, div, li, tr, h1, h2, h3, h4, h5, h6, br')) el.append('\n');
  return (doc.body ? doc.body.textContent : '') || '';
}

// ---- a whole course at once ---------------------------------------------------------------

/** What a file in a course most likely is, from its name and the folders it sits in. */
function kindOf(path) {
  const p = path.toLowerCase();
  if (/syllabus|course[ _-]?(outline|info|information|policy|policies|schedule|calendar)/.test(p)) return 'syllabus';
  if (/exam|midterm|\bfinals?\b|quiz|\btests?\b|homework|\bhw[ _-]?\d|problem[ _-]?set|\bps[ _-]?\d|assignment|practice|worksheet|exercise|tutorial|recitation|\blab[ _-]?\d|labs?\//.test(p)) return 'questions';
  return 'notes';
}

/** "ECE 301 - Fall 2026.zip" as the name of a course. */
function courseName(zipName) {
  return zipName.replace(/\.zip$/i, '').replace(/[_]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80) || 'My course';
}

/** Every file in a zip, including those in a zip inside it, as { path, blob() }. */
async function filesIn(zip, prefix, depth) {
  const out = [];
  for (const entry of Object.values(zip.files)) {
    if (entry.dir || JUNK.test(entry.name)) continue;
    const path = prefix + entry.name;
    if (/\.zip$/i.test(entry.name) && depth < 2) {
      try {
        out.push(...await filesIn(await JSZip.loadAsync(await entry.async('blob')), `${path.replace(/\.zip$/i, '')}/`, depth + 1));
      } catch (e) { /* a zip inside that will not open is left out with the rest it cannot read */ }
      continue;
    }
    out.push({ path, blob: () => entry.async('blob') });
  }
  return out;
}

/**
 * Adds everything readable in a course's zip. Files are sorted the way a person would read the
 * folder, sorted into syllabus, notes and questions by their names, and read a few at a time.
 */
async function addCourseZip(file, course) {
  if (state.bulk && !state.bulk.finished) return notice('A course is still being added. Wait for it to finish.');
  if (!/\.zip$/i.test(file.name)) return notice(`"${file.name}" is not a zip. Download the course as a zip from your course site.`);
  if (!window.JSZip) return notice('The part of this page that opens zips did not load. Reload the page and try again.');

  let into = course;
  if (!into) {
    const made = await sb.from('courses').insert({ title: courseName(file.name) }).select('id, title, created_at').single();
    if (made.error) return notice('Could not add the course. Please try again.');
    into = made.data;
    state.courses.push(into);
    state.current = into.id;
  }
  const bulk = { course: into.id, name: file.name, total: 0, done: 0, added: 0, skipped: new Map(), finished: false };
  state.bulk = bulk;
  render();
  const skip = (why) => bulk.skipped.set(why, (bulk.skipped.get(why) || 0) + 1);

  let found;
  try {
    found = await filesIn(await JSZip.loadAsync(file), '', 0);
  } catch (e) {
    state.bulk = null;
    render();
    return notice(`"${file.name}" could not be opened. Download it again and retry.`);
  }
  found.sort((a, b) => a.path.localeCompare(b.path, undefined, { numeric: true, sensitivity: 'base' }));
  for (let i = MAX_ZIP_FILES; i < found.length; i++) skip(`beyond the first ${MAX_ZIP_FILES}`);
  const queue = found.slice(0, MAX_ZIP_FILES);
  bulk.total = queue.length;
  render();

  let next = 0;
  const worker = async () => {
    while (next < queue.length && !bulk.stopped) {
      const item = queue[next++];
      const name = item.path.split('/').pop();
      let why;
      try {
        // Seating charts and exam arrangements are in every course download and teach nothing.
        why = ADMIN.test(item.path)
          ? 'about seating or exam arrangements'
          : await upload(kindOf(item.path), new File([await item.blob()], name), into.id, true);
      } catch (e) {
        why = 'that could not be opened';
      }
      if (why) skip(why); else bulk.added += 1;
      bulk.done += 1;
      render();
    }
  };
  await Promise.all(Array.from({ length: AT_ONCE }, worker));
  if (bulk.stopped && next < queue.length) bulk.skipped.set('not read because you stopped', queue.length - next);
  bulk.finished = true;
  render();
}

/** Has the tutor read a file, and shows what it took from it. */
async function read(material) {
  if (state.busy.has(material.id)) return;
  state.busy.set(material.id, 'reading');
  render();
  const { error } = await sb.functions.invoke('course-reader', { body: { material_id: material.id } });
  const problem = error ? await reason(error, 'The tutor could not read this file. Try again in a moment.') : '';
  // The row itself says how it ended, whatever happened to the reply on its way back.
  const fresh = await sb.from('materials')
    .select('id, course_id, kind, title, path, mime, bytes, status, problem, digest, created_at, updated_at')
    .eq('id', material.id).maybeSingle();
  state.busy.delete(material.id);
  const index = state.materials.findIndex((m) => m.id === material.id);
  if (index >= 0) {
    if (fresh.data) state.materials[index] = fresh.data;
    if (problem && state.materials[index].status !== 'ready') {
      state.materials[index] = { ...state.materials[index], status: 'failed', problem };
    }
  }
  render();
}

async function removeMaterial(material) {
  if (!confirm(`Remove "${material.title}"? Your tutor will forget what was in it.`)) return;
  if (material.path) await sb.storage.from('materials').remove([material.path]);
  const { error } = await sb.from('materials').delete().eq('id', material.id);
  if (error) {
    notice('Could not remove the file. Please try again.');
    return;
  }
  state.materials = state.materials.filter((m) => m.id !== material.id);
  render();
}
