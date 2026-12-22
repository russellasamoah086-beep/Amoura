'use strict';

const fs = require('node:fs');
const Module = require('node:module');

const nodemailerStub = {
  createTransport() {
    return {
      async sendMail(message) {
        if (process.env.AMOURA_TEST_MAIL_FAIL_FILE
          && fs.existsSync(process.env.AMOURA_TEST_MAIL_FAIL_FILE)) {
          const error = new Error('Simulated SMTP failure');
          error.code = 'ETEST';
          throw error;
        }
        fs.appendFileSync(process.env.AMOURA_TEST_MAIL_FILE, `${JSON.stringify(message)}\n`);
        return { accepted: [message.to] };
      },
    };
  },
};

const originalLoad = Module._load;
Module._load = function load(request, parent, isMain) {
  if (request === 'nodemailer') return nodemailerStub;
  if (request === 'web-push') {
    return {
      setVapidDetails() {},
      async sendNotification(subscription, payload) {
        fs.appendFileSync(process.env.AMOURA_TEST_PUSH_FILE,
          `${JSON.stringify({ subscription, payload: JSON.parse(payload) })}\n`);
      },
    };
  }
  return originalLoad.call(this, request, parent, isMain);
};
