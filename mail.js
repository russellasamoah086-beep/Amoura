'use strict';

// Sends the password-reset emails.
//
// Two ways to send, both from your own Gmail:
//   1. MAIL_WEBHOOK_URL + MAIL_WEBHOOK_SECRET: a small Google Apps Script
//      (gmail-relay.gs) reached over HTTPS. Needed on hosts that block mail
//      ports, such as Render's free plan.
//   2. EMAIL_USER + EMAIL_PASS (a 16-character Google App Password): plain SMTP.

const nodemailer = require('nodemailer');

const { EMAIL_USER, EMAIL_PASS, MAIL_WEBHOOK_URL, MAIL_WEBHOOK_SECRET } = process.env;
const viaWebhook = Boolean(MAIL_WEBHOOK_URL && MAIL_WEBHOOK_SECRET);
const enabled = viaWebhook || Boolean(EMAIL_USER && EMAIL_PASS);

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

async function sendByWebhook(message) {
  const response = await fetch(MAIL_WEBHOOK_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ secret: MAIL_WEBHOOK_SECRET, ...message }),
    signal: AbortSignal.timeout(20000),
  });
  const result = await response.json().catch(() => ({}));
  if (!response.ok || !result.ok) {
    throw Object.assign(new Error('The mail relay refused the message.'), { code: result.error || `RELAY_${response.status}` });
  }
}

async function send({ to, subject, text }) {
  if (viaWebhook) return sendByWebhook({ to, subject, text });
  const from = `Amoura <${EMAIL_USER || 'no-reply@localhost'}>`;
  await getTransport().sendMail({ from, to, subject, text });
}

module.exports = { enabled, send };
