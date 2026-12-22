'use strict';

// Sends the password-reset emails.
//
// For Gmail you need two settings (see the README):
//   GMAIL_USER          the Gmail address that sends the mail
//   GMAIL_APP_PASSWORD  a 16-character "App Password" (not your normal password)
//
// Any other mail service works too: set SMTP_HOST, SMTP_PORT, SMTP_USER and
// SMTP_PASS instead.

const nodemailer = require('nodemailer');

const {
  GMAIL_USER, GMAIL_APP_PASSWORD, SMTP_HOST, SMTP_PORT, SMTP_SECURE, SMTP_USER, SMTP_PASS, MAIL_FROM,
} = process.env;

const enabled = Boolean(SMTP_HOST || (GMAIL_USER && GMAIL_APP_PASSWORD));

let transport = null;

function getTransport() {
  if (transport) return transport;
  const timeouts = { connectionTimeout: 15000, greetingTimeout: 15000, socketTimeout: 30000 };
  transport = SMTP_HOST
    ? nodemailer.createTransport({
        host: SMTP_HOST,
        port: Number(SMTP_PORT) || 587,
        secure: SMTP_SECURE === 'true',
        auth: SMTP_USER ? { user: SMTP_USER, pass: SMTP_PASS } : undefined,
        ...timeouts,
      })
    : nodemailer.createTransport({
        service: 'gmail',
        // Google shows app passwords in groups with spaces. Spaces are not part of it.
        auth: { user: GMAIL_USER, pass: GMAIL_APP_PASSWORD.replace(/\s+/g, '') },
        ...timeouts,
      });
  return transport;
}

async function send({ to, subject, text }) {
  const from = MAIL_FROM || (GMAIL_USER ? `Amoura <${GMAIL_USER}>` : 'Amoura <no-reply@localhost>');
  await getTransport().sendMail({ from, to, subject, text });
}

module.exports = { enabled, send };
