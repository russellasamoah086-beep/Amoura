'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');
const path = require('node:path');

const mailModules = [
  path.join(__dirname, '..', 'mail.js'),
  path.join(__dirname, '..', 'amoura', 'lib', 'mail.js'),
];

function loadWithMailStub(modulePath) {
  const transports = [];
  const originalLoad = Module._load;
  Module._load = function load(request, parent, isMain) {
    if (request === 'nodemailer') {
      return {
        createTransport(options) {
          const sent = [];
          transports.push({ options, sent });
          return { sendMail: async (message) => sent.push(message) };
        },
      };
    }
    return originalLoad.call(this, request, parent, isMain);
  };
  try {
    delete require.cache[require.resolve(modulePath)];
    return { mail: require(modulePath), transports };
  } finally {
    Module._load = originalLoad;
  }
}

for (const modulePath of mailModules) {
  test(`uses Gmail SMTP and the two EMAIL settings in ${path.basename(path.dirname(modulePath))}`, async () => {
    const oldEnv = { ...process.env };
    try {
      process.env.EMAIL_USER = 'sender@gmail.com';
      process.env.EMAIL_PASS = 'abcd efgh ijkl mnop';
      process.env.APP_URL = 'https://amoura.example';
      process.env.GMAIL_USER = 'ignored@example.com';
      process.env.GMAIL_APP_PASSWORD = 'ignored';
      process.env.SMTP_HOST = 'ignored.example.com';
      process.env.SMTP_USER = 'ignored-user';
      process.env.SMTP_PASS = 'ignored-password';
      const { mail, transports } = loadWithMailStub(modulePath);

      assert.equal(mail.enabled, true);
      await mail.send({ to: 'person@example.com', subject: 'Reset', text: 'Reset link' });
      assert.deepEqual(transports[0].options, {
        host: 'smtp.gmail.com',
        port: 587,
        secure: false,
        auth: { user: 'sender@gmail.com', pass: 'abcdefghijklmnop' },
        connectionTimeout: 15000,
        greetingTimeout: 15000,
        socketTimeout: 30000,
      });
      assert.equal(transports[0].sent[0].from, 'Amoura <sender@gmail.com>');
      assert.equal(transports[0].sent[0].to, 'person@example.com');
    } finally {
      for (const key of Object.keys(process.env)) {
        if (!Object.prototype.hasOwnProperty.call(oldEnv, key)) delete process.env[key];
      }
      Object.assign(process.env, oldEnv);
    }
  });

  test(`does not enable mail without both EMAIL settings in ${path.basename(path.dirname(modulePath))}`, () => {
    const oldEnv = { ...process.env };
    try {
      delete process.env.EMAIL_USER;
      delete process.env.EMAIL_PASS;
      process.env.GMAIL_USER = 'legacy@example.com';
      process.env.GMAIL_APP_PASSWORD = 'legacy-password';
      process.env.SMTP_HOST = 'legacy.example.com';
      const { mail } = loadWithMailStub(modulePath);
      assert.equal(mail.enabled, false);
    } finally {
      for (const key of Object.keys(process.env)) {
        if (!Object.prototype.hasOwnProperty.call(oldEnv, key)) delete process.env[key];
      }
      Object.assign(process.env, oldEnv);
    }
  });
}
