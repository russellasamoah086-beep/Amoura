'use strict';

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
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

async function exerciseReset(appRoot, t) {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'amoura-reset-test-'));
  const port = await freePort();
  const mailFile = path.join(dataDir, 'sent-mail.jsonl');
  const mailFailFile = path.join(dataDir, 'mail-fail');
  const preload = path.join(root, 'test', 'mock-nodemailer.js').replace(/\\/g, '/');
  const legacyPassword = 'legacy-password-123';
  const legacySalt = 'legacy-account-salt';
  await fs.writeFile(path.join(dataDir, 'db.json'), JSON.stringify({
    users: {
      legacyuser: {
        username: 'legacyuser', name: 'Legacy User', salt: legacySalt,
        hash: crypto.scryptSync(legacyPassword, legacySalt, 64).toString('hex'),
        email: '', bio: '', avatar: null, gallery: [], createdAt: Date.now(),
        friends: [], incoming: [], blocked: [], importantFriends: [],
        aboutVisibility: 'friends', locationSharing: 'off', location: null,
        lastSeen: Date.now(),
      },
    },
  }));
  const child = spawn(process.execPath, ['--require', preload, path.join(appRoot, 'server.js')], {
    cwd: appRoot,
    env: {
      ...process.env,
      PORT: String(port),
      DATA_DIR: dataDir,
      APP_URL: 'https://amoura.example',
      EMAIL_USER: 'sender@example.test',
      EMAIL_PASS: 'app-password',
      AMOURA_TEST_MAIL_FILE: mailFile,
      AMOURA_TEST_MAIL_FAIL_FILE: mailFailFile,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  child.stdout.on('data', (chunk) => { output += chunk; });
  child.stderr.on('data', (chunk) => { output += chunk; });
  t.after(async () => {
    if (child.exitCode === null) {
      const exited = once(child, 'exit');
      child.kill();
      await Promise.race([exited, new Promise((resolve) => setTimeout(resolve, 3000))]);
    }
    await fs.rm(dataDir, { recursive: true, force: true });
  });

  const deadline = Date.now() + 10000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error(`Amoura exited before starting:\n${output}`);
    try {
      const response = await fetch(`http://127.0.0.1:${port}/`);
      if (response.ok) break;
    } catch (error) {
      if (!['ECONNREFUSED', 'ECONNRESET'].includes(error.cause?.code)) throw error;
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }

  const registered = await api(port, '/api/register', {
    method: 'POST',
    body: {
      username: 'resetuser', name: 'Reset User', email: 'recovery@example.test',
      password: 'old-password-123', adult: true,
    },
  });
  assert.equal(registered.response.status, 200, JSON.stringify(registered.data));
  const loginWithDifferentEmail = await api(port, '/api/login', {
    method: 'POST',
    body: { username: 'resetuser', password: 'old-password-123', email: 'different@example.test' },
  });
  assert.equal(loginWithDifferentEmail.response.status, 200);
  const registeredState = await api(port, '/api/state', {
    cookie: loginWithDifferentEmail.response.headers.get('set-cookie').split(';')[0],
  });
  assert.equal(registeredState.data.me.email, 'recovery@example.test');

  const forgotPath = '/api/forgot-password';
  const resetPage = await fetch(`http://127.0.0.1:${port}/reset-password?username=resetuser`);
  assert.equal(resetPage.status, 200);
  assert.match(await resetPage.text(), /<html/i);
  const wrongRecipient = await api(port, forgotPath, {
    method: 'POST', body: { username: 'resetuser', email: 'wrong@example.test' },
  });
  assert.equal(wrongRecipient.response.status, 200);
  assert.match(wrongRecipient.data.message, /username and recovery email match/i);
  await assert.rejects(fs.access(mailFile), { code: 'ENOENT' });
  const forgot = await api(port, forgotPath, {
    method: 'POST', body: { username: 'resetuser', email: 'RECOVERY@example.test' },
  });
  assert.equal(forgot.response.status, 200, `${JSON.stringify(forgot.data)}\n${output}`);
  assert.match(forgot.data.message, /six-digit reset code/);
  const sent = JSON.parse((await fs.readFile(mailFile, 'utf8')).trim().split('\n')[0]);
  assert.equal(sent.to, 'recovery@example.test');
  assert.match(sent.text, /Reset page: https:\/\/amoura\.example\/reset-password\?username=resetuser/);
  const code = sent.text.match(/six-digit code[^]*?\n\n(\d{6})\n\n/);
  assert.ok(code, 'email includes a six-digit reset code');
  assert.match(output, /Reset email sent to recovery@example\.test/);

  const legacyLogin = await api(port, '/api/login', {
    method: 'POST',
    body: { username: 'legacyuser', password: legacyPassword, email: 'legacy-recovery@example.test' },
  });
  assert.equal(legacyLogin.response.status, 200, JSON.stringify(legacyLogin.data));
  const legacyCookie = legacyLogin.response.headers.get('set-cookie').split(';')[0];
  const legacyState = await api(port, '/api/state', { cookie: legacyCookie });
  assert.equal(legacyState.data.me.email, 'legacy-recovery@example.test');
  const legacyForgot = await api(port, forgotPath, {
    method: 'POST', body: { username: 'legacyuser', email: 'LEGACY-RECOVERY@example.test' },
  });
  assert.equal(legacyForgot.response.status, 200, JSON.stringify(legacyForgot.data));
  const sentMessages = (await fs.readFile(mailFile, 'utf8')).trim().split('\n').map((line) => JSON.parse(line));
  assert.equal(sentMessages.find((message) => message.to === 'legacy-recovery@example.test')?.to, 'legacy-recovery@example.test');
  assert.match(output, /Reset email sent to legacy-recovery@example\.test/);

  const wrongCode = code[1] === '000000' ? '000001' : '000000';
  const rejected = await api(port, '/api/reset-code', {
    method: 'POST', body: { username: 'resetuser', code: wrongCode, password: 'new-password-456' },
  });
  assert.equal(rejected.response.status, 400);

  const reset = await api(port, '/api/reset-code', {
    method: 'POST', body: { username: 'resetuser', code: code[1], password: 'new-password-456' },
  });
  assert.equal(reset.response.status, 200, JSON.stringify(reset.data));

  const reuse = await api(port, '/api/reset-code', {
    method: 'POST', body: { username: 'resetuser', code: code[1], password: 'another-password-789' },
  });
  assert.equal(reuse.response.status, 400);

  const oldLogin = await api(port, '/api/login', {
    method: 'POST', body: { username: 'resetuser', password: 'old-password-123' },
  });
  assert.equal(oldLogin.response.status, 401);
  const newLogin = await api(port, '/api/login', {
    method: 'POST', body: { username: 'resetuser', password: 'new-password-456' },
  });
  assert.equal(newLogin.response.status, 200);

  await fs.writeFile(mailFailFile, 'fail');
  const failedDelivery = await api(port, forgotPath, { method: 'POST', body: { username: 'resetuser' } });
  assert.equal(failedDelivery.response.status, 502);
  assert.match(failedDelivery.data.error, /could not send a reset code/i);
  await new Promise((resolve) => setTimeout(resolve, 250));
  const db = JSON.parse(await fs.readFile(path.join(dataDir, 'db.json'), 'utf8'));
  assert.equal(Object.values(db.resets).some((entry) => entry.username === 'resetuser'), false, JSON.stringify(db.resets));
}

test('password recovery sends and verifies a one-time six-digit code in both app copies', { timeout: 60000 }, async (t) => {
  await t.test('root app', { timeout: 30000 }, (nested) => exerciseReset(root, nested));
  await t.test('nested app', { timeout: 30000 }, (nested) => exerciseReset(path.join(root, 'amoura'), nested));
});
