'use strict';

/*
 * The page a student lands on when an assistant (Claude, ChatGPT) asks to use their
 * StudyNotebook. The assistant sends them to StudyNotebook's sign-in service, which sends them
 * here with the id of the request. They see who is asking and what it could do, and say yes or
 * no; either way they are sent back to the assistant with the answer.
 *
 * Nothing is allowed by opening this page. Only the Allow button does that.
 */

const $ = (id) => document.getElementById(id);

const sb = supabase.createClient(STUDYNOTEBOOK.url, STUDYNOTEBOOK.key, {
  auth: { flowType: 'pkce', detectSessionInUrl: true, persistSession: true },
});

// The request's id comes in the address. Signing in with Google leaves and comes back, so it is
// kept for the length of the visit in case the return address loses it.
const KEPT = 'studynotebook.consent';
const asked = new URLSearchParams(location.search).get('authorization_id');
if (asked) sessionStorage.setItem(KEPT, asked);
const request = asked || sessionStorage.getItem(KEPT);

function show(part) {
  for (const id of ['waiting', 'sign-in-first', 'asking', 'nothing']) $(id).hidden = id !== part;
}

function nothing(title, text) {
  if (title) $('nothing-title').textContent = title;
  if (text) $('nothing-text').textContent = text;
  show('nothing');
}

/** Sends the student back to the assistant with their answer. */
function leave(address) {
  sessionStorage.removeItem(KEPT);
  location.replace(address);
}

/** The site a request returns to, e.g. "claude.ai": the honest sign of who is really asking. */
function host(address) {
  try {
    return new URL(address).host;
  } catch (e) {
    return '';
  }
}

async function decide(allow) {
  $('problem').textContent = '';
  $('allow').disabled = true;
  $('deny').disabled = true;
  const { data, error } = allow
    ? await sb.auth.oauth.approveAuthorization(request)
    : await sb.auth.oauth.denyAuthorization(request);
  if (error || !data || !data.redirect_url) {
    $('problem').textContent = 'That did not go through. Go back to your assistant and connect again.';
    $('allow').disabled = false;
    $('deny').disabled = false;
    return;
  }
  leave(data.redirect_url);
}

async function ask(user) {
  const { data, error } = await sb.auth.oauth.getAuthorizationDetails(request);
  if (error || !data) {
    sessionStorage.removeItem(KEPT);
    return nothing('This request has run out', 'Requests to connect last a few minutes. Go back to your assistant and connect StudyNotebook again.');
  }
  // Already allowed for this assistant: there is nothing new to ask.
  if (!('authorization_id' in data) && data.redirect_url) return leave(data.redirect_url);

  const name = (data.client && (data.client.name || data.client.client_name)) || 'An assistant';
  $('client').textContent = name;
  const back = host(data.redirect_uri || (data.client && data.client.uri) || '');
  $('returns').textContent = back ? 'The request comes from ' + back + '.' : '';
  $('who').textContent = 'Signed in as ' + (user.email || 'you') + '. You can remove it again in your assistant\'s settings.';
  show('asking');
}

$('allow').addEventListener('click', () => decide(true));
$('deny').addEventListener('click', () => decide(false));

$('sign-in').addEventListener('click', async () => {
  $('problem').textContent = '';
  $('sign-in').disabled = true;
  const { error } = await sb.auth.signInWithOAuth({
    provider: 'google',
    options: { redirectTo: location.origin + location.pathname },
  });
  if (error) {
    $('problem').textContent = 'Signing in with Google did not start. Please try again.';
    $('sign-in').disabled = false;
  }
});

let settled = false;

/** Called once the page knows whether someone is signed in. */
function start(user) {
  if (settled) return;
  if (!request) return nothing();
  if (!user) return show('sign-in-first');
  settled = true;
  ask(user);
}

// The library asks that nothing else of its own is called from inside this callback, hence the timeout.
sb.auth.onAuthStateChange((event, session) => setTimeout(() => start(session && session.user), 0));
