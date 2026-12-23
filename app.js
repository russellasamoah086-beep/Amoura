'use strict';

// Everything you see on screen. Text from other people is only ever inserted as
// plain text (never as HTML), so nobody can sneak code into your page.

const clientId = Array.from(crypto.getRandomValues(new Uint8Array(12)), (n) => n.toString(16).padStart(2, '0')).join('');

let state = null;      // what the server last told us about "me"
let view = 'chats';    // chats | groups | friends (People) | me (You) | profile | admin
let peopleTab = 'friends'; // People page: friends | nearby
let youTab = 'gallery';    // You page: gallery | settings
let chatWith = null;
let inboxSearch = '';   // what is typed in the inbox search box
let inboxFilter = 'all'; // all | unread
let inboxParts = null;  // inbox pieces we update in place
let replyingTo = null;  // the message being answered
let groupWith = null;   // username of the open conversation
let showArchivedChats = false;
let showArchivedGroups = false;
let profileName = null;
let messages = [];     // messages of the open conversation
let stream = null;     // live event stream
let chatParts = null;  // pieces of the open chat we update in place
let recorder = null;   // active voice-note recording
let shownOnce = null;  // temporary URL of a view-once picture
let drafts = {};       // unsaved edits on the You page, kept across redraws
let installPrompt = null; // the browser's "install this app" offer, when it makes one
let pushReady = false;
const CHAT_BACKGROUNDS = [
  ['Forest', '#173a2f'], ['Ocean', '#203c62'], ['Plum', '#512e4a'],
  ['Amber', '#51402a'], ['Slate', '#37424b'],
];
let shownBackgroundRequest = null;

// ------------------------------------------------------------ tiny helpers ---

// h('div', { class: 'x', onclick: fn }, 'text', otherNode)
function h(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (key.startsWith('on')) node.addEventListener(key.slice(2), value);
    else if (key === 'class') node.className = value;
    else if (key in node) node[key] = value;
    else node.setAttribute(key, value);
  }

  node.append(...children.flat(Infinity).filter((c) => c !== null && c !== undefined && c !== false));
  return node;
}

function vibrationEnabled() {
  try { return localStorage.getItem('amoura-vibrate') !== 'off'; } catch { return true; }
}

async function requestMediaPermission(kind) {
  if (!navigator.mediaDevices?.getUserMedia) {
    throw new Error('Camera and microphone access need HTTPS and a supported browser.');
  }
  let stream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({
      audio: kind === 'microphone',
      video: kind === 'camera',
    });
    toast(`${kind === 'camera' ? 'Camera' : 'Microphone'} allowed. Change saved access in your browser or device settings.`);
  } catch (error) {
    if (error.name === 'NotAllowedError' || error.name === 'SecurityError') {
      throw new Error(`Allow ${kind} access in your browser or device settings to use it in Amoura.`);
    }
    throw error;
  } finally {
    stream?.getTracks().forEach((track) => track.stop());
  }
}

function deviceAccessBox() {
  return h('div', { class: 'box' },
    h('h3', {}, 'Camera, microphone and photos'),
    h('p', { class: 'muted' }, 'Amoura asks for camera or microphone access only when you choose a call, camera or voice feature. Your browser or device may offer one-time or remembered access; change it later in its site permissions.'),
    h('div', { class: 'row' },
      btn('Check camera access', () => requestMediaPermission('camera')),
      btn('Check microphone access', () => requestMediaPermission('microphone'))),
    h('p', { class: 'muted' }, 'Photos and videos open in your device’s file/gallery picker when you tap an upload button. Browsers do not let websites keep permanent access to your entire gallery; choose files each time.'));
}

function passwordField(props = {}) {
  const input = h('input', { ...props, type: 'password' });
  const toggle = h('button', {
    type: 'button', class: 'password-toggle',
    'aria-label': 'Show password', title: 'Show password',
  },
    h('span', { class: 'glasses-icon', 'aria-hidden': 'true' },
      h('span', { class: 'glasses-lens' }),
      h('span', { class: 'glasses-lens' })));
  toggle.addEventListener('click', () => {
    const showing = input.type === 'text';
    input.type = showing ? 'password' : 'text';
    toggle.classList.toggle('password-visible', !showing);
    toggle.setAttribute('aria-label', showing ? 'Show password' : 'Hide password');
    toggle.title = showing ? 'Show password' : 'Hide password';
  });
  const field = h('div', { class: 'password-field' }, input, toggle);
  Object.defineProperty(field, 'value', {
    get: () => input.value,
    set: (value) => { input.value = value; },
  });
  return field;
}

function applyViewportFit() {
  const viewport = window.visualViewport;
  // Pinch-zooming must not shrink the layout, so undo the zoom factor.
  const height = viewport ? viewport.height * (viewport.scale || 1) : window.innerHeight;
  document.documentElement.style.setProperty('--app-height', `${Math.round(height)}px`);
}

applyViewportFit();
window.addEventListener('resize', applyViewportFit);
if (window.visualViewport) {
  window.visualViewport.addEventListener('resize', applyViewportFit);
  window.visualViewport.addEventListener('scroll', applyViewportFit);
}

async function api(url, { method = 'GET', body, file, retries = 0, timeoutMs = 0 } = {}) {
  const headers = { 'X-Amoura': '1' };
  let payload;
  if (file) {
    headers['Content-Type'] = file.type || 'application/octet-stream';
    payload = file;
  } else if (body) {
    headers['Content-Type'] = 'application/json';
    payload = JSON.stringify(body);
  }
  let response;
  for (let attempt = 0; ; attempt += 1) {
    try {
      response = await fetch(url, {
        method, headers, body: payload, redirect: 'error',
        ...(timeoutMs && typeof AbortSignal.timeout === 'function' ? { signal: AbortSignal.timeout(timeoutMs) } : {}),
      });
    } catch (error) {
      if (attempt < retries && (error instanceof TypeError || error.name === 'TimeoutError')) {
        await new Promise((resolve) => setTimeout(resolve, 500 * (2 ** attempt)));
        continue;
      }
      if (attempt > 0 && (error instanceof TypeError || error.name === 'TimeoutError')) {
        throw new TypeError('Amoura is taking longer than usual to respond. Please try again; you are still on this page.');
      }
      throw error;
    }
    // Anything without our mark came from the host while the server is asleep or down.
    const notOurs = !response.headers.get('x-amoura-app') && (response.ok || [502, 503, 504].includes(response.status));
    if (attempt < retries && (notOurs || [502, 503, 504].includes(response.status))) {
      await response.body?.cancel();
      await new Promise((resolve) => setTimeout(resolve, 500 * (2 ** attempt)));
      continue;
    }
    if (notOurs) {
      await response.body?.cancel();
      throw new TypeError('Amoura is waking up. Please try again in a moment.');
    }
    break;
  }
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    if (retries && [502, 503, 504].includes(response.status)) {
      throw new TypeError('Amoura is taking longer than usual to respond. Please try again; you are still on this page.');
    }
    if (response.status === 401 && state) signedOut();
    throw new Error(data.error || 'Something went wrong.');
  }
  return data;
}

// Waits until our own server answers, calling onWaiting each time it has not.
async function whenAwake(onWaiting) {
  for (let tries = 1; ; tries += 1) {
    try {
      const response = await fetch('/api/state', {
        headers: { 'X-Amoura': '1' },
        ...(typeof AbortSignal.timeout === 'function' ? { signal: AbortSignal.timeout(8000) } : {}),
      });
      await response.body?.cancel();
      if (response.headers.get('x-amoura-app') && ![502, 503, 504].includes(response.status)) return;
    } catch { /* not reachable yet */ }
    onWaiting(tries);
    await new Promise((resolve) => setTimeout(resolve, 2500));
  }
}

let toastTimer;
function toast(text) {
  const box = document.getElementById('toast');
  box.textContent = text;
  box.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { box.hidden = true; }, 4000);
}

// Runs an action and shows any problem to the person instead of failing quietly.
const attempt = (action) => async (...args) => {
  try { await action(...args); } catch (error) { toast(error.message); }
};

const post = (url, body = {}, options = {}) => api(url, { method: 'POST', body, ...options });
const btn = (label, action, cls = '', title = '') =>
  h('button', { type: 'button', class: cls, title, onclick: attempt(action) }, label);

function avatar(person, big = false) {
  return h('div', { class: big ? 'avatar big' : 'avatar' },
    person.avatar
      ? h('img', { src: person.avatar, alt: '' })
      : h('div', { class: 'initial' }, (Array.from(person.name)[0] || '?').toUpperCase()),
    h('span', {
      class: `dot ${person.online ? 'online' : 'offline'}`,
      title: person.online ? 'Online' : 'Offline',
      'data-presence': person.username,
    }));
}

function personRow(person, subtitle, actions = [], onclick = () => openProfile(person.username)) {
  return h('div', {
    class: `person clickable${view === 'chats' && chatWith === person.username ? ' selected' : ''}`,
    onclick,
  },
    avatar(person),
    h('div', { class: 'grow' },
      h('div', {}, h('strong', {}, person.name)),
      h('div', { class: 'muted' }, subtitle || `@${person.username}`)),
    h('div', { class: 'row', onclick: (e) => e.stopPropagation() }, actions));
}

function mediaElement(url, type, { zoom = true } = {}) {
  if (type.startsWith('video/')) return h('video', { src: url, controls: true, playsInline: true, preload: 'metadata' });
  if (type.startsWith('audio/')) return h('audio', { src: url, controls: true, preload: 'metadata' });
  return h('img', {
    src: url, alt: 'Shared picture', class: zoom ? 'zoom' : '',
    onclick: zoom ? () => openModal(h('img', { src: url, alt: 'Shared picture' })) : () => {},
  });
}

// Opens the file chooser and uploads whatever the person picks.
function pickFile(accept, getParams, sent) {
  const input = h('input', { type: 'file', accept });
  input.onchange = attempt(async () => {
    const file = input.files[0];
    if (!file) return;
    const params = getParams(file);
    if (!params) return;
    params.name = params.name || file.name;
    toast('Uploading…');
    await api(`/api/upload?${new URLSearchParams(params)}`, { method: 'POST', file });
    toast('Uploaded');
    sent?.();
    if (params.purpose !== 'message') await refresh();
  });
  input.click();
}

function openModal(...content) {
  const layer = document.getElementById('modal-layer');
  layer.replaceChildren(h('div', { class: 'modal' }, content, h('p', {}), btn('Close', closeModal)));
  layer.hidden = false;
}

function closeModal() {
  const layer = document.getElementById('modal-layer');
  layer.replaceChildren();
  layer.hidden = true;
  if (shownOnce) URL.revokeObjectURL(shownOnce);
  shownOnce = null;
}

const friendOf = (username) => state.friends.find((f) => f.username === username);
const friendDo = async (username, action) => {
  await post(`/api/friends/${username}`, { action });
  if (action === 'request') toast('Friend request sent');
  await refresh();
};

async function toggleImportant(username) {
  await post(`/api/friends/${username}`, { action: 'important' });
  await refresh();
}

async function restorePushSubscription() {
  if (!state?.me.pushEnabled || !('serviceWorker' in navigator) || !('PushManager' in window)
    || !('Notification' in window) || Notification.permission !== 'granted') return;
  const registration = await navigator.serviceWorker.ready;
  const subscription = await registration.pushManager.getSubscription();
  pushReady = Boolean(subscription);
  if (subscription) {
    await post('/api/push-subscription', { action: 'subscribe', subscription: subscription.toJSON() });
  }
  if (view === 'me' && youTab === 'settings') render();
}

async function removePushSubscription() {
  if (!('serviceWorker' in navigator) || !('PushManager' in window)) return;
  const registration = await navigator.serviceWorker.ready;
  const subscription = await registration.pushManager.getSubscription();
  if (subscription) {
    await post('/api/push-subscription', { action: 'unsubscribe', endpoint: subscription.endpoint });
    await subscription.unsubscribe();
  }
  pushReady = false;
}

function importantButton(person) {
  const important = Boolean(person.important);
  return btn(important ? '★' : '☆', () => toggleImportant(person.username), 'quiet priority-star',
    important ? 'Remove from important friends' : 'Mark as an important friend');
}

// ---------------------------------------------------------------- sign in ---

function showCard(...content) {
  document.getElementById('root').replaceChildren(h('div', { class: 'welcome' }, content));
}

function renderWelcome(mode = 'signin') {
  if (mode === 'forgot') return renderForgot();
  const joining = mode === 'join';
  const username = h('input', { name: 'username', required: true, maxLength: 20, autocomplete: 'username' });
  const name = h('input', { name: 'name', maxLength: 40 });
  const email = h('input', { name: 'email', type: 'email', required: joining, maxLength: 120, autocomplete: 'email', placeholder: 'you@gmail.com' });
  const password = passwordField({
    required: true, minLength: joining ? 8 : 1,
    autocomplete: joining ? 'new-password' : 'current-password',
  });
  const adult = h('input', { type: 'checkbox', required: joining });

  const form = h('form', {
    onsubmit: attempt(async (event) => {
      event.preventDefault();
      const endpoint = joining ? '/api/register' : '/api/login';
      // If the server dozed off while the form was open, wait here and keep what was typed.
      const submit = event.target.querySelector('button[type=submit]');
      const label = submit.textContent;
      if (submit.disabled) return;
      submit.disabled = true;
      try {
        await whenAwake(() => { submit.textContent = 'Waking Amoura up…'; });
      } finally {
        submit.disabled = false;
        submit.textContent = label;
      }
      await post(endpoint, {
        username: username.value, name: name.value, email: email.value,
        password: password.value, adult: adult.checked,
      }, joining ? {} : { retries: 4, timeoutMs: 15000 });
      await start();
    }),
  },
    h('label', {}, joining ? 'Pick a username (others search for this)' : 'Username', username),
    joining && h('label', {}, 'Display name', name),
    joining
      ? h('label', {}, 'Recovery email (saved to this username for password resets)', email)
      : h('label', {}, 'Recovery email (optional; saved if this account has none)', email),
    h('label', {}, 'Password', password),
    joining && h('label', { class: 'check' }, adult, 'I am 18 or older'),
    h('button', { type: 'submit', class: 'primary' }, joining ? 'Create account' : 'Sign in'));

  showCard(
    h('h1', {}, 'Amoura'),
    h('p', { class: 'muted' }, 'Chat, call and share a little about yourself.'),
    form,
    !joining && btn('Forgot your password?', () => renderWelcome('forgot'), 'quiet'),
    btn(joining ? 'I already have an account' : 'New here? Create an account', () => renderWelcome(joining ? 'signin' : 'join'), 'quiet'));
}

function renderForgot() {
  const username = h('input', { required: true, maxLength: 20, autocomplete: 'username' });
  const email = h('input', { type: 'email', required: true, maxLength: 120, autocomplete: 'email', placeholder: 'you@gmail.com' });
  const form = h('form', {
    onsubmit: attempt(async (event) => {
      event.preventDefault();
      const { message } = await post('/api/forgot-password', { username: username.value, email: email.value });
      const normalizedUsername = username.value.trim().toLowerCase().replace(/^@/, '');
      history.pushState(null, '', `/reset-password?username=${encodeURIComponent(normalizedUsername)}`);
      renderResetCode(normalizedUsername, message, email.value.trim());
    }),
  },
    h('label', {}, 'Your username', username),
    h('label', {}, 'Recovery email / Gmail address', email),
    h('button', { type: 'submit', class: 'primary' }, 'Email me a reset code'));
  showCard(
    h('h1', {}, 'Reset password'),
    h('p', { class: 'muted' }, 'Enter the email saved to your username. If they match, we will send the reset code to that address. If you created your account before recovery email was required, sign in with your email address to save it first.'),
    form,
    btn('Back to sign in', () => renderWelcome(), 'quiet'));
}

function renderResetCode(username, message = '', recipient = '') {
  const deliveryMessage = recipient
    ? `If the username and email match, the code will be sent to ${recipient}. It expires in one hour; check your inbox and spam folder.`
    : message || `Enter the six-digit code sent to the recovery email for @${username}. It expires in one hour.`;
  const code = h('input', {
    required: true, inputMode: 'numeric', pattern: '[0-9]{6}', maxLength: 6,
    autocomplete: 'one-time-code', placeholder: '6-digit code',
  });
  const password = passwordField({ required: true, minLength: 8, autocomplete: 'new-password' });
  const confirm = passwordField({ required: true, minLength: 8, autocomplete: 'new-password' });
  const form = h('form', {
    onsubmit: attempt(async (event) => {
      event.preventDefault();
      if (password.value !== confirm.value) throw new Error('Passwords do not match.');
      await post('/api/reset-code', { username, code: code.value, password: password.value });
      history.replaceState(null, '', '/');
      renderWelcome();
      toast('Password reset. Sign in with your new password.');
    }),
  },
    h('label', {}, 'Six-digit code from your email', code),
    h('label', {}, 'New password (at least 8 characters)', password),
    h('label', {}, 'Confirm new password', confirm),
    h('button', { type: 'submit', class: 'primary' }, 'Reset password'));
  showCard(
    h('h1', {}, 'Verify and reset password'),
    h('p', { class: 'muted' }, deliveryMessage),
    form,
    btn('Back to sign in', () => { history.replaceState(null, '', '/'); renderWelcome(); }, 'quiet'));
}

function renderReset(token) {
  const password = passwordField({ required: true, minLength: 8, autocomplete: 'new-password' });
  const confirm = passwordField({ required: true, minLength: 8, autocomplete: 'new-password' });
  const form = h('form', {
    onsubmit: attempt(async (event) => {
      event.preventDefault();
      if (password.value !== confirm.value) throw new Error('Passwords do not match.');
      await post('/api/reset-password', { token, password: password.value });
      history.replaceState(null, '', '/');
      renderWelcome();
      toast('Password reset, please sign in');
    }),
  },
    h('label', {}, 'New password (at least 8 characters)', password),
    h('label', {}, 'Confirm new password', confirm),
    h('button', { type: 'submit', class: 'primary' }, 'Save new password'));
  showCard(h('h1', {}, 'Choose a new password'), form);
}

// Our own waiting screen, shown until the server is ready.
function renderWaking(tries = 0) {
  showCard(
    h('h1', {}, 'Amoura'),
    h('div', { class: 'spinner', 'aria-hidden': 'true' }),
    h('p', { role: 'status' }, navigator.onLine === false ? 'You seem to be offline.' : tries ? 'Waking things up…' : 'Opening Amoura…'),
    h('p', { class: 'muted' }, tries > 24
      ? 'This is taking longer than usual. We will keep trying, so you can leave this open.'
      : 'This can take up to a minute. It opens by itself.'));
}

function renderOffline() {
  showCard(
    h('h1', {}, 'Amoura'),
    h('p', {}, 'You seem to be offline.'),
    h('p', { class: 'muted' }, 'Check your connection and try again.'),
    btn('Try again', start, 'primary'));
}

function signedOut() {
  stream?.close();
  stream = null;
  Calls.hangUp();
  GroupCalls.leave().catch(() => {});
  closeModal();
  stopRecording(false);
  state = null;
  drafts = {};
  chatWith = null;
  groupWith = null;
  chatParts = null;
  view = 'chats';
  renderWelcome();
}

// ------------------------------------------------------------------ icons ---

// Simple line icons. These are fixed drawings of our own, never anything a person typed.
const ICONS = {
  versus: 'M7 4v16M3 8l4-4 4 4M17 20V4M13 16l4 4 4-4',
  sticker: 'M14 3H6a3 3 0 0 0-3 3v12a3 3 0 0 0 3 3h12a3 3 0 0 0 3-3v-8zM14 3v4a3 3 0 0 0 3 3h4M8 14s1.500 2 4 2 4-2 4-2M8.500 9h.01',
  reply: 'M9 14L4 9l5-5M4 9h10a6 6 0 0 1 6 6v5',
  close: 'M6 6l12 12M18 6L6 18',
  chats: 'M21 11.5a8.5 8.5 0 0 1-12.3 7.6L3 21l1.9-5.7A8.5 8.5 0 1 1 21 11.5z',
  groups: 'M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM2 21v-1a6 6 0 0 1 6-6h2a6 6 0 0 1 6 6v1M16 3.3a4 4 0 0 1 0 7.4M18 14.3a6 6 0 0 1 4 5.7v1',
  you: 'M12 12a4.5 4.5 0 1 0 0-9 4.5 4.5 0 0 0 0 9zM4 21a8 8 0 0 1 16 0',
  friends: 'M10 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM3 21v-1a6 6 0 0 1 6-6h2a6 6 0 0 1 4 1.5M19 14v6M16 17h6',
  admin: 'M12 3l8 3v6c0 5-3.5 8-8 9-4.500-1-8-4-8-9V6z',
  back: 'M19 12H5M11 18l-6-6 6-6',
  call: 'M5 4h4l2 5-2.500 1.500a11 11 0 0 0 5 5L15 13l5 2v4a2 2 0 0 1-2 2A16 16 0 0 1 3 6a2 2 0 0 1 2-2z',
  video: 'M3 7a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2zM16 10l5-3v10l-5-3',
  background: 'M5 4h14a1 1 0 0 1 1 1v14a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1zM4 16l5-5 4 4 2-2 5 5M15 8.500h.01',
  plus: 'M12 5v14M5 12h14',
  mic: 'M12 3a3 3 0 0 0-3 3v5a3 3 0 0 0 6 0V6a3 3 0 0 0-3-3zM5 11a7 7 0 0 0 14 0M12 18v3',
  stop: 'M7 7h10v10H7z',
  send: 'M4 4l17 8-17 8 3-8zM7 12h14',
};

function icon(name) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('class', 'icon');
  svg.setAttribute('aria-hidden', 'true');
  const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  path.setAttribute('d', ICONS[name]);
  svg.append(path);
  return svg;
}

// A button that shows only an icon, with a spoken name for screen readers.
function iconBtn(name, label, action, cls = '') {
  const button = btn(icon(name), action, `icon-btn ${cls}`, label);
  button.setAttribute('aria-label', label);
  return button;
}

// ------------------------------------------------------------- app frame ---

const TITLES = {
  chats: 'Amoura', groups: 'Groups', friends: 'Mutuals',
  me: 'You', profile: 'Profile', admin: 'Admin',
};

const tabCounts = () => ({
  chats: state.friends.reduce((sum, f) => sum + f.unread, 0),
  groups: (state.groups || []).length,
  friends: state.incoming.length,
  admin: state.me.admin ? state.openReports : 0,
});

const badge = (count) => (count ? h('span', { class: 'badge' }, String(count)) : null);

function goTo(id) {
  view = id;
  chatWith = null;
  groupWith = null;
  render();
}

function render() {
  stopRecording(false); // leaving a screen cancels a recording, so nothing is sent by surprise
  const counts = tabCounts();
  // "long" is the desktop sidebar wording, "short" fits under an icon on a phone.
  const tab = (id, long, short = long, cls = '') => h('button', {
    type: 'button',
    class: `tab ${cls}${view === id ? ' active' : ''}`,
    'data-tab': id,
    onclick: () => goTo(id),
  },
    icon(id === 'me' ? 'you' : id),
    h('span', { class: 'long' }, long),
    h('span', { class: 'short' }, short),
    badge(counts[id]));

  const topbar = h('header', { class: 'topbar' },
    view === 'profile' ? iconBtn('back', 'Back', () => goTo('friends')) : null,
    h('strong', { class: 'grow' }, TITLES[view]),
    state.me.admin ? h('button', {
      type: 'button', class: `icon-btn${view === 'admin' ? ' active' : ''}`, 'data-tab': 'admin',
      'aria-label': 'Admin', title: 'Admin', onclick: () => goTo('admin'),
    }, icon('admin'), badge(counts.admin)) : null);

  // An open conversation takes the whole phone screen.
  const inChat = (view === 'chats' && !!chatWith && !!friendOf(chatWith))
    || (view === 'groups' && (state.groups || []).some((g) => g.id === groupWith));

  const main = h('main', {});
  document.getElementById('root').replaceChildren(h('div', { class: inChat ? 'shell in-chat' : 'shell' },
    topbar,
    h('nav', { 'aria-label': 'Main' },
      h('div', { class: 'brand' }, 'Amoura'),
      tab('chats', 'Chats'),
      tab('groups', 'Groups & communities', 'Groups'),
      tab('friends', 'Mutuals'),
      tab('me', 'You'),
      state.me.admin ? tab('admin', 'Admin', 'Admin', 'top-only') : null),
    main));

  chatParts = null;
  replyingTo = null;
  const views = { chats: renderChats, groups: renderGroups, friends: renderPeople, me: renderYou, profile: renderProfile, admin: renderAdmin };
  attempt(views[view])(main);
}

// Re-reads data and redraws, without wiping a half-typed message.
let refreshCount = 0;
async function refresh() {
  const mine = ++refreshCount;
  const fresh = await api('/api/state');
  if (mine !== refreshCount || !state) return; // a newer refresh is on its way
  state = fresh;

  if (chatWith && !friendOf(chatWith)) chatWith = null;
  if (view === 'groups' && groupWith && chatParts) { return updateGroupChat(); }
  if (view === 'chats' && chatWith && chatParts) {
    const current = chatParts;
    drawInbox();
    const data = await api(`/api/messages/${chatWith}`);
    if (chatParts !== current) return;
    messages = data.messages;
    chatParts.settings = data.settings || chatParts.settings;
    chatParts.titleNode.textContent = chatParts.settings.title || chatParts.defaultTitle;
    const friend = friendOf(chatWith);
    if (friend) {
      const nextAvatar = avatar({ ...friend, avatar: chatParts.settings.image || friend.avatar });
      chatParts.avatarNode.replaceWith(nextAvatar);
      chatParts.avatarNode = nextAvatar;
    }
    updatePinnedBanner(data.pinnedMessage || null, data.settings?.pinnedMessageId);
    drawMessages();
    return updateBadges();
  }
  if (view === 'chats' && document.activeElement?.matches('.inbox-search')) {
    drawInbox();
    return updateBadges();
  }
  // Don't redraw a page while someone is typing in it.
  if (document.activeElement?.matches('main input, main textarea, main select')) return updateBadges();
  // Leave search results on screen, and don't cut off a video that is playing.
  const playing = [...document.querySelectorAll('main video, main audio')].some((el) => !el.paused);
  if ((view === 'friends' && peopleTab === 'nearby') || playing) return updateBadges();
  render();
}

function updateBadges() {
  const counts = tabCounts();
  document.querySelectorAll('[data-tab]').forEach((button) => {
    button.querySelector('.badge')?.remove();
    const count = counts[button.dataset.tab];
    if (count) button.append(badge(count));
  });
}

// ------------------------------------------------------------------ chats ---

function preview(m) {
  if (!m) return 'Say hello';
  if (m.deleted) return 'Message unsent';
  if (m.viewOnce) return m.opened ? 'Opened' : 'View-once media';
  if (m.card) return `Shared @${m.card.username}`;
  if (m.sticker) return 'Sticker';
  if (m.buzz) return '👋 Buzz';
  if (m.media) {
    if (m.media.voice) return 'Voice note';
    return m.media.type.startsWith('video/') ? 'Video' : 'Photo';
  }
  return m.text;
}

// "14:05" today, "Yesterday", otherwise the date.
function shortTime(at) {
  const then = new Date(at);
  const days = Math.round((new Date().setHours(0, 0, 0, 0) - new Date(at).setHours(0, 0, 0, 0)) / 86400000);
  if (days === 0) return then.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  return days === 1 ? 'Yesterday' : then.toLocaleDateString([], { day: 'numeric', month: 'short' });
}

function inboxRow(f) {
  const mine = f.last && f.last.from === state.me.username;
  return h('div', {
    class: `person clickable inbox-row${f.unread ? ' unread' : ''}${chatWith === f.username ? ' selected' : ''}`,
    role: 'button', tabIndex: 0,
    onclick: () => openChat(f.username),
    onkeydown: (e) => { if (e.key === 'Enter') openChat(f.username); },
  },
    avatar(f),
    h('div', { class: 'grow' },
      h('div', { class: 'inbox-line' }, h('strong', {}, f.important ? `★ ${f.name}` : f.name), streakTag(f.streak),
        f.last ? h('time', {}, shortTime(f.last.at)) : null),
      h('div', { class: 'inbox-line' },
        h('span', { class: 'snippet' }, `${mine ? 'You: ' : ''}${preview(f.last)}`),
        badge(f.unread))));
}

function chatListRows() {
  if (!state.friends.length) {
    return [h('p', { class: 'empty' }, 'No chats yet. Find people under Mutuals, or send them your username.')];
  }
  const wanted = inboxSearch.trim().toLowerCase();
  const shown = state.friends
    .filter((f) => Boolean(f.chat?.archived) === showArchivedChats)
    .filter((f) => !wanted || f.name.toLowerCase().includes(wanted) || f.username.includes(wanted))
    .filter((f) => inboxFilter === 'all' || f.unread)
    .sort((a, b) => Number(Boolean(b.important)) - Number(Boolean(a.important))
      || (b.last?.at || 0) - (a.last?.at || 0));
  if (shown.length) return shown.map(inboxRow);
  return [h('p', { class: 'empty' }, wanted ? 'Nobody by that name.' : showArchivedChats ? 'No archived chats.' : 'All caught up ✨')];
}

// Fills the parts of the inbox that change, leaving the search box alone.
function drawInbox() {
  if (!inboxParts) return;
  const online = state.friends.filter((f) => f.online);
  inboxParts.active.hidden = !online.length;
  inboxParts.active.replaceChildren(...online.map((f) => h('button', { type: 'button', class: 'story', onclick: () => openChat(f.username) },
    avatar(f), h('span', {}, f.name))));
  inboxParts.rows.replaceChildren(...chatListRows());
}

function inbox() {
  const search = h('input', {
    type: 'search', class: 'inbox-search', placeholder: 'Search chats', 'aria-label': 'Search chats', value: inboxSearch,
    oninput: () => { inboxSearch = search.value; drawInbox(); },
  });
  const chips = [['all', 'All'], ['unread', 'Unread']].map(([id, label]) => h('button', {
    type: 'button', class: `chip${inboxFilter === id ? ' active' : ''}`, 'aria-pressed': String(inboxFilter === id),
    onclick: (e) => {
      inboxFilter = id;
      chips.forEach((chip) => { chip.classList.toggle('active', chip === e.currentTarget); chip.setAttribute('aria-pressed', String(chip === e.currentTarget)); });
      drawInbox();
    },
  }, label));
  const archived = h('button', {
    type: 'button', class: `chip${showArchivedChats ? ' active' : ''}`, 'aria-pressed': String(showArchivedChats),
    onclick: () => { showArchivedChats = !showArchivedChats; render(); },
  }, 'Archived');
  inboxParts = { active: h('div', { class: 'stories active-now' }), rows: h('div', {}) };
  const list = h('div', { class: 'chat-list' }, search, h('div', { class: 'chips' }, chips, archived), inboxParts.active, inboxParts.rows);
  drawInbox();
  return list;
}

// Opening a conversation adds a step to the history, so Back returns to the list.
function rememberChat() {
  history[history.state?.chat ? 'replaceState' : 'pushState']({ chat: true }, '');
}

function leaveChat() {
  if (history.state?.chat) return history.back(); // popstate does the rest
  closeConversation();
}

function closeConversation() {
  chatWith = null;
  groupWith = null;
  try { sessionStorage.removeItem('amoura-open'); } catch {}
  render();
}

window.addEventListener('popstate', () => {
  if (!state) return;
  closeModal();
  if (chatWith || groupWith) closeConversation();
});

function openChat(username) {
  rememberChat();
  view = 'chats';
  chatWith = username;
  shownBackgroundRequest = null;
  messages = [];
  try { sessionStorage.setItem('amoura-open', JSON.stringify({ type: 'direct', id: username })); } catch {}
  render();
}

document.addEventListener('pointerdown', (event) => {
  document.querySelectorAll('.chat-options-menu:not([hidden])').forEach((menu) => {
    if (!menu.parentElement.contains(event.target)) menu.hidden = true;
  });
});

function savedChatOptionOrder() {
  try {
    const saved = JSON.parse(localStorage.getItem('amoura-chat-option-order') || '[]');
    return Array.isArray(saved) ? saved : [];
  } catch { return []; }
}

function chatOptionsMenu(scope, id, displayName) {
  const settingsUrl = `/api/chat-settings/${scope}/${encodeURIComponent(id)}`;
  const actions = [
    { id: 'search', label: 'Search in chat', run: () => {
      if (!chatParts?.searchInput) return;
      chatParts.searchInput.hidden = false;
      chatParts.searchInput.focus();
    } },
    ...(scope === 'direct' ? [{ id: 'background', label: 'Suggest a chat background', run: () => suggestChatBackground(id) }] : []),
    { id: 'archive', label: 'Archive / unarchive', run: async () => {
      const response = await post(settingsUrl, { action: 'archive', value: !chatParts?.settings?.archived });
      if (chatParts) chatParts.settings = response.settings;
      await refresh();
    } },
    { id: 'mute', label: 'Mute / unmute notifications', run: async () => {
      const response = await post(settingsUrl, { action: 'mute', value: !chatParts?.settings?.muted });
      if (chatParts) chatParts.settings = response.settings;
      await refresh();
    } },
    { id: 'rename', label: 'Rename chat', run: () => renameChat(settingsUrl, displayName) },
    { id: 'image', label: 'Set chat image', run: () => pickFile('image/*', (file) => ({
      purpose: 'chat-image', name: file.name, ...(scope === 'group' ? { group: id } : { to: id }),
    })) },
    { id: 'clear', label: 'Clear chat', run: async () => {
      if (!window.confirm('Clear this chat from your view? The other person’s history will not be deleted.')) return;
      await post(settingsUrl, { action: 'clear' });
      messages = [];
      updatePinnedBanner(null, null);
      drawMessages();
      await refresh();
    } },
    { id: 'export', label: 'Export chat', run: exportCurrentChat },
    { id: 'schedule', label: 'Schedule a message', run: () => scheduleChatMessage(scope, id) },
    ...(scope === 'direct' ? [
      { id: 'report', label: 'Report person', run: () => reportDialog(id) },
      { id: 'block', label: 'Block person', run: async () => {
        if (!window.confirm(`Block @${id}? They will not be able to find or contact you.`)) return;
        await post(`/api/friends/${id}`, { action: 'block' });
        chatWith = null;
        view = 'friends';
        await refresh();
      } },
    ] : [
      { id: 'voice', label: 'Start group voice chat', run: () => GroupCalls.join(id, displayName) },
    ]),
  ];
  const menu = h('div', { class: 'chat-options-menu', hidden: true });
  const order = savedChatOptionOrder();
  const sorted = () => actions.slice().sort((a, b) => {
    const ai = order.indexOf(a.id);
    const bi = order.indexOf(b.id);
    return (ai < 0 ? 999 : ai) - (bi < 0 ? 999 : bi);
  });
  const drawMenu = () => {
    const ordered = sorted();
    menu.replaceChildren(...ordered.map((action, index) => h('div', { class: 'chat-option-row' },
      btn(action.label, action.run, 'quiet'),
      h('span', { class: 'chat-option-move' },
        btn('↑', () => moveAction(action.id, -1), 'quiet', 'Move action up'),
        btn('↓', () => moveAction(action.id, 1), 'quiet', 'Move action down')))));
  };
  const moveAction = (idToMove, direction) => {
    const ordered = sorted().map((action) => action.id);
    const index = ordered.indexOf(idToMove);
    const next = index + direction;
    if (next < 0 || next >= ordered.length) return;
    [ordered[index], ordered[next]] = [ordered[next], ordered[index]];
    try { localStorage.setItem('amoura-chat-option-order', JSON.stringify(ordered)); } catch (error) {
      console.warn('Could not save chat menu order:', error.name);
    }
    order.splice(0, order.length, ...ordered);
    drawMenu();
  };
  drawMenu();
  const toggle = h('button', {
    type: 'button', class: 'chat-options-toggle', title: 'Chat options', 'aria-label': 'Chat options',
    onclick: () => { menu.hidden = !menu.hidden; },
  }, '⋯');
  return h('div', { class: 'chat-options' }, toggle, menu);
}

function renameChat(settingsUrl, currentName) {
  const title = h('input', { value: currentName || '', maxLength: 48, placeholder: 'Chat name' });
  openModal(
    h('h2', {}, 'Rename chat'),
    h('p', { class: 'muted' }, 'This name is only shown in your account.'),
    h('label', {}, 'Chat name', title),
    btn('Save name', attempt(async () => {
      await post(settingsUrl, { action: 'rename', value: title.value });
      closeModal();
      await refresh();
    }), 'primary'));
}

function scheduleChatMessage(scope, id) {
  const text = h('textarea', { maxLength: 4000, placeholder: 'Message to send later' });
  const when = h('input', { type: 'datetime-local', required: true });
  const minimum = new Date(Date.now() + 60 * 1000);
  minimum.setSeconds(0, 0);
  when.min = new Date(minimum.getTime() - minimum.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
  openModal(
    h('h2', {}, 'Schedule message'),
    h('label', {}, 'Message', text),
    h('label', {}, 'Send at', when),
    btn('Schedule', attempt(async () => {
      const url = scope === 'group' ? `/api/groups/${id}/schedule` : `/api/messages/${id}/schedule`;
      await post(url, { text: text.value, scheduledAt: new Date(when.value).toISOString() });
      closeModal();
      toast('Message scheduled');
    }), 'primary'));
}

function exportCurrentChat() {
  const records = messages.map((message) =>
    `${new Date(message.at).toISOString()}  ${message.from === state.me.username ? 'You' : `@${message.from}`}: ${message.text || (message.media ? `[${message.media.type || 'attachment'}]` : '[message]')}`);
  const blob = new Blob([records.join('\n')], { type: 'text/plain;charset=utf-8' });
  const link = h('a', { href: URL.createObjectURL(blob), download: `amoura-chat-${Date.now()}.txt` });
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
}

function openShareMenu(who, disappearAfterControl) {
  const once = h('input', { type: 'checkbox' });
  const content = h('div', { class: 'share-sheet' },
    h('h3', {}, 'Share something'),
    h('p', { class: 'muted' }, 'Choose a moment to send.'),
    h('label', { class: 'once-toggle' }, once, h('span', {}, 'View once', h('small', {}, 'Opens one time, then disappears'))),
    h('div', { class: 'share-grid' },
      btn('▧  Photo or video', () => { closeModal(); pickFile('image/*,video/*', () => ({ purpose: 'message', to: who, viewOnce: once.checked ? '1' : '0', disappearAfter: disappearAfterControl.checked ? '1' : '0', ...replyFields() }), () => setReply(null)); }, 'share-tile'),
      btn('⚖  This or That', () => openThisOrThat(`/api/messages/${who}`, disappearAfterControl), 'share-tile'),
      btn('👋  Buzz', async () => { closeModal(); await post(`/api/messages/${who}`, { buzz: true, disappearAfter: disappearAfterControl.checked }); }, 'share-tile')));
  openModal(content, btn('Done', closeModal, 'primary'));
}

// ---------------------------------------------------------------- composer ---

const STICKERS = ['✨', '💙', '😂', '🥹', '🔥', '🌙', '🫶', '💀', '🎉', '🌸', '😍', '🤍', '😎', '👏', '😭', '🥰'];
const WORD_STICKERS = ['slay', 'no cap', 'bet', 'ily', 'rizz', 'its giving', 'delulu', 'gn 🌙'];
const isWordSticker = (value) => typeof value === 'string' && /[a-z]/i.test(value);

const STICKER_TYPES = ['image/png', 'image/jpeg', 'image/webp', 'image/gif'];

// Shows a picture from the phone or clipboard before it is sent as a sticker.
function previewSticker(file, onSend) {
  if (!STICKER_TYPES.includes(file.type)) return toast('Stickers can be PNG, JPG, WebP or GIF pictures.');
  if (file.size > 12 * 1024 * 1024) return toast('That picture is over 12 MB.');
  const url = URL.createObjectURL(file);
  openModal(h('h2', {}, 'Send this sticker?'),
    h('img', { src: url, alt: 'Your sticker', class: 'sticker-check' }),
    h('p', {}),
    btn('Send', async () => { await onSend(file); closeModal(); }, 'primary'));
  shownOnce = url; // closing the pop-up frees it
}

const uploadSticker = (file, params) =>
  api(`/api/upload?${new URLSearchParams({ purpose: 'sticker', ...params })}`, { method: 'POST', file });

async function readClipboardPicture() {
  if (!navigator.clipboard?.read) throw new Error('This browser cannot read the clipboard. Press and hold the message box, then Paste.');
  let items;
  try { items = await navigator.clipboard.read(); } catch { throw new Error('Clipboard access was not allowed.'); }
  for (const item of items) {
    const type = item.types.find((t) => STICKER_TYPES.includes(t));
    if (type) return new File([await item.getType(type)], 'sticker', { type });
  }
  throw new Error('There is no picture on your clipboard. Copy one first.');
}

// The tray above the message box. One tap sends.
function stickerTray(url, target, disappearAfter) {
  const tray = h('div', { class: 'sticker-tray', hidden: true });
  const finish = () => { tray.hidden = true; setReply(null); };
  const send = async (sticker) => {
    await post(url, { sticker, disappearAfter: disappearAfter.checked, ...replyFields() });
    finish();
  };
  const params = () => ({ ...target, disappearAfter: disappearAfter.checked ? '1' : '0', ...replyFields() });
  const offer = (file) => previewSticker(file, async (picture) => { await uploadSticker(picture, params()); finish(); });
  tray.offer = offer; // pasting into the message box uses this too
  const own = h('div', { class: 'own-stickers' },
    h('button', {
      type: 'button', class: 'own-sticker',
      onclick: () => pickFile(STICKER_TYPES.join(','), () => ({ purpose: 'sticker', ...params() }), finish),
    }, icon('plus'), 'From phone'),
    btn('📋 Paste', async () => offer(await readClipboardPicture()), 'own-sticker'));
  tray.append(
    h('div', { class: 'tray-words' }, WORD_STICKERS.map((word) => btn(word, () => send(word), 'word-sticker'))),
    h('div', { class: 'tray-grid' }, STICKERS.map((emoji) => btn(emoji, () => send(emoji), 'tray-emoji'))),
    own);
  return tray;
}

// Message box: one rounded field, with the mic turning into Send once you type.
function composer({ input, tray, disappearAfter, attach, voice, send }) {
  const box = h('div', { class: 'composer' },
    attach,
    h('div', { class: 'pill' },
      iconBtn('sticker', 'Stickers', () => { tray.hidden = !tray.hidden; if (!tray.hidden) input.blur(); }, 'quiet'),
      input,
      h('label', { class: 'message-expiry', title: 'On: the message disappears after 24 hours. Off: it is kept.' }, disappearAfter, h('span', {}, '⏳24h'))),
    voice,
    iconBtn('send', 'Send', send, `primary send-action`));
  if (!voice) box.classList.add('no-voice');
  input.addEventListener('input', () => box.classList.toggle('has-text', Boolean(input.value.trim())));
  input.addEventListener('focus', () => { tray.hidden = true; });
  input.addEventListener('paste', (e) => {
    const file = [...(e.clipboardData?.files || [])].find((f) => f.type.startsWith('image/'));
    if (!file) return; // ordinary text pastes as usual
    e.preventDefault();
    tray.offer(file);
  });
  return box;
}

const emptied = (input) => {
  input.value = '';
  input.dispatchEvent(new Event('input'));
};

async function renderChats(main) {
  const list = inbox();
  const chat = h('section', { class: 'chat' });
  main.append(h('div', { class: chatWith ? 'chat-layout open' : 'chat-layout' }, list, chat));

  const friend = chatWith && friendOf(chatWith);
  if (!friend) return chat.append(h('p', { class: 'empty' }, 'Choose a friend to start chatting.'));

  const who = friend.username;
  const feed = h('div', { class: 'messages' });
  const searchInput = h('input', {
    type: 'search', class: 'chat-search', hidden: true, placeholder: 'Search messages…', 'aria-label': 'Search messages',
    oninput: () => drawMessages(),
    onblur: (e) => { if (!e.target.value) e.target.hidden = true; },
  });
  const pinnedBanner = h('div', { class: 'pinned-message', hidden: true });
  const initialSettings = friend.chat || {};
  const chatAvatar = avatar({ ...friend, avatar: initialSettings.image || friend.avatar });
  const chatTitle = h('strong', { class: 'clickable', onclick: () => openProfile(who) }, initialSettings.title || friend.name);
  const typing = h('div', { class: 'typing' });
  const disappearAfter = h('input', { type: 'checkbox', checked: false, 'aria-label': 'Disappear after 24 hours' });
  let lastTypingPing = 0;

  const input = h('textarea', {
    placeholder: 'Message…', maxLength: 4000, 'aria-label': 'Message',
    oninput: () => {
      if (input.value && Date.now() - lastTypingPing > 2000) {
        lastTypingPing = Date.now();
        post(`/api/typing/${who}`).catch(() => {});
      }
    },
    onkeydown: (e) => {
      if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
        e.preventDefault();
        sendText();
      }
    },
  });

  const sendText = attempt(async () => {
    const text = input.value.trim();
    if (!text) return;
    emptied(input);
    const answered = replyingTo;
    const fields = replyFields();
    setReply(null);
    try {
      await post(`/api/messages/${who}`, { text, disappearAfter: disappearAfter.checked, ...fields });
    } catch (error) {
      input.value = text; // give the words back if sending failed
      input.dispatchEvent(new Event('input'));
      setReply(answered);
      throw error;
    }
  });

  chat.append(
    h('header', {},
      iconBtn('back', 'Back to chats', leaveChat, 'quiet back'),
      chatAvatar,
      h('div', { class: 'grow chat-name' }, chatTitle,
        h('small', {}, h('span', { 'data-status': who }, friend.online ? 'online' : 'offline'), ' ', streakTag(friend.streak))),
      iconBtn('call', 'Start a voice call', () => Calls.start(who, 'audio'), 'call-action'),
      iconBtn('video', 'Start a video call', () => Calls.start(who, 'video'), 'call-action'),
      chatOptionsMenu('direct', who, initialSettings.title || friend.name)),
    searchInput, pinnedBanner, feed,
    typing,
    replyBar(),
    ...(() => {
      const tray = stickerTray(`/api/messages/${who}`, { to: who }, disappearAfter);
      return [tray, composer({
        input, tray, disappearAfter,
        attach: iconBtn('plus', 'Open sharing options', () => openShareMenu(who, disappearAfter), 'attach-action'),
        voice: iconBtn('mic', 'Record a voice note', (e) => toggleRecording(who, e.currentTarget, disappearAfter.checked), 'voice-action'),
        send: sendText,
      })];
    })());

  chatParts = {
    list, feed, typing, username: who, settings: initialSettings, searchInput, pinnedBanner,
    scope: 'direct', id: who, avatarNode: chatAvatar, titleNode: chatTitle, defaultTitle: friend.name,
  };
  const loaded = await api(`/api/messages/${who}`);
  if (chatParts?.feed !== feed) return; // the person moved on while we loaded
  // Keep anything that arrived live while the history was loading.
  const known = new Set(loaded.messages.map((m) => m.id));
  messages = [...loaded.messages, ...messages.filter((m) => !known.has(m.id))];
  feed.style.backgroundColor = loaded.background || '';
  chatParts.settings = loaded.settings || initialSettings;
  updatePinnedBanner(loaded.pinnedMessage || null, loaded.settings?.pinnedMessageId);
  drawMessages(true);
  if (loaded.backgroundRequest) showBackgroundRequest(loaded.backgroundRequest);
  markRead();
}

function updatePinnedBanner(message, messageId) {
  if (!chatParts?.pinnedBanner) return;
  chatParts.settings.pinnedMessageId = messageId || null;
  chatParts.pinnedMessage = message;
  const banner = chatParts.pinnedBanner;
  banner.hidden = !message;
  if (!message) return banner.replaceChildren();
  banner.replaceChildren(
    h('strong', {}, 'Pinned'),
    h('span', {}, message.text || (message.media ? '[Attachment]' : '[Message]')),
    btn('Unpin', () => pinMessage(message), 'quiet'));
}

async function pinMessage(message) {
  if (!chatParts) return;
  const { scope, id, settings } = chatParts;
  const messageId = settings.pinnedMessageId === message.id ? null : message.id;
  const response = await post(`/api/chat-settings/${scope}/${encodeURIComponent(id)}`, { action: 'pin', messageId });
  const pinned = messageId ? messages.find((item) => item.id === messageId) : null;
  updatePinnedBanner(pinned || null, response.pinnedMessageId);
  drawMessages();
}

function suggestChatBackground(username) {
  const selected = h('select', {}, CHAT_BACKGROUNDS.map(([name, color]) =>
    h('option', { value: color }, name)));
  openModal(
    h('h2', {}, 'Suggest a chat background'),
    h('p', { class: 'muted' }, 'The background changes for both of you only if your friend accepts.'),
    selected,
    btn('Send suggestion', attempt(async () => {
      await post(`/api/chat-background/${username}`, { action: 'request', color: selected.value });
      closeModal();
      toast('Background suggestion sent');
    }), 'primary'));
}

function showBackgroundRequest(request) {
  const person = friendOf(request.from);
  const key = `${request.from}:${request.color}`;
  if (!person || shownBackgroundRequest === key) return;
  shownBackgroundRequest = key;
  const preview = h('div', { class: 'background-preview' });
  preview.style.backgroundColor = request.color;
  openModal(
    h('h2', {}, 'Chat background suggestion'),
    h('p', { class: 'muted' }, `${person.name} wants to change the background for both of you.`),
    preview,
    btn('Accept', attempt(async () => {
      await post(`/api/chat-background/${request.from}`, { action: 'accept' });
      shownBackgroundRequest = null;
      closeModal();
      toast('Shared background updated');
    }), 'primary'),
    btn('Decline', attempt(async () => {
      await post(`/api/chat-background/${request.from}`, { action: 'decline' });
      shownBackgroundRequest = null;
      closeModal();
    }), 'quiet'));
}

function drawMessages(forceBottom = false) {
  const { feed } = chatParts;
  const nearBottom = feed.scrollHeight - feed.scrollTop - feed.clientHeight < 80;
  const query = chatParts.searchInput?.value.trim().toLowerCase() || '';
  const visible = query ? messages.filter((message) =>
    [message.text, message.from, message.media?.type].filter(Boolean).join(' ').toLowerCase().includes(query)) : messages;
  feed.replaceChildren(...visible.flatMap((m, i) => [dayDivider(m, visible[i - 1]), bubble(m)]).filter(Boolean));
  if (!messages.length) feed.append(h('p', { class: 'empty' }, 'No messages yet.'));
  else if (query && !visible.length) feed.append(h('p', { class: 'empty' }, 'No messages match that search.'));
  if (forceBottom || nearBottom) {
    feed.scrollTop = feed.scrollHeight;
    // Pictures change the height once they load.
    feed.querySelectorAll('img').forEach((img) => img.addEventListener('load', () => { feed.scrollTop = feed.scrollHeight; }));
  }
}

// "Today", "Yesterday" or the date, shown once above each day's messages.
function dayDivider(message, previous) {
  const day = new Date(message.at).toDateString();
  if (previous && new Date(previous.at).toDateString() === day) return null;
  const days = Math.round((new Date().setHours(0, 0, 0, 0) - new Date(message.at).setHours(0, 0, 0, 0)) / 86400000);
  const label = days === 0 ? 'Today' : days === 1 ? 'Yesterday'
    : new Date(message.at).toLocaleDateString([], { weekday: 'short', day: 'numeric', month: 'short' });
  return h('div', { class: 'day' }, label);
}

// Only adds or swaps one bubble, so playing audio and video isn't interrupted.
function upsertMessage(message) {
  const index = messages.findIndex((m) => m.id === message.id);
  if (index === -1) messages.push(message);
  else messages[index] = message;
  if (!chatParts) return;

  const { feed } = chatParts;
  if (chatParts.searchInput?.value) return drawMessages();
  const old = feed.querySelector(`[data-id="${message.id}"]`);
  if (old) return old.replaceWith(bubble(message));
  feed.querySelector('.empty')?.remove();
  const divider = dayDivider(message, messages[messages.indexOf(message) - 1]);
  if (divider) feed.append(divider);
  feed.append(bubble(message));
  feed.scrollTop = feed.scrollHeight;
  feed.lastElementChild.querySelector('img')?.addEventListener('load', () => { feed.scrollTop = feed.scrollHeight; });
}

function bubble(m) {
  const mine = m.from === state.me.username;
  const content = [];

  // In groups, say who is talking.
  if (m.groupId && !mine) content.push(h('strong', { class: 'author' }, authorName(m.from)));

  if (m.reply && !m.deleted) {
    content.push(h('button', { type: 'button', class: 'quote-block', onclick: () => jumpTo(m.reply.id) }, quoteContent(m.reply)));
  }

  if (m.deleted) {
    content.push(h('em', { class: 'muted' }, 'Message unsent'));
  } else if (m.viewOnce) {
    if (m.opened) content.push(h('em', { class: 'muted' }, 'View-once · opened'));
    else if (mine) content.push(h('em', {}, 'View-once · sent'));
    else content.push(btn('👁 Open once', () => openOnce(m.id), 'primary'));
  } else if (m.media && m.sticker) {
    content.push(h('img', { class: 'sticker-message', src: m.media.url, alt: 'Sticker' }));
  } else if (m.media) {
    content.push(mediaElement(m.media.url, m.media.type));
  }
  if (m.sticker && !m.media && !m.deleted) content.push(h('div', { class: isWordSticker(m.sticker) ? 'word-sticker big' : 'emoji-sticker' }, m.sticker));
  if (m.poll) content.push(pollCard(m));
  else if (m.text) content.push(h('div', { class: 'text' }, m.text));
  if (m.card) {
    content.push(personRow(m.card,
      m.card.username === state.me.username ? 'That is you' : `@${m.card.username} · recommended`));
  }

  const picker = h('span', { class: 'picker', hidden: true },
    state.reactions.map((emoji) => btn(emoji, () => post(`/api/message/${m.id}/react`, { emoji }), 'quiet')));

  const time = new Date(m.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  const bare = m.sticker && !m.deleted && !m.reply;
  const reactions = Object.values(m.reactions).join(' ');
  const node = h('div', { class: `bubble${mine ? ' mine' : ''}${bare ? ' bare' : ''}`, 'data-id': m.id, tabIndex: 0 },
    content,
    h('div', { class: 'meta' },
      reactions ? h('span', { class: 'reactions' }, reactions) : null,
      h('span', {}, time),
      m.expiresAt && h('span', { title: 'This message disappears after 24 hours' }, '⏳ 24h'),
      m.edited && h('span', { class: 'edited-tag' }, 'edited'),
      mine && h('span', { class: `ticks${m.read ? ' read' : ''}`, title: m.read ? 'Read' : 'Sent', 'aria-label': m.read ? 'Read' : 'Sent' }, m.read ? '✓✓' : '✓')),
    // Tap a message to show what you can do with it.
    h('div', { class: 'actions' },
      !m.deleted && btn('Reply', () => setReply(m), 'quiet'),
      !m.deleted && btn('React', () => { picker.hidden = !picker.hidden; }, 'quiet'),
      !m.deleted && btn(chatParts?.settings?.pinnedMessageId === m.id ? 'Unpin' : 'Pin',
        () => pinMessage(m), 'quiet'),
      mine && !m.deleted && !m.media && !m.sticker && !m.poll && !m.buzz && btn('Edit', () => editMessage(m), 'quiet'),
      mine && !m.deleted && btn('Unsend', () => api(`/api/message/${m.id}`, { method: 'DELETE' }), 'quiet')),
    picker);
  if (!m.deleted) { swipeToReply(node, m); doubleTapToLove(node, m); }
  return node;
}

function editMessage(message) {
  const field = h('textarea', { value: message.text, maxLength: 4000 });
  openModal(h('h2', {}, 'Edit message'), field,
    btn('Cancel', closeModal, 'quiet'),
    btn('Save changes', attempt(async () => {
      const { message: updated } = await api(`/api/message/${message.id}`, {
        method: 'PUT',
        body: { text: field.value },
      });
      upsertMessage(updated);
      closeModal();
    }), 'primary'));
}

async function openOnce(id) {
  const response = await fetch(`/api/message/${id}/open`, { method: 'POST', headers: { 'X-Amoura': '1' } });
  if (!response.ok) throw new Error((await response.json().catch(() => ({}))).error || 'Could not open it.');
  const blob = await response.blob();
  closeModal();
  shownOnce = URL.createObjectURL(blob);
  openModal(mediaElement(shownOnce, blob.type, { zoom: false }),
    h('p', { class: 'muted' }, 'This disappears when you close it.'));
}

function markRead() {
  const friend = chatParts && friendOf(chatParts.username);
  if (!friend || document.hidden) return;
  if (messages.some((m) => m.from === friend.username && !m.read)) {
    post(`/api/read/${friend.username}`).then(refresh).catch(() => {});
  }
}

// ------------------------------------------------------------------- play ---

const streakTag = (days) => (days ? h('span', { class: 'streak', title: `Glow streak: ${days} day${days > 1 ? 's' : ''} in a row` }, `✨${days}`) : null);

const IDEAS = [
  ['Beach day', 'Mountain cabin'], ['Early bird', 'Night owl'], ['Call', 'Text'],
  ['Cook at home', 'Eat out'], ['Plan everything', 'Just wing it'], ['Sweet', 'Salty'],
  ['Movie night', 'Dance floor'], ['Cats', 'Dogs'], ['Road trip', 'Flight'],
];

function openThisOrThat(url, disappearAfter) {
  const a = h('input', { maxLength: 60, placeholder: 'This…', 'aria-label': 'First choice' });
  const b = h('input', { maxLength: 60, placeholder: '…or that', 'aria-label': 'Second choice' });
  openModal(h('h2', {}, 'This or That'),
    h('p', { class: 'muted' }, 'Ask a quick either-or and see what gets picked.'),
    a, h('p', {}), b, h('p', {}),
    btn('🎲 Surprise me', () => {
      [a.value, b.value] = IDEAS[Math.floor(Math.random() * IDEAS.length)];
    }),
    btn('Send', async () => {
      await post(url, { poll: { a: a.value, b: b.value }, disappearAfter: disappearAfter.checked });
      closeModal();
    }, 'primary'));
}

function pollCard(m) {
  const votes = Object.values(m.poll.votes);
  const mine = m.poll.votes[state.me.username];
  // Results show once you have voted; whoever asked sees them as they come in.
  const reveal = mine !== undefined || (m.from === state.me.username && votes.length > 0);
  return h('div', { class: 'poll' },
    h('small', {}, 'This or That'),
    m.poll.options.map((label, choice) => {
      const share = votes.length ? Math.round((votes.filter((v) => v === choice).length / votes.length) * 100) : 0;
      const option = btn([h('span', {}, label), reveal ? h('span', {}, `${share}%`) : null],
        () => post(`/api/message/${m.id}/vote`, { choice }), `poll-option${mine === choice ? ' picked' : ''}`);
      if (reveal) option.style.setProperty('--share', `${share}%`);
      return option;
    }));
}

// A buzz from someone else shakes the screen (and the phone, where allowed).
function feelBuzz() {
  navigator.vibrate?.([120, 60, 120]);
  document.body.classList.remove('buzzing');
  void document.body.offsetWidth; // restart the animation
  document.body.classList.add('buzzing');
  setTimeout(() => document.body.classList.remove('buzzing'), 600);
}

// Tap a message twice to send it a heart.
function doubleTapToLove(node, m) {
  let last = 0;
  node.addEventListener('click', attempt(async (e) => {
    if (e.target.closest('button, a, audio, video, img, .person')) return;
    const now = Date.now();
    const twice = now - last < 350;
    last = twice ? 0 : now;
    node.classList.toggle('show-actions', !twice && !node.classList.contains('show-actions'));
    if (twice && m.reactions[state.me.username] !== '❤️') await post(`/api/message/${m.id}/react`, { emoji: '❤️' });
  }));
}

// ---------------------------------------------------------------- replies ---

const authorName = (username) => (username === state.me.username ? 'You' : friendOf(username)?.name || `@${username}`);

// Extra fields to send along with whatever is being sent as a reply.
const replyFields = () => (replyingTo ? { replyTo: replyingTo.id } : {});

function quoteContent(quote) {
  if (quote.gone) return [h('span', {}, 'Message no longer available')];
  return [h('strong', {}, authorName(quote.from)), h('span', {}, preview(quote))];
}

function replyBar() {
  return h('div', { class: 'reply-bar', hidden: true },
    h('div', { class: 'quote-block grow' }),
    iconBtn('close', 'Cancel reply', () => setReply(null), 'quiet'));
}

function setReply(message) {
  replyingTo = message;
  const bar = document.querySelector('.reply-bar');
  if (!bar) return;
  bar.hidden = !message;
  if (!message) return;
  bar.firstElementChild.replaceChildren(...quoteContent(message));
  document.querySelector('.composer textarea')?.focus();
}

function jumpTo(id) {
  const target = chatParts?.feed.querySelector(`[data-id="${id}"]`);
  if (!target) return toast('That message is not on screen any more.');
  target.scrollIntoView({ block: 'center', behavior: 'smooth' });
  target.classList.add('flash');
  setTimeout(() => target.classList.remove('flash'), 1200);
}

// Keeps quoted lines honest when the original is edited, unsent or expires.
function updateQuotes(id, quote) {
  if (replyingTo?.id === id) setReply(quote.gone || quote.deleted ? null : quote);
  messages.filter((m) => m.reply?.id === id).forEach((m) => {
    m.reply = quote;
    chatParts?.feed.querySelector(`[data-id="${m.id}"]`)?.replaceWith(bubble(m));
  });
}

// Swipe a message to the right to reply to it (touch screens).
function swipeToReply(node, message) {
  let start = null;
  let pulled = 0;
  const settle = () => {
    node.style.transform = '';
    node.classList.remove('swiping');
    start = null;
    pulled = 0;
  };
  node.addEventListener('pointerdown', (e) => {
    if (e.pointerType !== 'touch' || e.target.closest('audio, video, button')) return;
    start = { x: e.clientX, y: e.clientY };
  });
  node.addEventListener('pointermove', (e) => {
    if (!start) return;
    const x = e.clientX - start.x;
    const y = Math.abs(e.clientY - start.y);
    if (!pulled && (x < 10 || y > x)) return;
    pulled = Math.max(1, Math.min(x, 80));
    node.classList.add('swiping');
    node.style.transform = `translateX(${pulled}px)`;
  });
  node.addEventListener('pointerup', () => {
    if (pulled > 55) setReply(message);
    settle();
  });
  node.addEventListener('pointercancel', settle);
}

// ------------------------------------------------------------ voice notes ---

async function toggleRecording(to, button, disappearAfter) {
  if (recorder) return stopRecording(true);
  if (!navigator.mediaDevices?.getUserMedia || !window.MediaRecorder) {
    throw new Error('Voice notes need HTTPS (or localhost) and a modern browser.');
  }
  const audio = await navigator.mediaDevices.getUserMedia({ audio: true });
  if (!chatParts || chatParts.username !== to || recorder) return audio.getTracks().forEach((t) => t.stop());

  const media = new MediaRecorder(audio);
  const chunks = [];
  const session = { media, send: false, disappearAfter };
  media.ondataavailable = (e) => chunks.push(e.data);
  media.onstop = attempt(async () => {
    clearTimeout(session.limit);
    audio.getTracks().forEach((t) => t.stop());
    if (recorder === session) recorder = null;
    button.replaceChildren(icon('mic'));
    button.classList.remove('recording');
    if (!session.send) return;
    const blob = new Blob(chunks, { type: (media.mimeType || 'audio/webm').split(';')[0] });
    await api(`/api/upload?${new URLSearchParams({ purpose: 'message', to, disappearAfter: session.disappearAfter ? '1' : '0', ...replyFields() })}`, { method: 'POST', file: blob });
    setReply(null);
  });
  session.limit = setTimeout(() => stopRecording(true), 3 * 60 * 1000);
  recorder = session;
  media.start();
  button.replaceChildren(icon('stop'));
  button.classList.add('recording');
  toast('Recording… tap the square to send. Leaving the chat cancels it.');
}

function stopRecording(send) {
  if (!recorder) return;
  recorder.send = send;
  if (recorder.media.state !== 'inactive') recorder.media.stop();
  recorder = null;
}

// ---------------------------------------------------------------- friends ---

function inviteLink(username) {
  return `${location.origin}/#u/${username}`;
}

async function shareProfile(username) {
  const text = `Find me on Amoura: @${username}`;
  const url = inviteLink(username);
  if (navigator.share) {
    await navigator.share({ title: 'Amoura', text, url }).catch(() => {});
  } else if (navigator.clipboard) {
    await navigator.clipboard.writeText(`${text} ${url}`);
    toast('Copied. Paste it anywhere.');
  } else {
    openModal(h('p', {}, 'Copy this link:'), h('input', { value: url, readOnly: true }));
  }
}

function recommend(username) {
  const others = state.friends.filter((f) => f.username !== username);
  if (!others.length) return toast('Add more friends to recommend this profile to.');
  openModal(h('h3', {}, `Recommend @${username} to…`), others.map((f) => personRow(f, null, [], attempt(async () => {
    await post(`/api/messages/${f.username}`, { recommend: username });
    closeModal();
    toast(`Sent to ${f.name}`);
  }))));
}

function relationButtons(person) {
  const u = person.username;
  const map = {
    none: [btn('Add friend', () => friendDo(u, 'request'), 'primary')],
    outgoing: [btn('Cancel request', () => friendDo(u, 'cancel'))],
    incoming: [btn('Accept', () => friendDo(u, 'accept'), 'primary'), btn('Decline', () => friendDo(u, 'decline'))],
    friend: [btn('Message', () => openChat(u), 'primary')],
    self: [],
  };
  return map[person.relationship];
}

function friendFinder() {
  const results = h('div', {});
  let searchTimer;
  let latest = 0;
  const search = h('input', {
    type: 'search', placeholder: 'Search by username', 'aria-label': 'Search by username',
    oninput: () => {
      clearTimeout(searchTimer);
      searchTimer = setTimeout(attempt(async () => {
        const mine = ++latest;
        const q = search.value.trim();
        const { people } = await api(`/api/users/search?q=${encodeURIComponent(q)}`);
        if (mine !== latest) return;
        const redraw = (p) => personRow(p, null, p.relationship === 'friend' ? relationButtons(p) : [
          btn('View', () => openProfile(p.username))]);
        results.replaceChildren(...people.map(redraw));
        if (!people.length && q.length >= 2) results.append(h('p', { class: 'muted' }, 'No one found.'));
      }), 250);
    },
  });

  return { search, results };
}

// A row of two buttons that swaps what is shown underneath.
function segmented(current, options, choose) {
  return h('div', { class: 'segmented' }, options.map(([id, label]) => h('button', {
    type: 'button', class: current === id ? 'active' : '', 'aria-pressed': String(current === id),
    onclick: () => { choose(id); render(); },
  }, label)));
}

const card = (title, ...content) => h('div', { class: 'box' }, h('h3', {}, title), content);

function friendsPanel() {
  const { search, results } = friendFinder();
  const online = h('div', {});
  attempt(async () => {
    const { people } = await api('/api/users/online');
    const strangers = people.filter((p) => p.relationship !== 'friend');
    if (strangers.length) {
      online.append(card('Online now', strangers.map((p) => personRow(p, null, relationButtons(p)))));
    }
  })();
  const rows = (people, relationship) => people.map((p) => personRow(p, null, relationButtons({ ...p, relationship })));

  return [
    search, results,
    state.incoming.length ? card('Friend requests', rows(state.incoming, 'incoming')) : null,
    card('Your mutuals', state.friends.length
      ? [...state.friends].sort((a, b) => Number(Boolean(b.important)) - Number(Boolean(a.important)))
        .map((p) => personRow(p, p.important ? 'Important · priority alerts' : null,
          [importantButton(p), ...relationButtons({ ...p, relationship: 'friend' })]))
      : h('p', { class: 'muted' }, 'No mutuals yet. Search above or share your username.')),
    online,
    state.outgoing.length ? card('Sent requests', rows(state.outgoing, 'outgoing')) : null,
    state.blocked.length ? card('Blocked', state.blocked.map((u) =>
      h('div', { class: 'row' }, h('span', { class: 'grow' }, `@${u}`), btn('Unblock', () => friendDo(u, 'unblock'))))) : null,
    h('div', { class: 'invite' },
      h('span', { class: 'muted grow' }, `You are @${state.me.username}`),
      btn('Invite', () => shareProfile(state.me.username), 'primary')),
  ];
}

function renderPeople(main) {
  main.append(h('div', { class: 'page' },
    segmented(peopleTab, [['friends', 'Friends'], ['nearby', 'Nearby']], (id) => { peopleTab = id; }),
    peopleTab === 'nearby' ? nearbyPanel() : friendsPanel()));
}

// ----------------------------------------------------------------- nearby ---

const getPosition = () => new Promise((resolve, reject) => {
  if (!navigator.geolocation || !window.isSecureContext) {
    return reject(new Error('Location needs HTTPS (or localhost).'));
  }
  navigator.geolocation.getCurrentPosition(resolve,
    () => reject(new Error('Could not get your location. Check the browser permission.')),
    { timeout: 15000, maximumAge: 60000 });
});

function nearbyPanel() {
  const results = h('div', {});
  const sharing = h('select', {},
    h('option', { value: 'off' }, 'Off (privacy mode)'),
    h('option', { value: 'friends' }, 'Friends only'),
    h('option', { value: 'everyone' }, 'Friends, and others who also chose this'));
  sharing.value = state.me.locationSharing;
  sharing.onchange = attempt(async () => {
    await api('/api/me', { method: 'PATCH', body: { locationSharing: sharing.value } });
    state.me.locationSharing = sharing.value;
    results.replaceChildren();
  });

  const find = btn('Update my location and look around', async () => {
    if (sharing.value === 'off') throw new Error('Choose who may see you first.');
    results.replaceChildren(h('p', { class: 'muted' }, 'Looking…'));
    try {
      const { coords } = await getPosition();
      await post('/api/location', { lat: coords.latitude, lon: coords.longitude });
      const { people } = await api('/api/nearby');
      results.replaceChildren(...people.map((p) => personRow(p, `@${p.username} · ${p.distance}`, relationButtons(p))));
      if (!people.length) results.append(h('p', { class: 'muted' }, 'No one is sharing nearby right now.'));
    } catch (error) {
      results.replaceChildren();
      throw error;
    }
  }, 'primary');

  return [
    h('div', { class: 'box' },
      h('p', { class: 'muted' }, 'Others only see a rough distance, never your exact spot. A shared location expires after one hour. Be careful when meeting someone you only know online.'),
      h('label', {}, 'Who can see that I am near', sharing),
      find),
    results,
  ];
}

// -------------------------------------------------------------------- you ---

function addMoment() {
  const caption = h('input', { placeholder: 'Caption (optional)', maxLength: 200, 'aria-label': 'Caption' });
  const glowColor = h('select', { 'aria-label': 'Profile glow color' },
    ...CHAT_BACKGROUNDS.map(([name, color]) => h('option', { value: color }, name)));
  glowColor.value = CHAT_BACKGROUNDS[1][1];
  const glowPreview = h('span', { class: 'moment-glow-dot', 'aria-hidden': 'true' });
  const updateGlowPreview = () => glowPreview.style.setProperty('--moment-color', glowColor.value);
  updateGlowPreview();
  glowColor.addEventListener('change', updateGlowPreview);
  openModal(h('h2', {}, 'New moment'),
    h('p', { class: 'muted' }, 'Your friends can see it for 24 hours.'),
    caption,
    h('label', { class: 'moment-color-picker' },
      'Profile glow color', glowColor, glowPreview),
    h('p', {}),
    btn('Choose photo or video', () => {
      pickFile('image/*,video/*', () => ({ purpose: 'story', caption: caption.value, color: glowColor.value }));
      closeModal();
    }, 'primary'));
}

function viewMoments(user, moments) {
  const own = user.username === state.me.username;
  openModal(
    h('h2', {}, own ? 'Your moments' : user.name),
    moments.map((m) => h('figure', { class: 'moment' },
      mediaElement(m.url, m.type, { zoom: false }),
      h('figcaption', {}, m.caption),
      own ? btn('Delete', async () => {
        await api(`/api/stories/${m.id}`, { method: 'DELETE' });
        closeModal();
        await refresh();
      }, 'quiet') : null)),
    own ? null : h('div', { class: 'quick-react' }, ['🔥', '😍', '😂', '👏'].map((emoji) => btn(emoji, async () => {
      await post(`/api/messages/${user.username}`, { text: `${emoji} to your moment` });
      closeModal();
      toast(`Sent ${emoji} to ${user.name}`);
    }))),
    own ? null : btn('Reply', () => { closeModal(); openChat(user.username); }, 'primary'));
}

// One circle per person, newest first, with yours and the "add" button in front.
function momentStrip() {
  const byPerson = new Map();
  for (const m of state.moments.slice().sort((a, b) => b.at - a.at)) {
    if (!byPerson.has(m.user.username)) byPerson.set(m.user.username, []);
    byPerson.get(m.user.username).push(m);
  }
  const circle = (label, picture, action) =>
    h('button', { type: 'button', class: 'story', onclick: action }, picture, h('span', {}, label));
  const mine = byPerson.get(state.me.username);
  byPerson.delete(state.me.username);

  return h('section', {},
    h('h3', {}, 'Moments'),
    h('div', { class: 'stories' },
      circle('Add', h('span', { class: 'story-add' }, icon('plus')), addMoment),
      mine ? circle('Yours', avatar(state.me), () => viewMoments(state.me, mine)) : null,
      [...byPerson.values()].map((list) =>
        circle(list[0].user.name, avatar(list[0].user), () => viewMoments(list[0].user, list)))),
    byPerson.size ? null : h('p', { class: 'muted' }, 'Moments from friends show up here for 24 hours.'));
}

function galleryGrid(person, own) {
  if (!person.gallery.length) return h('p', { class: 'muted' }, 'No pictures or videos yet.');
  return h('div', { class: 'gallery' }, person.gallery.map((item) => h('figure', { class: 'tile' },
    mediaElement(item.url, item.type),
    h('figcaption', {},
      h('div', {}, item.caption),
      own
        ? h('div', { class: 'row' }, h('span', {}, `♥ ${item.likes}`),
            btn('Remove', async () => { await api(`/api/gallery/${item.id}`, { method: 'DELETE' }); await refresh(); }, 'quiet'))
        : btn(`${item.liked ? '♥' : '♡'} ${item.likes}`, async () => {
            await post(`/api/gallery/${item.id}/like`, { owner: person.username });
            render();
          }, 'quiet')))));
}

function liveMediaGrid(person, own) {
  const items = person.liveMedia || [];
  let selectedItem = null;
  let selectedButton = null;
  const specify = btn('Specify selected', () => {
    if (!selectedItem) return;
    const sender = selectedItem.sender;
    openModal(
      h('h2', {}, 'Media details'),
      h('p', {}, selectedItem.title),
      h('p', { class: 'muted' }, sender ? `Sent by ${sender.name} (@${sender.username})` : 'Added directly to Live Media'),
      selectedItem.at && h('p', { class: 'muted' }, new Date(selectedItem.at).toLocaleString()));
  }, 'quiet');
  specify.disabled = true;
  const categories = [
    ['Images', (item) => item.kind === 'image'],
    ['Videos', (item) => item.kind === 'video'],
    ['Audio', (item) => item.kind === 'audio'],
    ['Links', (item) => item.kind === 'link'],
    ['Documents & files', (item) => item.kind === 'file'],
  ];
  const content = categories.map(([title, matches]) => {
    const selected = items.filter(matches);
    if (!selected.length) return null;
    return h('section', { class: 'live-media-category' },
      h('h4', {}, title),
      h('div', { class: 'live-media-grid' }, selected.map((item) => {
        let preview;
        if (item.kind === 'link' || item.kind === 'file') {
          preview = h('a', {
            class: 'live-media-file',
            href: item.url,
            target: '_blank',
            rel: 'noopener noreferrer',
            ...(item.kind === 'file' ? { download: item.title } : {}),
          }, h('span', { 'aria-hidden': 'true' }, item.kind === 'link' ? '↗' : '▤'), item.title);
        } else {
          preview = mediaElement(item.url, item.type, { zoom: false });
        }
        return h('article', { class: 'live-media-item' },
          preview,
          h('div', { class: 'live-media-caption' },
            h('span', {}, item.title),
            own && h('button', {
              type: 'button',
              class: 'quiet live-media-select',
              'aria-pressed': false,
              onclick: (event) => {
                if (selectedButton) {
                  selectedButton.setAttribute('aria-pressed', 'false');
                  selectedButton.textContent = 'Select';
                  selectedButton.closest('.live-media-item')?.classList.remove('selected');
                }
                selectedItem = selectedItem === item ? null : item;
                selectedButton = selectedItem ? event.currentTarget : null;
                const active = Boolean(selectedItem);
                event.currentTarget.setAttribute('aria-pressed', String(active));
                event.currentTarget.textContent = active ? 'Selected' : 'Select';
                event.currentTarget.closest('.live-media-item')?.classList.toggle('selected', active);
                specify.disabled = !selectedItem;
              },
            }, 'Select'),
            own && btn('Remove', async () => {
              await api(`/api/live-media/${item.id}`, { method: 'DELETE' });
              await refresh();
            }, 'quiet')));
      })));
  });
  const section = h('div', { class: 'box live-media' },
    h('h3', {}, 'Live Media'),
    h('p', { class: 'muted' }, own
      ? 'Keep your videos, links, documents and files together on your profile.'
      : `Videos, links, documents and files shared on ${person.name}'s profile.`),
    own && h('div', { class: 'row' },
      specify,
      btn('＋ Add files', () => pickFile('*/*', (file) => ({ purpose: 'live-media', name: file.name })), 'primary'),
      btn('＋ Add link', () => addLiveMediaLink())),
    ...content.filter(Boolean));
  if (!content.some(Boolean)) section.append(h('p', { class: 'muted' }, 'Nothing in Live Media yet.'));
  return section;
}

function addLiveMediaLink() {
  const title = h('input', { maxLength: 100, placeholder: 'A name for this link (optional)' });
  const url = h('input', { type: 'url', maxLength: 2048, placeholder: 'https://…', required: true });
  openModal(
    h('h2', {}, 'Add a link to Live Media'),
    h('label', {}, 'Link name', title),
    h('label', {}, 'Web address', url),
    btn('Save link', attempt(async () => {
      await post('/api/live-media/link', { title: title.value, url: url.value });
      closeModal();
      await refresh();
    }), 'primary'));
}

async function renderYou(main) {
  const page = h('div', { class: 'page' });
  main.append(page);
  const mine = await api(`/api/users/${state.me.username}`);

  const name = h('input', {
    value: drafts.name ?? state.me.name, maxLength: 40,
    oninput: () => { drafts.name = name.value; },
  });
  const bio = h('textarea', {
    value: drafts.bio ?? state.me.bio, maxLength: 500, rows: 4, placeholder: 'Tell people a little about yourself',
    oninput: () => { drafts.bio = bio.value; },
  });
  const visibility = h('select', {},
    h('option', { value: 'friends' }, 'Friends only'),
    h('option', { value: 'everyone' }, 'Everyone signed in'));
  visibility.value = drafts.visibility ?? state.me.aboutVisibility;
  visibility.onchange = () => { drafts.visibility = visibility.value; };
  const caption = h('input', { placeholder: 'Caption for your next upload (optional)', maxLength: 200, 'aria-label': 'Caption' });

  const changePicture = h('button', {
    type: 'button', class: 'change-picture', title: 'Change profile picture', 'aria-label': 'Change profile picture',
    onclick: attempt(() => pickFile('image/*', () => ({ purpose: 'avatar' }))),
  }, avatar(state.me, true), h('span', { class: 'change-badge' }, icon('plus')));

  const gallery = () => [
    h('div', { class: 'box' },
      caption,
      h('p', {}),
      btn('Add picture or video', () => pickFile('image/*,video/*', () => ({ purpose: 'gallery', caption: caption.value })), 'primary')),
    galleryGrid(mine, true),
    liveMediaGrid(state.me, true),
  ];

  const settings = () => [
    h('div', { class: 'box' },
      h('h3', {}, 'About me'),
      h('label', {}, 'Display name', name),
      h('label', {}, 'A little about yourself', bio),
      h('label', {}, 'Who can see my About page', visibility),
      btn('Save', async () => {
        await api('/api/me', { method: 'PATCH', body: { name: name.value, bio: bio.value, aboutVisibility: visibility.value } });
        drafts = {};
        document.activeElement.blur();
        toast('Saved');
        await refresh();
      }, 'primary')),
    emailBox(), installBox(), notificationBox(),
    h('div', { class: 'box' },
      btn('Sign out', async () => {
        Calls.hangUp();
        await GroupCalls.leave();
        await removePushSubscription();
        await post('/api/logout');
        signedOut();
      })),
    keptMediaBox(),
    deviceAccessBox(),
    deleteBox(),
  ];

  page.append(
    h('div', { class: 'profile-head' },
      changePicture,
      h('h2', {}, state.me.name),
      h('p', { class: 'muted' }, `@${state.me.username}`),
      btn('Share my username', () => shareProfile(state.me.username))),
    momentStrip(),
    segmented(youTab, [['gallery', 'My gallery'], ['settings', 'Settings']], (id) => { youTab = id; }),
    ...(youTab === 'settings' ? settings() : gallery()).filter(Boolean));
}

function keptMediaBox() {
  const enabled = h('input', {
    type: 'checkbox',
    checked: Boolean(state.me.saveKeptMedia),
    onchange: async () => {
      await post('/api/live-media-settings', { enabled: enabled.checked });
      await refresh();
    },
  });
  return h('div', { class: 'box' },
    h('h3', {}, 'Live Media'),
    h('p', { class: 'muted' }, 'Automatically save pictures, videos, files, and links from chats when you choose to keep them (turn off 24h disappearing).'),
    h('label', { class: 'check' }, enabled, 'Save kept chat media to Live Media'));
}

function emailBox() {
  const email = h('input', { type: 'email', required: true, value: state.me.email, maxLength: 120, autocomplete: 'email', placeholder: 'you@gmail.com' });
  const password = passwordField({ autocomplete: 'current-password', placeholder: 'Your current password' });
  return h('div', { class: 'box' },
    h('h3', {}, 'Recovery email for password resets'),
    h('p', { class: 'muted' }, state.me.canEmail
      ? 'Enter an email address you can access. Reset links for your username will be sent here.'
      : 'Save an email address you can access here. Reset emails will work once the site email settings are configured.'),
    h('label', {}, 'Email', email),
    h('label', {}, 'Confirm with your password', password),
    btn('Save email', async () => {
      await post('/api/email', { email: email.value, password: password.value });
      password.value = '';
      toast('Email saved');
      await refresh();
    }, 'primary'));
}

function installBox() {
  if (matchMedia('(display-mode: standalone)').matches || navigator.standalone) return null;
  const ios = /iphone|ipad|ipod/i.test(navigator.userAgent);
  return h('div', { class: 'box' },
    h('h3', {}, 'Get the app'),
    installPrompt
      ? [h('p', { class: 'muted' }, 'Put Amoura on your home screen or desktop. It opens full screen like any other app.'),
         btn('Install Amoura', async () => {
           const offer = installPrompt;
           installPrompt = null;
           await offer.prompt();
           render();
         }, 'primary')]
      : h('p', { class: 'muted' }, ios
          ? 'On iPhone or iPad: open this site in Safari, tap the Share button, then "Add to Home Screen".'
          : 'In Chrome or Edge, open the browser menu and choose "Install app" or "Add to Home screen".'));
}

async function enableNotifications() {
  if (!('Notification' in window)) throw new Error('This browser does not support notifications.');
  if (Notification.permission === 'denied') throw new Error('Notifications are blocked in your browser settings.');
  const permission = await Notification.requestPermission();
  if (permission !== 'granted') return toast('Notifications were not enabled');
  if (state.me.pushEnabled) return enableBackgroundPush();
  toast('Notifications enabled while Amoura is open. Background delivery is not configured on this site yet.');
  await refresh();
}

function pushApplicationServerKey(value) {
  const base64 = value.replace(/-/g, '+').replace(/_/g, '/');
  const raw = atob(base64 + '='.repeat((4 - base64.length % 4) % 4));
  return Uint8Array.from(raw, (char) => char.charCodeAt(0));
}

async function enableBackgroundPush() {
  if (!state.me.pushEnabled || !state.me.pushPublicKey) {
    throw new Error('Background notifications are not configured on this site yet.');
  }
  if (!('serviceWorker' in navigator) || !('PushManager' in window)) {
    throw new Error('This browser does not support locked-screen notifications. Install Amoura and try a supported browser.');
  }
  const registration = await navigator.serviceWorker.ready;
  let subscription = await registration.pushManager.getSubscription();
  if (!subscription) {
    subscription = await registration.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: pushApplicationServerKey(state.me.pushPublicKey),
    });
  }
  await post('/api/push-subscription', { action: 'subscribe', subscription: subscription.toJSON() });
  pushReady = true;
  toast('Background alerts enabled');
  await refresh();
}

async function disableBackgroundPush() {
  const registration = await navigator.serviceWorker.ready;
  const subscription = await registration.pushManager.getSubscription();
  if (subscription) {
    await post('/api/push-subscription', { action: 'unsubscribe', endpoint: subscription.endpoint });
    await subscription.unsubscribe();
  }
  pushReady = false;
  toast('Background alerts disabled');
  await refresh();
}

function notificationBox() {
  const supported = 'Notification' in window;
  const permission = supported ? Notification.permission : 'unsupported';
  const pushSupported = state.me.pushEnabled && 'serviceWorker' in navigator && 'PushManager' in window;
  const vibrate = h('input', {
    type: 'checkbox',
    checked: vibrationEnabled(),
    onchange: () => {
      try { localStorage.setItem('amoura-vibrate', vibrate.checked ? 'on' : 'off'); } catch (error) {
        console.warn('Could not save vibration preference:', error.name);
      }
      if (vibrate.checked) navigator.vibrate?.(80);
    },
  });
  const description = !supported
    ? 'This browser does not support notifications.'
    : permission === 'granted'
      ? pushSupported
        ? 'Alerts can reach this device while Amoura is closed when background push is enabled below. Lock-screen display follows your device settings.'
        : 'You will see alerts while Amoura is open. Background push is not configured for this site yet.'
      : permission === 'denied'
        ? 'Notifications are blocked. Change this site permission in your browser settings.'
        : 'Allow message alerts. Background push can also reach supported devices when Amoura is closed.';
  return h('div', { class: 'box' },
    h('h3', {}, 'Notifications'),
    h('p', { class: 'muted' }, description),
    permission === 'default' && btn('Enable notifications', enableNotifications, 'primary'),
    permission === 'granted' && pushSupported && btn(pushReady ? 'Disable background alerts' : 'Enable locked-screen alerts',
      pushReady ? disableBackgroundPush : enableBackgroundPush, 'primary'),
    h('label', { class: 'check' }, vibrate, 'Vibrate for new message alerts'));
}

function maybePromptForNotifications() {
  if (!('Notification' in window) || Notification.permission !== 'default') return;
  const key = 'amoura-notification-prompt-v1';
  try {
    if (localStorage.getItem(key)) return;
    localStorage.setItem(key, 'shown');
  } catch (error) {
    console.warn('Could not save the notification prompt preference:', error.name);
  }
  openModal(
    h('h2', {}, 'Enable notifications?'),
    h('p', { class: 'muted' }, 'Get message alerts. If your browser and device support it, background push can show notifications while Amoura is closed. You can change this later under You, then Settings.'),
    btn('Enable notifications', async () => { closeModal(); await enableNotifications(); }, 'primary'),
    btn('Not now', closeModal, 'quiet'));
}

function notifyMessage(message, groupTitle = null, target = {}) {
  const sender = message.from === state.me.username ? message.to : message.from;
  const friend = friendOf(sender);
  const group = target.groupId && state.groups?.find((item) => item.id === target.groupId);
  if (target.groupId ? group?.chat?.muted : friend?.chat?.muted) return;
  const important = Boolean(friend?.important);
  if (vibrationEnabled() && (important || document.hidden || chatWith !== sender)) {
    navigator.vibrate?.(important ? [110, 70, 110, 70, 220] : [140]);
  }
  if (!document.hidden || !('Notification' in window) || Notification.permission !== 'granted') return;
  const title = `${important ? '★ ' : ''}${groupTitle || friend?.name || `@${sender}`}`;
  const destination = target.groupId
    ? `/#group/${encodeURIComponent(target.groupId)}`
    : `/#chat/${encodeURIComponent(sender)}`;
  const options = {
    body: important && message.text ? message.text.slice(0, 180) : 'You have a new message. Open Amoura to read it.',
    icon: '/icons/icon-192.png',
    tag: `amoura-${message.id}`,
    renotify: important,
    requireInteraction: important,
    vibrate: important ? [110, 70, 110, 70, 220] : [140],
    actions: [{ action: 'reply', title: 'Reply' }, { action: 'open', title: 'Open' }],
    data: { url: destination, important },
  };
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.ready
      .then((registration) => registration.showNotification(title, options))
      .catch((error) => console.warn('Could not show a message notification:', error.name));
  } else {
    const notification = new Notification(title, options);
    notification.onclick = () => { window.focus(); openChat(sender); notification.close(); };
  }

}

function deleteBox() {
  const password = passwordField({ autocomplete: 'current-password', placeholder: 'Your password' });
  return h('div', { class: 'box' },
    h('h3', {}, 'Delete my account'),
    h('p', { class: 'muted' }, 'This permanently removes your profile, pictures, moments and every message you sent or received. It cannot be undone.'),
    password,
    h('p', {}),
    btn('Delete my account forever', async () => {
      if (!password.value) throw new Error('Type your password to confirm.');
      if (!window.confirm('Delete your Amoura account for good? This cannot be undone.')) return;
      await removePushSubscription();
      await post('/api/delete-account', { password: password.value });
      signedOut();
      toast('Your account was deleted.');
    }, 'danger'));
}

// ------------------------------------------------------------------- admin ---

async function renderAdmin(main) {
  const page = h('div', { class: 'page' });
  main.append(page);
  const { reports } = await api('/api/admin/reports');
  const run = (path, action, question) => async () => {
    if (question && !window.confirm(question)) return;
    await post(path, { action });
    await refresh();
  };

  const userButtons = (t) => t.gone ? [] : [
    t.suspended
      ? btn('Unsuspend', run(`/api/admin/users/${t.username}`, 'unsuspend'))
      : btn('Suspend', run(`/api/admin/users/${t.username}`, 'suspend', `Suspend @${t.username}? They are signed out at once.`), 'danger'),
    btn('Delete account', run(`/api/admin/users/${t.username}`, 'delete', `Permanently delete @${t.username} and everything of theirs?`), 'danger'),
  ];

  const reportBox = (r) => h('div', { class: 'box' },
    h('div', { class: 'row' },
      h('strong', { class: 'grow' }, r.reason),
      r.status !== 'open' && h('span', { class: 'status-pill' }, r.status),
      h('span', { class: 'muted' }, new Date(r.at).toLocaleString())),
    h('p', { class: 'muted' },
      `@${r.reporter} reported @${r.target.username}${r.target.gone ? ' (account gone)' : r.target.suspended ? ' (suspended)' : ''}`),
    r.details ? h('p', { class: 'text' }, r.details) : null,
    r.snapshot ? h('div', { class: 'quote' },
      r.snapshot.text || '(no text)',
      r.snapshot.attachment ? '\n[the message also had a photo, video or voice note]' : '') : null,
    r.note ? h('p', { class: 'muted' }, r.note) : null,
    h('div', { class: 'row' },
      r.status === 'open'
        ? [btn('Dismiss', run(`/api/admin/reports/${r.id}`, 'dismiss')), btn('Mark resolved', run(`/api/admin/reports/${r.id}`, 'resolve'))]
        : btn('Reopen', run(`/api/admin/reports/${r.id}`, 'reopen')),
      userButtons(r.target)));

  const results = h('div', {});
  let timer;
  const search = h('input', {
    type: 'search', placeholder: 'Find a user by username', 'aria-label': 'Find a user',
    oninput: () => {
      clearTimeout(timer);
      timer = setTimeout(attempt(async () => {
        const { people } = await api(`/api/admin/users?q=${encodeURIComponent(search.value.trim())}`);
        results.replaceChildren(...people.map((p) => h('div', { class: 'person' },
          avatar(p),
          h('div', { class: 'grow' }, h('strong', {}, p.name), h('div', { class: 'muted' }, `@${p.username}${p.suspended ? ' · suspended' : ''}`)),
          h('div', { class: 'row' }, userButtons(p)))));
      }), 250);
    },
  });

  const open = reports.filter((r) => r.status === 'open');
  const closed = reports.filter((r) => r.status !== 'open');
  page.append(...[
    h('div', { class: 'box' }, h('h2', {}, 'Admin'), h('p', { class: 'muted' }, 'Only you and the other admins can see this page.'), search, results,
      btn('Send me a test email', async () => {
        await post('/api/admin/test-email');
        toast('Sent. Check your inbox and spam folder.');
      })),
    h('h3', {}, `Open reports (${open.length})`),
    open.length ? open.map(reportBox) : h('p', { class: 'muted' }, 'Nothing waiting. Nice.'),
    closed.length ? [h('h3', {}, 'Handled'), closed.map(reportBox)] : null,
  ].flat(Infinity).filter(Boolean));
}

function reportDialog(username, messageId = null) {
  const reason = h('select', {}, state.reportReasons.map((r) => h('option', { value: r }, r)));
  const details = h('textarea', { rows: 3, maxLength: 1000, placeholder: 'What happened? (optional)' });
  openModal(
    h('h3', {}, `Report @${username}`),
    messageId && h('p', { class: 'muted' }, 'The message you picked is sent to the moderators with your report.'),
    h('label', {}, 'Reason', reason),
    h('label', {}, 'Details', details),
    btn('Send report', async () => {
      await post('/api/reports', { username, reason: reason.value, details: details.value, messageId });
      closeModal();
      toast('Thank you. A moderator will take a look.');
    }, 'primary'));
}

function openProfile(username) {
  closeModal();
  if (username === state.me.username) {
    view = 'me';
  } else {
    view = 'profile';
    profileName = username;
  }
  chatWith = null;
  render();
}

async function renderProfile(main) {
  const page = h('div', { class: 'page' });
  main.append(page);
  const person = await api(`/api/users/${profileName}`);
  const u = person.username;
  const latestMoment = state.moments
    .filter((moment) => moment.user.username === u)
    .sort((a, b) => b.at - a.at)[0];

  const confirmThen = (question, action) => async () => {
    if (!window.confirm(question)) return;
    await friendDo(u, action);
  };

  const status = person.online ? 'Online now'
    : person.lastSeen ? `Offline · last seen ${new Date(person.lastSeen).toLocaleString()}` : 'Offline';

  page.append(
    h('div', { class: 'box row' },
      avatar(person, true),
      h('div', { class: 'grow' },
        h('h2', {}, person.name),
        h('p', { class: 'muted' }, `@${u} · ${status}`),
        h('div', { class: 'row' },
          relationButtons(person),
          person.relationship === 'friend' && btn('📞 Call', () => Calls.start(u, 'audio')),
          person.relationship === 'friend' && btn('🎥 Video', () => Calls.start(u, 'video')),
          btn('Recommend', () => recommend(u)),
          btn('Report', () => reportDialog(u), 'quiet'),
          person.relationship === 'friend' && btn('Remove friend', confirmThen(`Remove @${u}?`, 'remove'), 'quiet'),
          btn('Block', async () => {
            if (!window.confirm(`Block @${u}? They will not be able to find or contact you.`)) return;
            await post(`/api/friends/${u}`, { action: 'block' });
            view = 'friends';
            await refresh();
          }, 'quiet')))),
    person.aboutHidden
      ? h('div', { class: 'box muted' }, 'This About page is only visible to friends.')
      : h('div', { class: 'box' },
          h('h3', {}, 'About'),
          h('p', { class: 'text' }, person.bio || 'Nothing written yet.'),
          galleryGrid(person, false)));

  if (latestMoment) {
    const dot = h('span', { class: 'moment-glow-dot', 'aria-hidden': 'true' });
    dot.style.setProperty('--moment-color', latestMoment.color || CHAT_BACKGROUNDS[1][1]);
    page.append(h('div', { class: 'moment-profile-indicator', role: 'status' },
      dot, `${person.name} has a new moment`));
  }
}

// ------------------------------------------------------------ live events ---

function connect() {
  stream?.close();
  stream = new EventSource(`/api/events?client=${clientId}`);
  const on = (name, handler) => stream.addEventListener(name, (e) => handler(JSON.parse(e.data)));

  // After a dropped connection, catch up on anything we missed.
  on('ready', attempt(async () => {
    await refresh();
    if (chatParts?.groupId) return updateGroupChat();
    if (chatParts) {
      const { username } = chatParts;
      const data = await api(`/api/messages/${username}`);
      if (chatParts?.username !== username) return;
      data.messages.forEach((m) => {
        const old = messages.find((x) => x.id === m.id);
        if (!old || JSON.stringify(old) !== JSON.stringify(m)) upsertMessage(m);
      });
      markRead();
    }
  }));

  on('message', (m) => {
    if (m.buzz && m.from !== state.me.username) feelBuzz();
    const other = m.from === state.me.username ? m.to : m.from;
    if (m.from !== state.me.username) notifyMessage(m);
    if (view === 'chats' && chatWith === other) {
      if (m.from === other) chatParts && (chatParts.typing.textContent = '');
      upsertMessage(m);
      const friend = friendOf(other);
      if (friend && m.from === other && !document.hidden) {
        post(`/api/read/${other}`).then(refresh).catch(() => {});
        return;
      }
    } else if (m.from !== state.me.username) {
      const sender = friendOf(m.from);
      toast(`${sender?.important ? '★ Important message from ' : 'New message from '}${sender?.name || m.from}`);
    }
    refresh().catch(() => {});
  });

  on('group-message', (m) => {
    if (m.buzz && m.from !== state.me.username) feelBuzz();
    const group = (state.groups || []).find((item) => item.id === m.groupId);
    if (m.from !== state.me.username) notifyMessage(m, group?.name, { groupId: m.groupId });
    if (chatParts?.groupId === m.groupId) upsertMessage(m);
    refresh().catch(() => {});
  });

  on('background-request', showBackgroundRequest);
  on('background-changed', ({ other, color }) => {
    if (chatParts?.username === other) chatParts.feed.style.backgroundColor = color || '';
  });
  on('background-declined', () => toast('Your background suggestion was declined'));

  on('message-update', (m) => {
    if (messages.some((x) => x.id === m.id)) upsertMessage(m);
    updateQuotes(m.id, m);
    refresh().catch(() => {});
  });

  on('message-expired', ({ id }) => {
    updateQuotes(id, { id, gone: true });
    if (!messages.some((message) => message.id === id)) return;
    messages = messages.filter((message) => message.id !== id);
    if (chatParts) drawMessages();
    refresh().catch(() => {});
  });

  let typingTimer;
  on('typing', ({ from }) => {
    if (chatParts?.username !== from) return;
    chatParts.typing.textContent = `${friendOf(from)?.name || from} is typing`;
    clearTimeout(typingTimer);
    typingTimer = setTimeout(() => { if (chatParts) chatParts.typing.textContent = ''; }, 3000);
  });

  // Flip the dots straight away, everywhere that person appears.
  on('presence', ({ username, online }) => {
    for (const person of [state.me, ...state.friends, ...state.incoming, ...state.outgoing]) {
      if (person.username === username) person.online = online;
    }
    document.querySelectorAll(`[data-status="${username}"]`).forEach((label) => { label.textContent = online ? 'online' : 'offline'; });
    document.querySelectorAll(`[data-presence="${username}"]`).forEach((dot) => {
      dot.className = `dot ${online ? 'online' : 'offline'}`;
      dot.title = online ? 'Online' : 'Offline';
    });
  });

  on('signedout', ({ reason }) => {
    signedOut();
    toast(reason || 'You were signed out.');
  });
  on('refresh', () => refresh().catch(() => {}));
  on('call', (event) => Calls.onEvent(event));
  on('group-call', (event) => GroupCalls.onEvent(event));
  stream.onerror = () => {
    // EventSource reconnects on its own. Only check the session after a short
    // pause so a brief network blip does not force a full sign-out loop.
    clearTimeout(stream._sessionCheck);
    stream._sessionCheck = setTimeout(() => {
      if (!stream || stream.readyState === EventSource.CLOSED) return;
      api('/api/state').catch(() => {});
    }, 4000);
  };
}

// ----------------------------------------------------- shared from apps ---

// sw.js parks a picture shared from another app here until you choose who gets it.
async function receiveShared() {
  if (!new URLSearchParams(location.search).has('shared') || !('caches' in window)) return;
  history.replaceState(null, '', '/');
  const box = await caches.open('amoura-shared');
  const saved = await box.match('/shared-picture');
  if (!saved) return toast('Nothing to share. Try sharing the picture again.');
  await box.delete('/shared-picture');
  const blob = await saved.blob();
  const file = new File([blob], 'sticker', { type: blob.type });
  const sendTo = (label, params, open) => btn(label, () => previewSticker(file, async (picture) => {
    await uploadSticker(picture, params);
    open();
  }), 'share-target');
  const choices = [
    ...state.friends.map((f) => sendTo(f.name, { to: f.username }, () => openChat(f.username))),
    ...(state.groups || []).map((g) => sendTo(g.name, { group: g.id }, () => openGroup(g.id))),
  ];
  openModal(h('h2', {}, 'Send sticker to'),
    choices.length ? h('div', { class: 'share-targets' }, choices) : h('p', { class: 'muted' }, 'Add a mutual first.'));
}

// ------------------------------------------------------------------ start ---

// Invite links look like  https://yoursite/#u/username
function followInviteLink() {
  const chat = /^#chat\/([a-z0-9_.]{3,20})$/.exec(location.hash);
  if (chat && state && friendOf(chat[1])) {
    history.replaceState(null, '', location.pathname);
    return openChat(chat[1]);
  }
  const group = /^#group\/([a-zA-Z0-9_-]{6,80})$/.exec(location.hash);
  if (group && state && (state.groups || []).some((item) => item.id === group[1])) {
    history.replaceState(null, '', location.pathname);
    return openGroup(group[1]);
  }
  const match = /^#u\/([a-z0-9_.]{3,20})$/.exec(location.hash);
  if (!match || !state) return;
  history.replaceState(null, '', location.pathname);
  openProfile(match[1]);
}

async function start() {
  // Password-reset links use /reset-password?token=... (legacy hash links still work).
  const resetParams = new URLSearchParams(location.search);
  const queryToken = resetParams.get('token');
  const resetUsername = resetParams.get('username');
  if (location.pathname === '/reset-password') {
    if (/^[a-f0-9]{64}$/.test(queryToken || '')) return renderReset(queryToken);
    if (resetUsername) return renderResetCode(resetUsername.trim().toLowerCase().replace(/^@/, ''));
    return renderForgot();
  }
  const reset = /^#reset\/([a-f0-9]{64})$/.exec(location.hash);
  if (reset) return renderReset(reset[1]);
  if (location.pathname === '/reset-password') {
    history.replaceState(null, '', '/');
    toast('That reset link is incomplete. Ask for a new one.');
  }
  if (!state) {
    renderWaking();
    await whenAwake(renderWaking);
  }
  try {
    state = await api('/api/state', { retries: 4, timeoutMs: 15000 });
  } catch (error) {
    // A TypeError means the request never reached the server: no connection.
    return error instanceof TypeError ? renderOffline() : renderWelcome();
  }
  render();
  connect();
  restorePushSubscription().catch((error) => console.warn('Could not restore background notifications:', error.name));
  followInviteLink();
  attempt(receiveShared)();
  // After a disconnect or page reload, put the user back in the chat they had open
  // (unless an invite hash already opened one).
  if (!chatWith && !groupWith) {
    try {
      const saved = JSON.parse(sessionStorage.getItem('amoura-open') || 'null');
      if (saved?.type === 'direct' && friendOf(saved.id)) openChat(saved.id);
      else if (saved?.type === 'group' && (state.groups || []).some((g) => g.id === saved.id)) openGroup(saved.id);
    } catch {}
  }
  if (matchMedia('(display-mode: standalone)').matches || navigator.standalone) {
    setTimeout(maybePromptForNotifications, 0);
  }
}

document.addEventListener('visibilitychange', () => { if (!document.hidden && state) markRead(); });
window.addEventListener('hashchange', followInviteLink);

window.addEventListener('beforeinstallprompt', (event) => {
  event.preventDefault(); // we show our own button instead
  installPrompt = event;
});
window.addEventListener('appinstalled', () => {
  installPrompt = null;
  maybePromptForNotifications();
});
if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {});

Calls.init({ api, clientId, toast, nameOf: (u) => friendOf(u)?.name || `@${u}` });
GroupCalls.init({ api, clientId, toast, selfName: () => state?.me?.name || 'You' });
start();
function openGroup(id) {
  rememberChat();
  view = 'groups';
  groupWith = id;
  chatWith = null;
  messages = [];
  try { sessionStorage.setItem('amoura-open', JSON.stringify({ type: 'group', id })); } catch {}
  render();
}

async function renderGroups(main) {
  const groups = (state.groups || []).filter((group) => Boolean(group.chat?.archived) === showArchivedGroups);
  const top = h('div', { class: 'groups-heading' },
    h('div', {}, h('h1', {}, 'Your circles'), h('p', { class: 'muted' }, 'Private groups and open communities, all in one place.')),
    btn(showArchivedGroups ? '← Active groups' : 'Archived groups', () => {
      showArchivedGroups = !showArchivedGroups;
      render();
    }, 'quiet'),
    btn('＋ Create', () => createGroup('group'), 'primary'),
    btn('✧ Community', () => createGroup('community')),
    btn('Explore', () => exploreCommunities(), 'quiet'));
  const grid = h('div', { class: 'community-grid' },
    ...groups.map((g) => h('button', { class: 'community-card', onclick: () => openGroup(g.id) },
      h('div', { class: 'community-symbol' }, g.kind === 'community' ? '✧' : '◈'),
      h('strong', {}, g.chat?.title || g.name),
      h('span', {}, `${g.members} members · ${g.kind === 'community' ? 'Community' : 'Group'}`),
      h('small', {}, g.description || 'A space to connect.'))));
  main.append(h('section', { class: 'page groups-page' }, top,
    groups.length ? grid : h('div', { class: 'empty-community' },
      h('div', {}, '◈'),
      h('h2', {}, showArchivedGroups ? 'No archived groups' : 'Your next circle starts here'),
      h('p', {}, showArchivedGroups ? 'Archived circles will appear here.' : 'Create a close friends group or start a community around something you love.'))));
  if (groupWith) await renderGroupChat(main, groupWith);
}

async function exploreCommunities() {
  const result = await api('/api/groups/discover');
  const list = h('div', { class: 'discover-list' }, ...(result.groups.length ? result.groups.map((g) =>
    h('div', { class: 'discover-row' },
      h('div', { class: 'community-symbol small' }, '✧'),
      h('div', { class: 'grow' }, h('strong', {}, g.name), h('small', {}, `${g.members} members · ${g.description || 'Open community'}`)),
      btn('Join', attempt(async () => { await post(`/api/groups/${g.id}/join`, {}); closeModal(); await refresh(); }), 'primary')))
    : [h('p', { class: 'empty' }, 'No public communities yet. Start one and invite people in.')]));
  openModal(h('h2', {}, 'Discover communities'), h('p', { class: 'muted' }, 'Find your people around shared interests.'), list);
}

function createGroup(kind) {
  const name = h('input', { placeholder: kind === 'community' ? 'Community name' : 'Group name', maxLength: 48, required: true });
  const description = h('textarea', { placeholder: 'What brings everyone together?', maxLength: 240 });
  const members = h('div', { class: 'member-select' }, ...state.friends.map((f) => {
    const check = h('input', { type: 'checkbox', value: f.username });
    return h('label', {}, check, avatar(f), h('span', {}, f.name));
  }));
  openModal(h('h2', {}, kind === 'community' ? 'Create a community' : 'Create a group'),
    h('p', { class: 'muted' }, kind === 'community' ? 'Build a home for people who share an interest.' : 'Bring your people into one private space.'),
    h('label', {}, 'Name', name), h('label', {}, 'Description', description),
    h('h3', {}, 'Invite friends'), members,
    btn('Create space', attempt(async () => {
      const selected = [...members.querySelectorAll('input:checked')].map((x) => x.value);
      const result = await post('/api/groups', { name: name.value, description: description.value, kind, members: selected });
      closeModal(); await refresh(); openGroup(result.group.id);
    }), 'primary'));
}

async function renderGroupChat(main, id) {
  const group = (state.groups || []).find((g) => g.id === id);
  if (!group) return;
  const section = h('section', { class: 'group-chat' });
  const feed = h('div', { class: 'messages group-messages' });
  const searchInput = h('input', {
    type: 'search', class: 'chat-search', hidden: true, placeholder: 'Search messages…', 'aria-label': 'Search messages',
    oninput: () => drawMessages(),
    onblur: (e) => { if (!e.target.value) e.target.hidden = true; },
  });
  const pinnedBanner = h('div', { class: 'pinned-message', hidden: true });
  const groupTitle = h('strong', {}, group.chat?.title || group.name);
  let groupImage = group.chat?.image
    ? h('img', { class: 'community-image', src: group.chat.image, alt: '' })
    : h('div', { class: 'community-symbol small' }, group.kind === 'community' ? '✧' : '◈');
  const input = h('textarea', {
    placeholder: 'Message…', maxLength: 4000, 'aria-label': `Message ${group.name}`,
    onkeydown: (e) => {
      if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
        e.preventDefault();
        send();
      }
    },
  });
  const disappearAfter = h('input', { type: 'checkbox', checked: false, 'aria-label': 'Disappear after 24 hours' });
  const send = attempt(async () => {
    const text = input.value.trim(); if (!text) return;
    emptied(input);
    const answered = replyingTo;
    const fields = replyFields();
    setReply(null);
    try {
      await post(`/api/groups/${id}/messages`, { text, disappearAfter: disappearAfter.checked, ...fields });
    } catch (error) {
      input.value = text;
      input.dispatchEvent(new Event('input'));
      setReply(answered);
      throw error;
    }
  });
  section.append(h('header', {}, iconBtn('back', 'Back to groups', leaveChat, 'quiet'),
    groupImage,
    h('div', { class: 'grow' }, groupTitle, h('small', {}, `${group.members} members`)),
    iconBtn('versus', 'This or That', () => openThisOrThat(`/api/groups/${id}/messages`, disappearAfter), 'quiet'),
    chatOptionsMenu('group', id, group.chat?.title || group.name)),
    searchInput, pinnedBanner, feed, replyBar());
  const tray = stickerTray(`/api/groups/${id}/messages`, { group: id }, disappearAfter);
  section.append(tray, composer({ input, tray, disappearAfter, send }));
  main.append(section);
  chatParts = {
    feed, username: null, groupId: id, id, scope: 'group',
    settings: group.chat || {}, searchInput, pinnedBanner, titleNode: groupTitle,
    imageNode: groupImage, defaultTitle: group.name,
  };
  const loaded = await api(`/api/groups/${id}/messages`);
  if (chatParts?.groupId !== id) return;
  messages = loaded.messages;
  chatParts.settings = loaded.settings || group.chat || {};
  updatePinnedBanner(loaded.pinnedMessage || null, loaded.settings?.pinnedMessageId);
  drawMessages(true);
}

async function updateGroupChat() {
  if (!chatParts?.groupId) return;
  const id = chatParts.groupId;
  const data = await api(`/api/groups/${id}/messages`);
  if (chatParts?.groupId === id) {
    messages = data.messages;
    chatParts.settings = data.settings || chatParts.settings;
    const group = (state.groups || []).find((item) => item.id === id);
    if (group) {
      chatParts.titleNode.textContent = chatParts.settings.title || group.name;
      const nextImage = group.chat?.image
        ? h('img', { class: 'community-image', src: group.chat.image, alt: '' })
        : h('div', { class: 'community-symbol small' }, group.kind === 'community' ? '✧' : '◈');
      chatParts.imageNode.replaceWith(nextImage);
      chatParts.imageNode = nextImage;
    }
    updatePinnedBanner(data.pinnedMessage || null, data.settings?.pinnedMessageId);
    drawMessages();
  }
}


