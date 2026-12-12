/**
 * Transactional email for lead auto-replies.
 * Configure SMTP in .env (see LEAD_AUTO_REPLY.md). If not configured, sends are skipped.
 */
const nodemailer = require('nodemailer');

let transporter = null;

function getTransporter() {
  if (transporter) return transporter;
  const host = process.env.SMTP_HOST;
  const user = process.env.SMTP_USER;
  const pass = process.env.SMTP_PASS;
  if (!host || !user || !pass) {
    return null;
  }
  transporter = nodemailer.createTransport({
    host,
    port: Number(process.env.SMTP_PORT) || 587,
    secure: process.env.SMTP_SECURE === 'true',
    auth: { user, pass },
  });
  return transporter;
}

/**
 * @param {Object} opts
 * @param {string} opts.to
 * @param {string} [opts.name]
 * @param {string} [opts.landingPageName]
 */
async function sendLeadAutoReply({ to, name, landingPageName }) {
  const tx = getTransporter();
  if (!tx || !to) {
    return;
  }

  const displayName = name || 'there';
  const pageText = landingPageName ? ` about ${landingPageName}` : '';

  const html = `
    <div style="font-family: Arial, sans-serif; font-size: 14px; color: #111827; line-height: 1.5;">
      <p>Hi ${displayName},</p>
      <p>Thank you for submitting your details${pageText}. We have received your request and our team will get back to you shortly.</p>
      <p>If you did not submit this form, you can ignore this message.</p>
      <p style="margin-top: 24px;">Best regards,<br/>The Team</p>
    </div>
  `;

  const from = process.env.SMTP_FROM || process.env.SMTP_USER;

  await tx.sendMail({
    from: `"${process.env.SMTP_FROM_NAME || 'Our Team'}" <${from}>`,
    to,
    subject: process.env.LEAD_AUTO_REPLY_EMAIL_SUBJECT || 'Thanks for contacting us',
    html,
  });
}

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function getFromAddress() {
  const from = process.env.SMTP_FROM || process.env.SMTP_USER;
  const fromName = process.env.SMTP_FROM_NAME || 'LeadOrbit Team';
  return `"${fromName}" <${from}>`;
}

/**
 * Sends a one-time password reset link email.
 */
async function sendPasswordResetEmail({ to, name, resetUrl, expiresInMinutes = 15 }) {
  const tx = getTransporter();
  if (!tx || !to) {
    throw new Error('Email transport is not configured');
  }

  const displayName = escapeHtml(name || 'there');
  const safeUrl = escapeHtml(resetUrl);

  const html = `
    <div style="font-family: Arial, sans-serif; font-size: 14px; color: #111827; line-height: 1.6; max-width: 560px; margin: 0 auto;">
      <h2 style="color: #0f172a; margin-bottom: 12px;">Reset Your Password</h2>
      <p>Hi ${displayName},</p>
      <p>We received a request to reset the password for your LeadOrbit account. Click the button below to choose a new password:</p>
      <p style="margin: 24px 0;">
        <a href="${safeUrl}" style="display: inline-block; background-color: #2563eb; color: #ffffff; text-decoration: none; font-weight: 600; padding: 12px 24px; border-radius: 8px;">
          Reset Password
        </a>
      </p>
      <p style="color: #475569; font-size: 13px;">
        This link will expire in <strong>${expiresInMinutes} minutes</strong> and can only be used once.
      </p>
      <p style="color: #475569; font-size: 13px; word-break: break-all;">
        If the button does not work, copy and paste this link into your browser:<br />
        <a href="${safeUrl}" style="color: #2563eb;">${safeUrl}</a>
      </p>
      <hr style="border: none; border-top: 1px solid #e2e8f0; margin: 24px 0;" />
      <p style="color: #64748b; font-size: 12px;">
        If you did not request a password reset, you can safely ignore this email—your password will remain unchanged.
      </p>
    </div>
  `;

  const text = [
    `Hi ${name || 'there'},`,
    '',
    'We received a request to reset the password for your LeadOrbit account.',
    `Reset your password using this link (valid for ${expiresInMinutes} minutes, single-use):`,
    resetUrl,
    '',
    'If you did not request this, you can safely ignore this email.',
  ].join('\n');

  await tx.sendMail({
    from: getFromAddress(),
    to,
    subject: 'Password Reset Request — LeadOrbit',
    html,
    text,
  });
}

/**
 * Sends a confirmation notice after a successful password reset.
 */
async function sendPasswordChangedEmail({ to, name }) {
  const tx = getTransporter();
  if (!tx || !to) {
    return;
  }

  const displayName = escapeHtml(name || 'there');

  const html = `
    <div style="font-family: Arial, sans-serif; font-size: 14px; color: #111827; line-height: 1.6; max-width: 560px; margin: 0 auto;">
      <h2 style="color: #0f172a; margin-bottom: 12px;">Password Changed</h2>
      <p>Hi ${displayName},</p>
      <p>Your LeadOrbit account password was recently changed. All previously signed-in sessions have been signed out for your security.</p>
      <p style="color: #64748b; font-size: 12px; margin-top: 24px;">
        If you did not make this change, please contact your system administrator immediately.
      </p>
    </div>
  `;

  const text = [
    `Hi ${name || 'there'},`,
    '',
    'Your LeadOrbit account password was recently changed. All previous sessions have been signed out.',
    'If you did not make this change, contact your system administrator immediately.',
  ].join('\n');

  await tx.sendMail({
    from: getFromAddress(),
    to,
    subject: 'Security Alert: Your LeadOrbit Password Was Changed',
    html,
    text,
  });
}

module.exports = {
  sendLeadAutoReply,
  sendPasswordResetEmail,
  sendPasswordChangedEmail,
  getTransporter,
};
