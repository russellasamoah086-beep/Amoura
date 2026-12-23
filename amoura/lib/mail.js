'use strict';

// Sends the password-reset emails via Resend API.
// Configure RESEND_API_KEY in Render Environment.

const { RESEND_API_KEY, EMAIL_FROM } = process.env;
const enabled = Boolean(RESEND_API_KEY);

async function send({ to, subject, text }) {
  if (!enabled) throw new Error('RESEND_API_KEY is not set');
  const res = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: {
      'Authorization': `Bearer ${RESEND_API_KEY}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      from: EMAIL_FROM || 'Amoura <onboarding@resend.dev>',
      to: [to],
      subject,
      text,
    }),
  });
  if (!res.ok) {
    const body = await res.text();
    throw new Error(`Resend failed: ${res.status} ${body}`);
  }
}

module.exports = { enabled, send };
