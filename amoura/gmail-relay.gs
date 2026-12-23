// Lets Amoura send email from your Gmail without using the mail ports.
//
// 1. Signed in to the Gmail account that should send, open https://script.google.com
//    and create a new project.
// 2. Replace everything in Code.gs with this file.
// 3. Project Settings > Script properties: add SECRET with a long random value.
// 4. Deploy > New deployment > Web app. Execute as: Me. Who has access: Anyone.
//    Allow the permission it asks for, then copy the address ending in /exec.
// 5. In Render, set MAIL_WEBHOOK_URL (that address), MAIL_WEBHOOK_SECRET (the
//    same value as SECRET) and redeploy.
function doPost(e) {
  var reply = function (body) {
    return ContentService.createTextOutput(JSON.stringify(body)).setMimeType(ContentService.MimeType.JSON);
  };
  try {
    var data = JSON.parse(e.postData.contents);
    var secret = PropertiesService.getScriptProperties().getProperty('SECRET');
    if (!secret || data.secret !== secret) return reply({ ok: false, error: 'WRONG_SECRET' });
    MailApp.sendEmail({ to: data.to, subject: data.subject, body: data.text, name: 'Amoura' });
    return reply({ ok: true });
  } catch (error) {
    return reply({ ok: false, error: 'SCRIPT_ERROR' });
  }
}
