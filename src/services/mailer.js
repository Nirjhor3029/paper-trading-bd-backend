const config = require('../config');
const logger = require('../utils/logger');

/**
 * Sends transactional email over SMTP when SMTP_HOST is configured.
 * Without SMTP (local development) the message is logged instead, and in
 * tests it is kept in `outbox` so tests can read the OTP.
 */
const outbox = [];
let transporter = null;

const getTransporter = () => {
  if (!config.mail.host) return null;
  if (!transporter) {
    // eslint-disable-next-line global-require
    const nodemailer = require('nodemailer');
    transporter = nodemailer.createTransport({
      host: config.mail.host,
      port: config.mail.port,
      secure: config.mail.port === 465,
      auth: config.mail.user ? { user: config.mail.user, pass: config.mail.pass } : undefined,
    });
  }
  return transporter;
};

async function sendMail({ to, subject, text }) {
  if (config.isTest) {
    outbox.push({ to, subject, text, at: new Date() });
    return;
  }
  const t = getTransporter();
  if (!t) {
    if (config.env === 'production') {
      logger.error(`SMTP is not configured; could not send "${subject}" to ${to}`);
    } else {
      logger.info(`[mail:dev] to=${to} subject="${subject}"\n${text}`);
    }
    return;
  }
  await t.sendMail({ from: config.mail.from, to, subject, text });
}

module.exports = { sendMail, outbox };
