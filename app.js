'use strict';

// Everything you see on screen. Text from other people is only ever inserted as
// plain text (never as HTML), so nobody can sneak code into your page.

const clientId = Array.from(crypto.getRandomValues(new Uint8Array(12)), (n) => n.toString(16).padStart(2, '0')).join('');

let state = null;      // what the server last told us about "me"
let view = 'chats';    // chats | friends | nearby | moments | me | profile
let chatWith = null;
let groupWith = null;   // username of the open conversation
let showArchivedChats = false;
let showArchivedGroups = false;
let profileName = null;
let messages = [];     // messages of the open conversation
let stream = null;     // live event stream
let chatParts = null;  // pieces of the open chat we update in place
let recorder = null;   // active voice-note recording
let shownOnce = null;  // temporary URL of a view-once picture
let drafts = {};       // unsaved edits on "My profile", kept across redraws
let installPrompt = null; // the browser's "install this app" offer, when it makes one
let pushReady = false;
const SITE_ZOOM_KEY = 'amoura-site-zoom';
const SITE_ZOOM_MIN = 0.7;
const SITE_ZOOM_MAX = 1.3;
let siteZoom = readSiteZoom();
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

function readSiteZoom() {
  try {
    const saved = localStorage.getItem(SITE_ZOOM_KEY);
    if (saved === null) return 1;
    const value = Number(saved);
    return Number.isFinite(value) ? Math.min(SITE_ZOOM_MAX, Math.max(SITE_ZOOM_MIN, value)) : 1;
  } catch { return 1; }
}

function setSiteZoom(value) {
  siteZoom = Math.min(SITE_ZOOM_MAX, Math.max(SITE_ZOOM_MIN, Math.round(value * 10) / 10));
  document.documentElement.style.zoom = String(siteZoom);
  try { localStorage.setItem(SITE_ZOOM_KEY, String(siteZoom)); } catch (error) {
    console.warn('Could not save site zoom preference:', error.name);
  }
  return siteZoom;
}

setSiteZoom(siteZoom);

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
  const height = viewport ? viewport.height : window.innerHeight;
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
    if (attempt < retries && [502, 503, 504].includes(response.status)) {
      await response.body?.cancel();
      await new Promise((resolve) => setTimeout(resolve, 500 * (2 ** attempt)));
      continue;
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
function pickFile(accept, getParams) {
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
  if (view === 'settings') render();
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

// ------------------------------------------------------------- app frame ---

function render() {
  stopRecording(false); // leaving a screen cancels a recording, so nothing is sent by surprise
  const unread = state.friends.reduce((sum, f) => sum + f.unread, 0);
  const tab = (id, label, count) => h('button', {
    class: `nav-tab${view === id ? ' active' : ''}`,
    onclick: () => { view = id; chatWith = null; render(); },
  }, label, count ? h('span', { class: 'badge' }, String(count)) : null);

  const main = h('main', {});
  document.getElementById('root').replaceChildren(h('div', { class: 'shell' },
    h('nav', {},
      h('div', { class: 'brand' }, 'Amoura'),
      tab('chats', 'Chats', unread),
      tab('groups', 'Groups & communities', (state.groups || []).length),
      tab('friends', 'Friends', state.incoming.length),
      tab('nearby', 'Nearby'),
      tab('moments', 'Moments'),
      tab('me', 'My profile'),
      tab('settings', 'Settings'),
      state.me.admin ? tab('admin', 'Admin', state.openReports) : null),
    main));

  chatParts = null;
  const views = { chats: renderChats, groups: renderGroups, friends: renderFriends, nearby: renderNearby, moments: renderMoments, me: renderMe, settings: renderSettings, profile: renderProfile, admin: renderAdmin };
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
    const tools = chatParts.list.querySelector('.chat-list-tools');
    chatParts.list.replaceChildren(tools, ...chatListRows());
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
  // Don't redraw a page while someone is typing in it.
  if (document.activeElement?.matches('main input, main textarea, main select')) return updateBadges();
  // Leave search results on screen, and don't cut off a video that is playing.
  const playing = [...document.querySelectorAll('main video, main audio')].some((el) => !el.paused);
  if (view === 'nearby' || playing) return updateBadges();
  render();
}

function updateBadges() {
  const counts = [state.friends.reduce((sum, f) => sum + f.unread, 0), (state.groups || []).length, state.incoming.length];
  document.querySelectorAll('nav button').forEach((button, index) => {
    if (index > 2) return;
    button.querySelector('.badge')?.remove();
    if (counts[index]) button.append(h('span', { class: 'badge' }, String(counts[index])));
  });
}

// ------------------------------------------------------------------ chats ---

function preview(m) {
  if (!m) return 'Say hello';
  if (m.deleted) return 'Message unsent';
  if (m.viewOnce) return m.opened ? 'Opened' : 'View-once media';
  if (m.card) return `Shared @${m.card.username}`;
  if (m.media) {
    if (m.media.voice) return 'Voice note';
    return m.media.type.startsWith('video/') ? 'Video' : 'Photo';
  }
  return m.text;
}

function chatListRows() {
  if (!state.friends.length) {
    return [h('p', { class: 'empty' }, 'No chats yet. Find people under Friends, or send them your username.')];
  }
  const visible = state.friends.filter((friend) => Boolean(friend.chat?.archived) === showArchivedChats);
  if (!visible.length) return [h('p', { class: 'empty' }, showArchivedChats ? 'No archived chats.' : 'No active chats.')];
  return [...visible]
    .sort((a, b) => Number(Boolean(b.important)) - Number(Boolean(a.important))
      || (b.last?.at || 0) - (a.last?.at || 0))
    .map((f) => personRow(f, `${f.important ? '★ Important · ' : ''}${preview(f.last)}`,
      [importantButton(f), ...(f.unread ? [h('span', { class: 'badge' }, String(f.unread))] : [])],
      () => openChat(f.username)));
}

function openChat(username) {
  view = 'chats';
  chatWith = username;
  shownBackgroundRequest = null;
  messages = [];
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
    { id: 'search', label: 'Search in chat', run: () => chatParts?.searchInput?.focus() },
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
      btn('▧  Photo or video', () => { closeModal(); pickFile('image/*,video/*', () => ({ purpose: 'message', to: who, viewOnce: once.checked ? '1' : '0', disappearAfter: disappearAfterControl.checked ? '1' : '0' })); }, 'share-tile'),
      btn('✦  Make a sticker', () => { closeModal(); openStickerMaker(who, null, disappearAfterControl); }, 'share-tile')));
  openModal(content, btn('Done', closeModal, 'primary'));
}

function openStickerMaker(who, groupId = null, disappearAfterControl = null) {
  const shouldDisappear = disappearAfterControl?.checked !== false;
  const choices = ['✨','💙','😂','🥹','🔥','🌙','🫶','💫','🎉','🌸','😍','🤍','😎','👏','💯','🥰'];
  const preview = h('div', { class: 'sticker-preview' }, '✨');
  const grid = h('div', { class: 'sticker-grid' }, choices.map((emoji) =>
    btn(emoji, () => { preview.textContent = emoji; preview.dataset.emoji = emoji; }, 'sticker-choice')));
  const upload = h('input', { type: 'file', accept: 'image/png,image/jpeg,image/webp,image/gif' });
  openModal(h('h2', {}, 'Sticker studio'),
    h('p', { class: 'muted' }, 'Pick a signature sticker or turn your own image into one.'),
    preview, grid,
    h('label', {}, 'Upload your own sticker image', upload),
    btn('Send sticker', attempt(async () => {
      if (upload.files?.[0]) {
        await api(`/api/upload?${new URLSearchParams({ purpose: 'sticker', ...(groupId ? { group: groupId } : { to: who }), disappearAfter: shouldDisappear ? '1' : '0' })}`, { method: 'POST', file: upload.files[0] });
      } else if (groupId) {
        await post(`/api/groups/${groupId}/messages`, { sticker: preview.dataset.emoji || '✨', disappearAfter: shouldDisappear });
      } else {
        await post(`/api/messages/${who}`, { sticker: preview.dataset.emoji || '✨', disappearAfter: shouldDisappear });
      }
      closeModal();
    }), 'primary'));
}

async function renderChats(main) {
  const list = h('div', { class: 'chat-list' },
    h('div', { class: 'chat-list-tools' },
      btn(showArchivedChats ? '← Active chats' : 'Archived chats', () => {
        showArchivedChats = !showArchivedChats;
        render();
      }, 'quiet')),
    ...chatListRows());
  const chat = h('section', { class: 'chat' });
  main.append(h('div', { class: chatWith ? 'chat-layout open' : 'chat-layout' }, list, chat));

  const friend = chatWith && friendOf(chatWith);
  if (!friend) return chat.append(h('p', { class: 'empty' }, 'Choose a friend to start chatting.'));

  const who = friend.username;
  const feed = h('div', { class: 'messages' });
  const searchInput = h('input', {
    type: 'search', class: 'chat-search', placeholder: 'Search messages…', 'aria-label': 'Search messages',
    oninput: () => drawMessages(),
  });
  const pinnedBanner = h('div', { class: 'pinned-message', hidden: true });
  const initialSettings = friend.chat || {};
  const chatAvatar = avatar({ ...friend, avatar: initialSettings.image || friend.avatar });
  const chatTitle = h('strong', { class: 'clickable', onclick: () => openProfile(who) }, initialSettings.title || friend.name);
  const typing = h('div', { class: 'typing' });
  const disappearAfter = h('input', { type: 'checkbox', checked: true, 'aria-label': 'Disappear after 24 hours' });
  let lastTypingPing = 0;

  const input = h('textarea', {
    placeholder: 'Message…', maxLength: 4000, 'aria-label': 'Message',
    oninput: () => {
      if (Date.now() - lastTypingPing > 2000) {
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
    input.value = '';
    try {
      await post(`/api/messages/${who}`, { text, disappearAfter: disappearAfter.checked });
    } catch (error) {
      input.value = text; // give the words back if sending failed
      throw error;
    }
  });

  chat.append(
    h('header', {},
      btn('←', () => { chatWith = null; render(); }, 'quiet back', 'Back to chats'),
      chatAvatar,
      h('div', { class: 'grow' }, chatTitle),
      btn('◐', () => suggestChatBackground(who), 'quiet', 'Suggest a chat background (both people must agree)'),
      btn('◖', () => Calls.start(who, 'audio'), 'call-action', 'Start a voice call'),
      btn('▣', () => Calls.start(who, 'video'), 'call-action', 'Start a video call'),
      chatOptionsMenu('direct', who, initialSettings.title || friend.name)),
    searchInput, pinnedBanner, feed,
    typing,
    h('div', { class: 'composer' },
      btn('＋', () => openShareMenu(who, disappearAfter), 'attach-action', 'Open sharing options'),
      btn('◉', (e) => toggleRecording(who, e.target, disappearAfter.checked), 'voice-action', 'Hold to record or tap to send a voice note'),
      h('div', { class: 'grow' }, input),
      h('label', { class: 'message-expiry', title: 'Checked messages disappear after 24 hours; unchecked messages are kept.' }, disappearAfter, '24h'),
      btn('Send', sendText, 'primary')));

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
  feed.replaceChildren(...visible.map(bubble));
  if (!messages.length) feed.append(h('p', { class: 'empty' }, 'No messages yet.'));
  else if (query && !visible.length) feed.append(h('p', { class: 'empty' }, 'No messages match that search.'));
  if (forceBottom || nearBottom) {
    feed.scrollTop = feed.scrollHeight;
    // Pictures change the height once they load.
    feed.querySelectorAll('img').forEach((img) => img.addEventListener('load', () => { feed.scrollTop = feed.scrollHeight; }));
  }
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
  feed.append(bubble(message));
  feed.scrollTop = feed.scrollHeight;
  feed.lastElementChild.querySelector('img')?.addEventListener('load', () => { feed.scrollTop = feed.scrollHeight; });
}

function bubble(m) {
  const mine = m.from === state.me.username;
  const content = [];

  if (m.deleted) {
    content.push(h('em', { class: 'muted' }, 'Message unsent'));
  } else if (m.viewOnce) {
    if (m.opened) content.push(h('em', { class: 'muted' }, 'View-once · opened'));
    else if (mine) content.push(h('em', {}, 'View-once · sent'));
    else content.push(btn('👁 Open once', () => openOnce(m.id), 'primary'));
  } else if (m.media) {
    content.push(mediaElement(m.media.url, m.media.type));
  }
  if (m.sticker && m.media) content.push(h('img', { class: 'sticker-message', src: m.media.url, alt: 'Sticker' }));
  else if (m.sticker) content.push(h('div', { class: 'emoji-sticker' }, m.sticker));
  if (m.text) content.push(h('div', { class: 'text' }, m.text));
  if (m.card) {
    content.push(personRow(m.card,
      m.card.username === state.me.username ? 'That is you' : `@${m.card.username} · recommended`));
  }

  const picker = h('span', { class: 'picker', hidden: true },
    state.reactions.map((emoji) => btn(emoji, () => post(`/api/message/${m.id}/react`, { emoji }), 'quiet')));

  const time = new Date(m.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  return h('div', { class: mine ? 'bubble mine' : 'bubble', 'data-id': m.id },
    content,
    h('div', { class: 'meta' },
      h('span', {}, Object.values(m.reactions).join(' ')),
      h('span', {}, time),
      m.expiresAt && h('span', { title: 'This message disappears after 24 hours' }, '⏳ 24h'),
      m.edited && h('span', { class: 'edited-tag' }, 'edited'),
      mine && h('span', { title: m.read ? 'Read' : 'Sent' }, m.read ? '✓✓ Read' : '✓'),
      !m.deleted && btn('React', () => { picker.hidden = !picker.hidden; }, 'quiet'),
      !m.deleted && btn(chatParts?.settings?.pinnedMessageId === m.id ? 'Unpin' : 'Pin',
        () => pinMessage(m), 'quiet'),
      !mine && !m.deleted && btn('Report', () => reportDialog(m.from, m.id), 'quiet'),
      mine && !m.deleted && !m.media && !m.sticker && btn('Edit', () => editMessage(m), 'quiet'),
      mine && !m.deleted && btn('Unsend', () => api(`/api/message/${m.id}`, { method: 'DELETE' }), 'quiet')),
    picker);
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
    button.textContent = '🎤';
    button.classList.remove('recording');
    if (!session.send) return;
    const blob = new Blob(chunks, { type: (media.mimeType || 'audio/webm').split(';')[0] });
    await api(`/api/upload?${new URLSearchParams({ purpose: 'message', to, disappearAfter: session.disappearAfter ? '1' : '0' })}`, { method: 'POST', file: blob });
  });
  session.limit = setTimeout(() => stopRecording(true), 3 * 60 * 1000);
  recorder = session;
  media.start();
  button.textContent = '⏹';
  button.classList.add('recording');
  toast('Recording… tap ⏹ to send. Leaving the chat cancels it.');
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

function renderFriends(main) {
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

  const section = (title, rows, emptyText) => h('div', { class: 'box' },
    h('h3', {}, title), rows.length ? rows : h('p', { class: 'muted' }, emptyText));
  const onlineSection = section('People online', [], 'Loading people online…');

  main.append(h('div', { class: 'page' },
    h('div', { class: 'box' },
      h('h2', {}, 'Find people'),
      h('p', { class: 'muted' }, `Your username is @${state.me.username}`),
      h('p', {}, btn('Share my username', () => shareProfile(state.me.username))),
      search, results),
    onlineSection,
    section('Friend requests', state.incoming.map((p) => personRow(p, null, relationButtons({ ...p, relationship: 'incoming' }))), 'No new requests.'),
    section('Sent', state.outgoing.map((p) => personRow(p, null, relationButtons({ ...p, relationship: 'outgoing' }))), 'Nothing waiting.'),
    section('Important friends', state.friends.filter((p) => p.important)
      .map((p) => personRow(p, 'Priority messages', [importantButton(p), ...relationButtons({ ...p, relationship: 'friend' })])),
    'Mark friends important to move their chats to the top and prioritize alerts.'),
    section('Your friends', state.friends.map((p) => personRow(p, null,
      [importantButton(p), ...relationButtons({ ...p, relationship: 'friend' })])), 'No friends added yet.'),
    state.blocked.length ? section('Blocked', state.blocked.map((u) =>
      h('div', { class: 'row' }, h('span', { class: 'grow' }, `@${u}`), btn('Unblock', () => friendDo(u, 'unblock')))), '') : null));
  attempt(async () => {
    const { people } = await api('/api/users/online');
    onlineSection.replaceWith(section('People online', people.map((person) =>
      personRow(person, null, relationButtons(person))), 'No one online right now.'));
  })();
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

function renderNearby(main) {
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

  main.append(h('div', { class: 'page' },
    h('div', { class: 'box' },
      h('h2', {}, 'People nearby'),
      h('p', { class: 'muted' }, 'Others only see a rough distance, never your exact spot. A shared location expires after one hour. Be careful when meeting someone you only know online.'),
      h('label', {}, 'Who can see that I am near', sharing),
      find),
    h('div', { class: 'box' }, results)));
}

// ---------------------------------------------------------------- moments ---

function renderMoments(main) {
  const caption = h('input', { placeholder: 'Caption (optional)', maxLength: 200, 'aria-label': 'Caption' });
  const glowColor = h('select', { 'aria-label': 'Profile glow color' },
    ...CHAT_BACKGROUNDS.map(([name, color]) => h('option', { value: color }, name)));
  glowColor.value = CHAT_BACKGROUNDS[1][1];
  const glowPreview = h('span', { class: 'moment-glow-dot', 'aria-hidden': 'true' });
  const updateGlowPreview = () => glowPreview.style.setProperty('--moment-color', glowColor.value);
  updateGlowPreview();
  glowColor.addEventListener('change', updateGlowPreview);
  const tiles = state.moments.slice().reverse().map((m) => h('figure', { class: 'tile' },
    mediaElement(m.url, m.type),
    h('figcaption', {},
      h('strong', {}, m.user.name),
      h('div', {}, m.caption),
      m.user.username === state.me.username
        ? btn('Delete', async () => { await api(`/api/stories/${m.id}`, { method: 'DELETE' }); await refresh(); }, 'quiet')
        : btn('Reply', () => openChat(m.user.username), 'quiet'))));

  main.append(h('div', { class: 'page' },
    h('div', { class: 'box' },
      h('h2', {}, 'Moments'),
      h('p', { class: 'muted' }, 'Photos and videos your friends can see for 24 hours.'),
      caption,
      h('label', { class: 'moment-color-picker' },
        'Profile glow color', glowColor, glowPreview),
      h('p', {}),
      btn('Add a moment', () => pickFile('image/*,video/*', () => ({
        purpose: 'story', caption: caption.value, color: glowColor.value,
      })), 'primary')),
    tiles.length ? h('div', { class: 'gallery' }, tiles) : h('p', { class: 'muted' }, 'Nothing here yet.'),
    liveMediaGrid(state.me, true)));
}

// --------------------------------------------------------------- profiles ---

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

async function renderMe(main) {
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

  page.append(
    h('div', { class: 'box row' },
      avatar(state.me, true),
      h('div', { class: 'grow' },
        h('h2', {}, state.me.name),
        h('p', { class: 'muted' }, `@${state.me.username}`),
        h('div', { class: 'row' },
          btn('Change profile picture', () => pickFile('image/*', () => ({ purpose: 'avatar' }))),
          btn('Share my username', () => shareProfile(state.me.username)),
          btn('Sign out', async () => {
            Calls.hangUp();
            await GroupCalls.leave();
            await removePushSubscription();
            await post('/api/logout');
            signedOut();
          })))),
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
    h('div', { class: 'box' },
      h('h3', {}, 'My pictures and videos'),
      caption,
      h('p', {}),
      h('p', {}, btn('Add picture or video', () => pickFile('image/*,video/*', () => ({ purpose: 'gallery', caption: caption.value })))),
      galleryGrid(mine, true)),
    emailBox(), installBox(), deleteBox());
}

function renderSettings(main) {
  const page = h('div', { class: 'page' });
  main.append(page);
  page.append(
    h('div', { class: 'box' },
      h('h2', {}, 'Settings'),
      h('p', { class: 'muted' }, 'Manage message alerts, vibration, and device access.')),
    siteZoomBox(),
    keptMediaBox(),
    notificationBox(),
    deviceAccessBox());
}

function siteZoomBox() {
  const level = h('output', { class: 'site-zoom-level', 'aria-live': 'polite' });
  const zoomOut = btn('−', () => updateZoom(siteZoom - 0.1), 'quiet', 'Zoom out on the whole site');
  const zoomIn = btn('+', () => updateZoom(siteZoom + 0.1), 'quiet', 'Zoom in on the whole site');
  const reset = btn('Reset', () => updateZoom(1), 'quiet', 'Reset site zoom');
  function updateZoom(value) {
    setSiteZoom(value);
    level.value = `${Math.round(siteZoom * 100)}%`;
    level.textContent = level.value;
    zoomOut.disabled = siteZoom <= SITE_ZOOM_MIN;
    zoomIn.disabled = siteZoom >= SITE_ZOOM_MAX;
  }
  updateZoom(siteZoom);
  return h('div', { class: 'box site-zoom' },
    h('h3', {}, 'Site display size'),
    h('p', { class: 'muted' }, 'Zoom the whole site to fit your phone. Browser pinch-to-zoom is also enabled.'),
    h('div', { class: 'row site-zoom-controls', role: 'group', 'aria-label': 'Site zoom controls' },
      zoomOut, level, zoomIn, reset));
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
    h('p', { class: 'muted' }, 'Get message alerts. If your browser and device support it, background push can show notifications while Amoura is closed. You can change this later in Settings.'),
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
    h('div', { class: 'box' }, h('h2', {}, 'Admin'), h('p', { class: 'muted' }, 'Only you and the other admins can see this page.'), search, results),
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
    refresh().catch(() => {});
  });

  on('message-expired', ({ id }) => {
    if (!messages.some((message) => message.id === id)) return;
    messages = messages.filter((message) => message.id !== id);
    if (chatParts) drawMessages();
    refresh().catch(() => {});
  });

  let typingTimer;
  on('typing', ({ from }) => {
    if (chatParts?.username !== from) return;
    chatParts.typing.textContent = `${friendOf(from)?.name || from} is typing…`;
    clearTimeout(typingTimer);
    typingTimer = setTimeout(() => { if (chatParts) chatParts.typing.textContent = ''; }, 3000);
  });

  // Flip the dots straight away, everywhere that person appears.
  on('presence', ({ username, online }) => {
    for (const person of [state.me, ...state.friends, ...state.incoming, ...state.outgoing]) {
      if (person.username === username) person.online = online;
    }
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
    // The browser retries by itself. If our session is gone, go to sign in.
    api('/api/state').catch(() => {});
  };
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
  if (!state) showCard(h('h1', {}, 'Amoura'), h('p', { class: 'muted' }, 'Connecting securely…'));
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
function openGroup(id) { view = 'groups'; groupWith = id; chatWith = null; render(); }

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
    type: 'search', class: 'chat-search', placeholder: 'Search messages…', 'aria-label': 'Search messages',
    oninput: () => drawMessages(),
  });
  const pinnedBanner = h('div', { class: 'pinned-message', hidden: true });
  const groupTitle = h('strong', {}, group.chat?.title || group.name);
  let groupImage = group.chat?.image
    ? h('img', { class: 'community-image', src: group.chat.image, alt: '' })
    : h('div', { class: 'community-symbol small' }, group.kind === 'community' ? '✧' : '◈');
  const input = h('textarea', { placeholder: `Message ${group.name}…`, maxLength: 4000 });
  const disappearAfter = h('input', { type: 'checkbox', checked: true, 'aria-label': 'Disappear after 24 hours' });
  const send = attempt(async () => {
    const text = input.value.trim(); if (!text) return;
    input.value = '';
    await post(`/api/groups/${id}/messages`, { text, disappearAfter: disappearAfter.checked });
  });
  section.append(h('header', {}, btn('←', () => { groupWith = null; render(); }, 'quiet'),
    groupImage,
    h('div', { class: 'grow' }, groupTitle, h('small', {}, `${group.members} members`)),
    btn('＋ Sticker', () => openStickerMaker(null, id, disappearAfter), 'quiet'),
    chatOptionsMenu('group', id, group.chat?.title || group.name)),
    searchInput, pinnedBanner, feed, h('div', { class: 'composer' }, input,
      h('label', { class: 'message-expiry', title: 'Checked messages disappear after 24 hours; unchecked messages are kept.' }, disappearAfter, '24h'),
      btn('Send', send, 'primary')));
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


