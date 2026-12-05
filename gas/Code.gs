// Google Apps Script Web App for Store 82732 Automatic PDF Audit Emails
// Deploy as Web App: Execute as "Me", Who has access: "Anyone"

const STORE_NUMBER = '82732';
const RECIPIENT_EMAIL = 'us1699727@starbucks.com';

function doGet() {
  return ContentService
    .createTextOutput(JSON.stringify({ status: 'ok', store: STORE_NUMBER }))
    .setMimeType(ContentService.MimeType.JSON);
}

function doPost(e) {
  try {
    const payload = JSON.parse((e && e.postData && e.postData.contents) || '{}');
    const store = String(payload.store || '').trim();

    if (store !== STORE_NUMBER) {
      return jsonResponse({ ok: false, error: 'Unauthorized store number' });
    }
    if (!payload.pdfBase64) {
      return jsonResponse({ ok: false, error: 'Missing PDF payload' });
    }

    const filename = String(payload.filename || 'Starbucks-Audit-Store-82732.pdf').replace(/[^a-zA-Z0-9._-]/g, '_');
    const subject = String(payload.subject || 'Starbucks Food Safety Audit - Store #82732');
    const body = String(payload.body || 'Completed Food Safety Self-Assessment PDF is attached.');

    const pdfBytes = Utilities.base64Decode(payload.pdfBase64);
    const pdfBlob = Utilities.newBlob(pdfBytes, 'application/pdf', filename);

    MailApp.sendEmail({
      to: RECIPIENT_EMAIL,
      subject: subject,
      body: body,
      attachments: [pdfBlob],
    });

    return jsonResponse({ ok: true, sentTo: RECIPIENT_EMAIL });
  } catch (err) {
    return jsonResponse({ ok: false, error: String(err && err.message ? err.message : err) });
  }
}

function jsonResponse(obj) {
  return ContentService
    .createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}
