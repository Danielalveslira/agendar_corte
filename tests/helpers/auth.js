'use strict';
// Shared mailbox for test worlds: pass `mailApp` as the MailApp global, then use registerVerified to run the real
// Auth.register + Auth.verifyEmail flow reading the code from the captured message.
const mailbox = [];
const mailApp = { sendEmail(message) { mailbox.push(message); } };
function lastCode() {
  const mail = mailbox[mailbox.length - 1];
  const match = mail && /(\d{6})/.exec(mail.body);
  if (!match) throw new Error('verification mail not sent');
  return match[1];
}
function registerVerified(world, payload) {
  const before = mailbox.length;
  const response = world.Auth.register(payload);
  if (!response || response.verification_required !== true) throw new Error('register must require verification');
  if (mailbox.length === before) throw new Error('verification mail not sent');
  return world.Auth.verifyEmail({ email: payload.email, code: lastCode() });
}
module.exports = { mailbox, mailApp, lastCode, registerVerified };
