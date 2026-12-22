'use strict';

// Sends the password-reset emails.
//
// Configure EMAIL_USER with the sending Gmail address and EMAIL_PASS with its
// 16-character Google App Password (without spaces).

const nodemailer = require('nodemailer');

const { EMAIL_USER, EMAIL_PASS } = process.env;
const enabled = Boolean(EMAIL_USER && EMAIL_PASS);

let transport = null;

function getTransport() {
  if (transport) return transport;
  transport = nodemailer.createTransport({
    host: 'smtp.gmail.com',
    port: 587,
    secure: false,
    auth: { user: EMAIL_USER, pass: EMAIL_PASS.replace(/\s+/g, '') },
    connectionTimeout: 15000,
    greetingTimeout: 15000,
    socketTimeout: 30000,
  });
  return transport;
}

async function send({ to, subject, text }) {
  const from = `Amoura <${EMAIL_USER || 'no-reply@localhost'}>`;
  await getTransport().sendMail({ from, to, subject, text });
}

module.exports = { enabled, send };
