'use strict';

const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const fs = require('node:fs/promises');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const root = path.join(__dirname, '..');

async function freePort() {
  const socket = net.createServer();
  await new Promise((resolve, reject) => socket.listen(0, '127.0.0.1', resolve).once('error', reject));
  const { port } = socket.address();
  await new Promise((resolve, reject) => socket.close((error) => error ? reject(error) : resolve()));
  return port;
}

function startServer(port, dataDir, appRoot) {
  const child = spawn(process.execPath, [path.join(appRoot, 'server.js')], {
    cwd: appRoot,
    env: { ...process.env, PORT: String(port), DATA_DIR: dataDir },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  child.stdout.on('data', (chunk) => { output += chunk; });
  child.stderr.on('data', (chunk) => { output += chunk; });
  return { child, getOutput: () => output };
}

async function waitForServer(port, server) {
  const deadline = Date.now() + 10000;
  while (Date.now() < deadline) {
    if (server.child.exitCode !== null) throw new Error(`Amoura exited before starting:\n${server.getOutput()}`);
    try {
      const response = await fetch(`http://127.0.0.1:${port}/`);
      if (response.ok) return;
    } catch (error) {
      if (!['ECONNREFUSED', 'ECONNRESET'].includes(error.cause?.code)) throw error;
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`Amoura did not start:\n${server.getOutput()}`);
}

async function stopServer(server) {
  if (server.child.exitCode !== null) return;
  const exited = once(server.child, 'exit');
  server.child.kill();
  await Promise.race([exited, new Promise((resolve) => setTimeout(resolve, 3000))]);
}

async function api(port, endpoint, { cookie, method = 'GET', body } = {}) {
  const response = await fetch(`http://127.0.0.1:${port}${endpoint}`, {
    method,
    headers: {
      ...(cookie ? { Cookie: cookie } : {}),
      ...(body ? { 'Content-Type': 'application/json', 'X-Amoura': '1' } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { response, data: await response.json().catch(() => ({})) };
}

async function exerciseApp(appRoot, t) {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'amoura-feature-test-'));
  const port = await freePort();
  let server = startServer(port, dataDir, appRoot);
  t.after(async () => {
    await stopServer(server);
    await fs.rm(dataDir, { recursive: true, force: true });
  });
  await waitForServer(port, server);

  const register = async (username) => {
    const { response, data } = await api(port, '/api/register', {
      method: 'POST',
      body: { username, name: username, email: `${username}@example.test`, password: 'password123', adult: true },
    });
    assert.equal(response.status, 200, JSON.stringify(data));
    return response.headers.get('set-cookie').split(';')[0];
  };
  const alice = await register('alice');
  const bob = await register('bob');
  const missingEmail = await api(port, '/api/register', {
    method: 'POST',
    body: { username: 'noemail', name: 'noemail', email: '', password: 'password123', adult: true },
  });
  assert.equal(missingEmail.response.status, 400);
  const duplicateEmail = await api(port, '/api/register', {
    method: 'POST',
    body: { username: 'duplicate', name: 'duplicate', email: 'alice@example.test', password: 'password123', adult: true },
  });
  assert.equal(duplicateEmail.response.status, 409);
  const request = async (cookie, endpoint, body) => {
    const result = await api(port, endpoint, { cookie, method: 'POST', body });
    assert.equal(result.response.status, 200, JSON.stringify(result.data));
    return result.data;
  };

  await request(alice, '/api/email', { email: 'alice-recovery@example.test', password: 'password123' });
  const profile = await api(port, '/api/state', { cookie: alice });
  assert.equal(profile.data.me.email, 'alice-recovery@example.test');
  const duplicateRecoveryEmail = await api(port, '/api/email', {
    cookie: bob, method: 'POST', body: { email: 'alice-recovery@example.test', password: 'password123' },
  });
  assert.equal(duplicateRecoveryEmail.response.status, 409);

  await request(alice, '/api/friends/bob', { action: 'request' });
  await request(bob, '/api/friends/alice', { action: 'accept' });

  const expires = await request(alice, '/api/messages/bob', { text: 'expires' });
  assert.ok(expires.expiresAt >= Date.now() + 23 * 60 * 60 * 1000);
  const kept = await request(alice, '/api/messages/bob', { text: 'keep this', disappearAfter: false });
  assert.equal(kept.expiresAt, null);

  const suggestion = await request(alice, '/api/chat-background/bob', {
    action: 'request', color: '#203c62',
  });
  assert.equal(suggestion.pending, true);
  let history = await api(port, '/api/messages/alice', { cookie: bob });
  assert.deepEqual(history.data.backgroundRequest, { from: 'alice', color: '#203c62' });
  const accepted = await request(bob, '/api/chat-background/alice', { action: 'accept' });
  assert.equal(accepted.background, '#203c62');
  for (const cookie of [alice, bob]) {
    history = await api(port, `/api/messages/${cookie === alice ? 'bob' : 'alice'}`, { cookie });
    assert.equal(history.data.background, '#203c62');
    assert.equal(history.data.backgroundRequest, null);
  }
  await request(alice, '/api/chat-background/bob', { action: 'request', color: '#512e4a' });
  await request(bob, '/api/chat-background/alice', { action: 'decline' });
  history = await api(port, '/api/messages/bob', { cookie: alice });
  assert.equal(history.data.background, '#203c62');
  assert.equal(history.data.backgroundRequest, null);

  const invalid = await api(port, '/api/chat-background/bob', {
    cookie: alice, method: 'POST', body: { action: 'request', color: 'url(javascript:alert(1))' },
  });
  assert.equal(invalid.response.status, 400);

  await new Promise((resolve) => setTimeout(resolve, 250));
  await stopServer(server);
  const dbFile = path.join(dataDir, 'db.json');
  const db = JSON.parse(await fs.readFile(dbFile, 'utf8'));
  const expiring = db.messages.find((message) => message.text === 'expires');
  expiring.expiresAt = 1;
  db.stories.push({ id: 'expired-story', owner: 'alice', file: null, at: 1 });
  await fs.writeFile(dbFile, JSON.stringify(db));

  server = startServer(port, dataDir, appRoot);
  await waitForServer(port, server);
  await new Promise((resolve) => setTimeout(resolve, 250));
  const savedHistory = await api(port, '/api/messages/bob', { cookie: alice });
  assert.deepEqual(savedHistory.data.messages.map((message) => message.text), ['keep this']);
  const state = await api(port, '/api/state', { cookie: bob });
  assert.equal(state.response.status, 200);
  assert.equal(state.data.me.username, 'bob');
  const persisted = JSON.parse(await fs.readFile(dbFile, 'utf8'));
  assert.deepEqual(Object.keys(persisted.users).sort(), ['alice', 'bob']);
  assert.equal(persisted.users.alice.email, 'alice-recovery@example.test');
  assert.equal(persisted.stories.some((story) => story.id === 'expired-story'), false);
}

test('messages expire by default, can be kept, and shared backgrounds require acceptance', { timeout: 60000 }, async (t) => {
  await t.test('root app', { timeout: 30000 }, (nested) => exerciseApp(root, nested));
  await t.test('nested app', { timeout: 30000 }, (nested) => exerciseApp(path.join(root, 'amoura'), nested));
});

test('replies quote a message from the same chat and never keep unsent text', async (t) => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'amoura-reply-test-'));
  const port = await freePort();
  const server = startServer(port, dataDir, root);
  t.after(async () => {
    await stopServer(server);
    await fs.rm(dataDir, { recursive: true, force: true });
  });
  await waitForServer(port, server);

  const cookies = {};
  for (const username of ['ann', 'ben', 'cat']) {
    const { response } = await api(port, '/api/register', {
      method: 'POST',
      body: { username, password: 'password123', email: `${username}@example.com`, adult: true },
    });
    cookies[username] = response.headers.get('set-cookie').split(';')[0];
  }
  const post = async (who, url, body) => (await api(port, url, { cookie: cookies[who], method: 'POST', body })).data;
  for (const other of ['ben', 'cat']) {
    await post('ann', `/api/friends/${other}`, { action: 'request' });
    await post(other, '/api/friends/ann', { action: 'accept' });
  }

  const first = await post('ann', '/api/messages/ben', { text: 'the secret plan' });
  const reply = await post('ben', '/api/messages/ann', { text: 'sounds good', replyTo: first.id });
  assert.equal(reply.reply.text, 'the secret plan');
  assert.equal(reply.reply.from, 'ann');

  const elsewhere = await post('cat', '/api/messages/ann', { text: 'hello', replyTo: first.id });
  assert.equal(elsewhere.reply, null);

  await api(port, `/api/message/${first.id}`, { cookie: cookies.ann, method: 'DELETE', body: {} });
  const { data } = await api(port, '/api/messages/ann', { cookie: cookies.ben });
  const quoted = data.messages.find((m) => m.id === reply.id).reply;
  assert.equal(quoted.deleted, true);
  assert.equal(quoted.text, '');
});

test('streaks, this-or-that votes and buzz work between friends only', async (t) => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'amoura-play-test-'));
  const port = await freePort();
  const server = startServer(port, dataDir, root);
  t.after(async () => {
    await stopServer(server);
    await fs.rm(dataDir, { recursive: true, force: true });
  });
  await waitForServer(port, server);

  const cookies = {};
  for (const username of ['ann', 'ben', 'cat']) {
    const { response } = await api(port, '/api/register', {
      method: 'POST',
      body: { username, password: 'password123', email: `${username}@example.com`, adult: true },
    });
    cookies[username] = response.headers.get('set-cookie').split(';')[0];
  }
  const post = (who, url, body) => api(port, url, { cookie: cookies[who], method: 'POST', body });
  await post('ann', '/api/friends/ben', { action: 'request' });
  await post('ben', '/api/friends/ann', { action: 'accept' });
  const streak = async () => (await api(port, '/api/state', { cookie: cookies.ann })).data.friends[0].streak;

  const poll = (await post('ann', '/api/messages/ben', { poll: { a: 'Tea', b: 'Coffee' } })).data;
  assert.equal(await streak(), 0);
  await post('ben', '/api/messages/ann', { buzz: true });
  assert.equal(await streak(), 1);

  assert.equal((await post('cat', `/api/message/${poll.id}/vote`, { choice: 0 })).response.status, 404);
  await post('ben', `/api/message/${poll.id}/vote`, { choice: 1 });
  const { data } = await api(port, '/api/messages/ben', { cookie: cookies.ann });
  assert.equal(data.messages.find((m) => m.id === poll.id).poll.votes.ben, 1);
});
