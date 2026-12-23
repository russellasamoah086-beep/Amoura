// Resend mail - no Gmail, no webhook
const RESEND_API_KEY = (process.env.RESEND_API_KEY || '').trim();

const enabled = !!RESEND_API_KEY;

async function send({ to, subject, text }) {
  if (!enabled) {
    throw Object.assign(new Error('Password reset not switched on for this site yet.'), { code: 'MAIL_DISABLED' });
  }

  const response = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: {
      'Authorization': `Bearer ${RESEND_API_KEY}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      from: 'Amoura <onboarding@resend.dev>',
      to: [to],
      subject,
      text,
    }),
    signal: AbortSignal.timeout(20000),
  });

  const result = await response.json().catch(() => ({}));
  if (!response.ok) {
    console.log('Resend failed:', result);
    throw Object.assign(new Error('Resend refused the message.'), { code: result.name || 'RESEND_ERROR' });
  }

  console.log(`Reset email sent to ${to}`);
  return result;
}

module.exports = { enabled, send };
