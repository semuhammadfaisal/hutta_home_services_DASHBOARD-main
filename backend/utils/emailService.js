const { buildPublicUrl, getPublicAppUrl } = require('./publicAppUrl');

const nodemailer = require('nodemailer');
const Resend = require('resend').Resend;
const REQUIRED_SENDER_ADDRESS = 'sales@smplfix.com';
const DISPLAY_SUPPORT_ADDRESS = 'sales@smplfix.com';
const EMAIL_USER = String(process.env.EMAIL_USER || '').trim();
const EMAIL_PASSWORD = String(process.env.EMAIL_PASSWORD || '').trim();
const EMAIL_FROM = String(process.env.EMAIL_FROM || `smplfix <${REQUIRED_SENDER_ADDRESS}>`).trim();
const EMAIL_REPLY_TO = String(process.env.EMAIL_REPLY_TO || REQUIRED_SENDER_ADDRESS).trim();
const GMAIL_FROM = `smplfix <${EMAIL_USER}>`;

function extractEmailAddress(value) {
  const match = String(value || '').match(/<([^>]+)>/);
  return String(match ? match[1] : value || '').trim().toLowerCase();
}

function getEmailDeliveryStatus() {
  const resendConfigured = Boolean(String(process.env.RESEND_API_KEY || '').trim());
  const senderConfigured = extractEmailAddress(process.env.EMAIL_FROM) === REQUIRED_SENDER_ADDRESS;
  const replyToConfigured = extractEmailAddress(process.env.EMAIL_REPLY_TO) === REQUIRED_SENDER_ADDRESS;
  const userConfigured = Boolean(String(process.env.EMAIL_USER || '').trim());
  const passwordConfigured = Boolean(String(process.env.EMAIL_PASSWORD || '').trim());
  const provider = resendConfigured && senderConfigured && replyToConfigured
    ? 'resend'
    : (userConfigured && passwordConfigured ? 'gmail' : 'unconfigured');
  const warning = provider === 'unconfigured'
    ? 'Email delivery requires the configured Resend sender or EMAIL_USER and EMAIL_PASSWORD for Gmail fallback.'
    : null;
  return {
    provider,
    warning,
    publicAppUrl: getPublicAppUrl(),
    sender: provider === 'resend' ? REQUIRED_SENDER_ADDRESS : String(process.env.EMAIL_USER || '').trim(),
    replyTo: provider === 'resend' ? REQUIRED_SENDER_ADDRESS : String(process.env.EMAIL_USER || '').trim(),
    resendConfigured,
    senderConfigured,
    replyToConfigured,
    userConfigured,
    passwordConfigured
  };
}

const emailStatus = getEmailDeliveryStatus();
if (process.env.NODE_ENV === 'production' && emailStatus.provider === 'unconfigured') {
  throw new Error(emailStatus.warning);
}
const resend = emailStatus.provider === 'resend' ? new Resend(process.env.RESEND_API_KEY) : null;
const transporter = emailStatus.provider === 'gmail' ? nodemailer.createTransport({
  host: 'smtp.gmail.com',
  port: 465,
  secure: true,
  auth: { user: EMAIL_USER, pass: EMAIL_PASSWORD },
  connectionTimeout: 10000,
  greetingTimeout: 10000,
  socketTimeout: 10000
}) : null;
console.log(`Using ${emailStatus.provider} for email delivery from ${emailStatus.sender || 'unconfigured'}`);
if (emailStatus.warning) console.warn(`Email delivery warning: ${emailStatus.warning}`);

const htmlToText = (html) => String(html || '')
  .replace(/<style[\s\S]*?<\/style>/gi, ' ')
  .replace(/<br\s*\/?>/gi, '\n')
  .replace(/<\/p>|<\/div>|<\/h\d>/gi, '\n')
  .replace(/<[^>]+>/g, ' ')
  .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
  .replace(/&#039;/g, "'").replace(/&quot;/g, '"')
  .replace(/[ \t]+/g, ' ').replace(/\n\s+/g, '\n').trim();

const deliverEmail = async ({ to, subject, html, text, attachments }) => {
  const plainText = text || htmlToText(html);
  if (resend) {
    const payload = { from: EMAIL_FROM, to, subject, html, text: plainText, replyTo: EMAIL_REPLY_TO };
    if (attachments?.length) payload.attachments = attachments;
    const result = await resend.emails.send(payload);
    if (result?.error) throw new Error(result.error.message || 'Email delivery failed');
    return { provider: 'resend', messageId: result?.data?.id || result?.id || null };
  }
  if (transporter) {
    const payload = { from: GMAIL_FROM, to, subject, html, text: plainText, replyTo: EMAIL_USER };
    if (attachments?.length) payload.attachments = attachments;
    const result = await transporter.sendMail(payload);
    return { provider: 'gmail', messageId: result?.messageId || null };
  }
  throw new Error('Email delivery is not configured');
};

const escapeHtml = (value) => String(value || '')
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;').replace(/'/g, '&#039;');

const emailShell = (title, content, options = {}) => {
  const preheader = escapeHtml(options.preheader || title);
  const subtitle = escapeHtml(options.subtitle || 'Professional Home Services Management Platform');
  const supportAddress = escapeHtml(DISPLAY_SUPPORT_ADDRESS);
  const reversedLogoUrl = escapeHtml(buildPublicUrl('/assets/images/smplfix-logo-reversed.png'));
  const inkLogoUrl = escapeHtml(buildPublicUrl('/assets/images/smplfix-logo-ink.png'));
  return `
  <!doctype html><html lang="en">
  <head>
    <meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
    <meta name="color-scheme" content="light"><meta name="supported-color-schemes" content="light">
    <style>
      @import url('https://fonts.googleapis.com/css2?family=Space+Grotesk:wght@500;600;700&family=Space+Mono:wght@700&display=swap');
      body{margin:0!important;padding:0!important;background:#f3f2ee;color:#0b0b0c;font-family:"Space Grotesk","Avenir Next",Avenir,"Segoe UI",Arial,sans-serif;-webkit-font-smoothing:antialiased}
      table{border-collapse:collapse;border-spacing:0}img{border:0;display:block;outline:none;text-decoration:none}a{color:#0b0b0c}
      .preheader{display:none!important;visibility:hidden;opacity:0;color:transparent;height:0;width:0;overflow:hidden;mso-hide:all}
      .page{width:100%;background:#f3f2ee}.page-pad{padding:36px 16px}
      .wrap{width:100%;max-width:720px;background:#fff;border:1px solid #dfddd6;border-radius:14px;overflow:hidden;box-shadow:0 12px 38px rgba(11,11,12,.10)}
      .brand{padding:24px 34px;background:#0b0b0c}
      .head{padding:38px 48px 28px;background:#fff;border-bottom:1px solid #e3e1db;text-align:left}
      h1{margin:0;color:#0b0b0c;font-size:36px;line-height:1.1;font-weight:700;letter-spacing:-.035em}
      .subtitle{margin:10px 0 0;color:#5d615b;font-family:"Space Mono","SFMono-Regular",Consolas,monospace;font-size:10px;line-height:1.5;font-weight:700;letter-spacing:.10em;text-transform:uppercase}
      .body{padding:30px 48px 34px;background:#fff;color:#3f3f42;font-size:15px;line-height:1.65}
      .body p{margin:0 0 15px}.body strong{color:#0b0b0c}
      .btn{display:inline-block;margin:12px 0 20px;padding:13px 20px;border:1px solid #0b0b0c;border-radius:8px;background:#0b0b0c;color:#fff!important;text-decoration:none;font-weight:800;font-size:14px}
      .panel,.notice,.warning{margin:18px 0;padding:15px 17px;border-radius:8px}
      .panel{border:1px solid #dfddd6;background:#faf9f6}
      .notice{border:1px solid #d9dcd4;border-left:4px solid #667864;background:#fafaf7;color:#3f3f42}
      .warning{border-left:3px solid #bd6b17;background:#fff7ed;color:#7a4217}
      .panel p:last-child,.notice p:last-child,.warning p:last-child{margin-bottom:0}
      .muted{color:#707074;font-size:12px;line-height:1.55}
      .link-box{margin:10px 0;padding:11px 12px;border:1px solid #dfddd6;border-radius:6px;background:#fff;color:#0b0b0c;font-size:12px;line-height:1.45;word-break:break-all}
      .credential-grid{margin:18px 0;border:1px solid #dfddd6;border-radius:8px;overflow:hidden;background:#fff}
      .credential-row{padding:14px 16px;border-bottom:1px solid #e3e1db}.credential-row:last-child{border-bottom:0}
      .credential-label{margin:0 0 5px;color:#5d615b;font-family:"Space Mono","SFMono-Regular",Consolas,monospace;font-size:10px;font-weight:800;letter-spacing:.08em;text-transform:uppercase}
      .credential-value{margin:0;color:#0b0b0c!important;font-family:"Space Mono","SFMono-Regular",Consolas,monospace;font-size:13px;font-weight:700;word-break:break-all;text-decoration:none!important}
      .foot{padding:24px 48px 14px;background:#fff;border-top:1px solid #e3e1db;color:#3f3f42;font-size:11px;line-height:1.7;text-align:left}
      .foot a{color:#4d614c;text-decoration:none;font-weight:700}.legal{padding:8px 48px 28px;background:#fff;color:#858589;font-size:10px;line-height:1.55}
      @media only screen and (max-width:760px){.page-pad{padding:18px 10px}.wrap{max-width:100%}}
      @media only screen and (max-width:620px){.page-pad{padding:8px 4px}.brand{padding:20px 22px}.brand-tagline{display:none!important}.head{padding:30px 24px 24px}.body{padding:26px 24px}.foot{padding:22px 24px 12px}.legal{padding:8px 24px 24px}h1{font-size:29px}.btn{display:block;text-align:center}.wrap{border-radius:10px}.footer-brand,.footer-copy{display:block!important;width:100%!important;padding:0!important}.footer-copy{padding-top:18px!important;border-left:0!important}}
      @media only screen and (max-width:420px){.brand{padding:18px}.brand-logo{width:124px!important}.head{padding:27px 18px 21px}.body{padding:24px 18px}.foot{padding-left:18px;padding-right:18px}.legal{padding-left:18px;padding-right:18px}h1{font-size:26px}}
    </style>
  </head>
  <body>
    <div class="preheader">${preheader}</div>
    <table role="presentation" class="page" width="100%" cellpadding="0" cellspacing="0" border="0">
      <tr>
        <td class="page-pad" align="center">
          <table role="presentation" class="wrap" width="720" cellpadding="0" cellspacing="0" border="0">
            <tr><td class="brand">
              <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr>
                <td valign="middle"><img class="brand-logo" src="${reversedLogoUrl}" width="142" alt="smplfix" style="width:142px;max-width:100%;height:auto"></td>
                <td class="brand-tagline" valign="middle" align="right" style="color:#f4f4f2;font-family:'Space Mono','SFMono-Regular',Consolas,monospace;font-size:10px;line-height:1.4;letter-spacing:.20em;text-transform:uppercase">YOUR PROPERTY, HANDLED.</td>
              </tr></table>
            </td></tr>
            <tr>
              <td class="head">
                <h1>${escapeHtml(title)}</h1>
                <p class="subtitle">${subtitle}</p>
              </td>
            </tr>
            <tr><td class="body">${content}</td></tr>
            <tr>
              <td class="foot">
                <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr>
                  <td class="footer-brand" width="150" valign="middle"><img src="${inkLogoUrl}" width="112" alt="smplfix" style="width:112px;max-width:100%;height:auto"></td>
                  <td class="footer-copy" valign="middle" style="padding-left:22px;border-left:1px solid #dfddd6">Professional Home Services Management Platform<br>Questions? Reply to this email or contact <a href="mailto:${supportAddress}">${supportAddress}</a>.</td>
                </tr></table>
              </td>
            </tr>
            <tr><td class="legal">This message was sent by smplfix. Do not forward private links or account credentials.</td></tr>
          </table>
        </td>
      </tr>
    </table>
  </body>
  </html>`;
};

const vendorInvitationEmailShell = ({ companyName, categoryLabel, formUrl, expiresAt, personalMessage, purpose = 'initial' }) => {
  const changesRequested = purpose === 'changes_requested';
  const recipientName = escapeHtml(companyName || 'Vendor');
  const category = escapeHtml(categoryLabel || 'General Services');
  const secureUrl = escapeHtml(formUrl);
  const expiry = escapeHtml(new Date(expiresAt).toLocaleString('en-US', { timeZone: 'America/Phoenix' }));
  const replyAddress = escapeHtml(DISPLAY_SUPPORT_ADDRESS);
  const reversedLogoUrl = escapeHtml(buildPublicUrl('/assets/images/smplfix-logo-reversed.png'));
  const inkLogoUrl = escapeHtml(buildPublicUrl('/assets/images/smplfix-logo-ink.png'));
  const eyebrow = changesRequested ? 'APPLICATION UPDATE' : 'INVITATION';
  const heading = changesRequested ? 'Vendor Application' : 'Vendor Onboarding';
  const headingAccent = changesRequested ? 'Updates' : 'Invitation';
  const intro = changesRequested
    ? 'We reviewed your submission and need a few updates. Use the private link below to revise your vendor information.'
    : 'We\'ve invited you to complete our secure vendor onboarding form and join the smplfix network.';
  const cta = changesRequested ? 'Update Vendor Application' : 'Open Secure Vendor Form';
  const preheader = changesRequested
    ? 'Updates are requested for your secure smplfix vendor application.'
    : 'Complete your secure smplfix vendor onboarding invitation.';
  const message = personalMessage
    ? `<tr><td style="padding:0 48px 26px"><p style="margin:0 0 8px;color:#0b0b0c;font-size:15px;line-height:1.45;font-weight:800">Message from our team:</p><p style="margin:0;color:#3f3f42;font-size:15px;line-height:1.65">${escapeHtml(personalMessage).replace(/\r?\n/g, '<br>')}</p></td></tr>`
    : '';

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width,initial-scale=1">
  <meta name="color-scheme" content="light">
  <meta name="supported-color-schemes" content="light">
  <title>${heading} ${headingAccent}</title>
  <style>
    @import url('https://fonts.googleapis.com/css2?family=Space+Grotesk:wght@500;600;700&family=Space+Mono:wght@700&display=swap');
    body{margin:0!important;padding:0!important;background:#f3f2ee;color:#0b0b0c;font-family:"Space Grotesk","Avenir Next",Avenir,"Segoe UI",Arial,sans-serif;-webkit-font-smoothing:antialiased}
    table{border-collapse:collapse;border-spacing:0}img{border:0;display:block;outline:none;text-decoration:none}a{text-decoration:none}
    .vendor-preheader{display:none!important;visibility:hidden;opacity:0;color:transparent;height:0;width:0;overflow:hidden;mso-hide:all}
    .vendor-page{width:100%;background:#f3f2ee}.vendor-page-pad{padding:36px 16px}.vendor-wrap{width:100%;max-width:720px;overflow:hidden;border:1px solid #dfddd6;border-radius:14px;background:#fff;box-shadow:0 12px 38px rgba(11,11,12,.10)}
    .vendor-mono{font-family:"Space Mono","SFMono-Regular",Consolas,"Liberation Mono",monospace!important}.vendor-cta{display:inline-block;padding:14px 21px;border:1px solid #0b0b0c;border-radius:8px;background:#0b0b0c;color:#fff!important;font-size:14px;line-height:1.2;font-weight:800}
    @media only screen and (max-width:760px){.vendor-page-pad{padding:18px 10px}.vendor-wrap{max-width:100%}}
    @media only screen and (max-width:620px){.vendor-page-pad{padding:8px 4px}.vendor-wrap{border-radius:10px}.vendor-header{padding:20px 22px!important}.vendor-header-tagline{display:none!important}.vendor-hero{padding:32px 24px 24px!important}.vendor-title{font-size:32px!important}.vendor-content{padding-left:24px!important;padding-right:24px!important}.vendor-cta{display:block!important;text-align:center!important}.vendor-footer-brand,.vendor-footer-copy{display:block!important;width:100%!important;padding:0!important}.vendor-footer-copy{padding-top:18px!important;border-left:0!important}.vendor-footer-logo{margin:0!important}}
    @media only screen and (max-width:420px){.vendor-header{padding:18px!important}.vendor-header-logo{width:124px!important}.vendor-hero{padding:28px 18px 22px!important}.vendor-title{font-size:27px!important;line-height:1.08!important}.vendor-content{padding-left:18px!important;padding-right:18px!important}.vendor-category{padding:17px!important}.vendor-cta{padding:14px 16px!important}.vendor-footer{padding-left:18px!important;padding-right:18px!important}}
  </style>
</head>
<body>
  <div class="vendor-preheader">${escapeHtml(preheader)}</div>
  <table role="presentation" class="vendor-page" width="100%" cellpadding="0" cellspacing="0" border="0">
    <tr><td class="vendor-page-pad" align="center">
      <table role="presentation" class="vendor-wrap" width="720" cellpadding="0" cellspacing="0" border="0">
        <tr><td class="vendor-header" style="padding:24px 34px;background:#0b0b0c">
          <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr>
            <td valign="middle"><img class="vendor-header-logo" src="${reversedLogoUrl}" width="142" alt="smplfix" style="width:142px;max-width:100%;height:auto"></td>
            <td class="vendor-header-tagline vendor-mono" valign="middle" align="right" style="color:#f4f4f2;font-family:'Space Mono','SFMono-Regular',Consolas,'Liberation Mono',monospace;font-size:10px;line-height:1.4;letter-spacing:.20em;text-transform:uppercase">YOUR PROPERTY, HANDLED.</td>
          </tr></table>
        </td></tr>
        <tr><td class="vendor-hero" style="padding:42px 48px 30px;background:#fff">
          <p class="vendor-mono" style="margin:0 0 14px;color:#63715f;font-family:'Space Mono','SFMono-Regular',Consolas,'Liberation Mono',monospace;font-size:11px;line-height:1.3;font-weight:800;letter-spacing:.18em">${eyebrow}</p>
          <h1 class="vendor-title" style="margin:0;color:#0b0b0c;font-family:'Space Grotesk','Avenir Next',Avenir,'Segoe UI',Arial,sans-serif;font-size:40px;line-height:1.05;font-weight:700;letter-spacing:-.035em">${heading}<br><span style="color:#667864">${headingAccent}</span></h1>
        </td></tr>
        <tr><td style="padding:0 48px"><div style="height:1px;background:#e3e1db;font-size:0;line-height:0">&nbsp;</div></td></tr>
        <tr><td class="vendor-content" style="padding:34px 48px 24px;background:#fff">
          <p style="margin:0 0 20px;color:#0b0b0c;font-size:18px;line-height:1.35;font-weight:800">Hello ${recipientName},</p>
          <p style="margin:0;color:#28282b;font-size:16px;line-height:1.65">${intro}</p>
        </td></tr>
        <tr><td class="vendor-content" style="padding:0 48px 28px;background:#fff">
          <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="border:1px solid #dfddd6;border-radius:10px;background:#faf9f6"><tr>
            <td class="vendor-category" style="padding:21px 24px" valign="middle"><p class="vendor-mono" style="margin:0 0 7px;color:#5d615b;font-family:'Space Mono','SFMono-Regular',Consolas,'Liberation Mono',monospace;font-size:10px;line-height:1.3;font-weight:800;letter-spacing:.15em">ASSIGNED SERVICE CATEGORY</p><p style="margin:0;color:#0b0b0c;font-family:'Space Grotesk','Avenir Next',Avenir,'Segoe UI',Arial,sans-serif;font-size:20px;line-height:1.25;font-weight:700">${category}</p></td>
          </tr></table>
        </td></tr>
        ${message}
        <tr><td class="vendor-content" style="padding:0 48px 26px;background:#fff"><a class="vendor-cta" href="${secureUrl}" target="_blank">${cta}&nbsp;&nbsp;&rsaquo;</a></td></tr>
        <tr><td class="vendor-content" style="padding:0 48px 34px;background:#fff">
          <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="border:1px solid #d9dcd4;border-left:4px solid #667864;border-radius:9px;background:#fafaf7"><tr>
            <td width="58" valign="top" style="padding:18px 0 18px 18px"><div style="width:38px;height:38px;border-radius:50%;background:#e9eee5;color:#4d614c;font-family:'Courier New',monospace;font-size:15px;line-height:38px;font-weight:800;text-align:center">1x</div></td>
            <td style="padding:18px 20px 18px 8px"><p style="margin:0 0 4px;color:#0b0b0c;font-size:14px;line-height:1.35;font-weight:800">Private one-time link</p><p style="margin:0;color:#3f3f42;font-size:13px;line-height:1.6">This link expires ${expiry} Arizona time.<br>Please do not forward it.</p></td>
          </tr></table>
        </td></tr>
        <tr><td style="padding:0 40px;background:#fff"><div style="height:1px;background:#e3e1db;font-size:0;line-height:0">&nbsp;</div></td></tr>
        <tr><td class="vendor-footer" style="padding:24px 48px 14px;background:#fff">
          <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr>
            <td class="vendor-footer-brand" width="150" valign="middle"><img class="vendor-footer-logo" src="${inkLogoUrl}" width="112" alt="smplfix" style="width:112px;max-width:100%;height:auto"></td>
            <td class="vendor-footer-copy" valign="middle" style="padding-left:22px;border-left:1px solid #dfddd6;color:#3f3f42;font-size:11px;line-height:1.7">Professional Home Services Management Platform<br>Questions? Reply to this email or contact <a href="mailto:${replyAddress}" style="color:#4d614c;font-weight:700">${replyAddress}</a>.</td>
          </tr></table>
        </td></tr>
        <tr><td class="vendor-content" style="padding:8px 48px 28px;background:#fff;color:#858589;font-size:10px;line-height:1.55">This message was sent by smplfix. Do not forward private links or sensitive information.</td></tr>
      </table>
    </td></tr>
  </table>
</body>
</html>`;
};

const vendorLifecycleEmailShell = ({
  eyebrow = 'VENDOR ONBOARDING',
  title,
  titleAccent,
  recipientName,
  intro,
  content = '',
  ctaUrl,
  ctaLabel,
  preheader,
  tone = 'neutral'
}) => {
  const replyAddress = escapeHtml(DISPLAY_SUPPORT_ADDRESS);
  const reversedLogoUrl = escapeHtml(buildPublicUrl('/assets/images/smplfix-logo-reversed.png'));
  const inkLogoUrl = escapeHtml(buildPublicUrl('/assets/images/smplfix-logo-ink.png'));
  const accentColors = {
    success: { ink: '#4d614c', soft: '#eef2eb', border: '#cfd8ca' },
    warning: { ink: '#765817', soft: '#fbf6e8', border: '#e8d8ae' },
    danger: { ink: '#9b2c2c', soft: '#fff1f0', border: '#efc8c4' },
    neutral: { ink: '#667864', soft: '#f3f4f0', border: '#d9dcd4' }
  };
  const palette = accentColors[tone] || accentColors.neutral;
  const safeTitle = escapeHtml(title || 'Vendor Onboarding');
  const safeAccent = escapeHtml(titleAccent || 'Update');
  const greeting = recipientName
    ? `<p style="margin:0 0 20px;color:#0b0b0c;font-size:18px;line-height:1.35;font-weight:800">Hello ${escapeHtml(recipientName)},</p>`
    : '';
  const action = ctaUrl && ctaLabel
    ? `<tr><td class="vendor-content" style="padding:0 48px 28px;background:#fff"><a class="vendor-cta" href="${escapeHtml(ctaUrl)}" target="_blank">${escapeHtml(ctaLabel)}&nbsp;&nbsp;&rsaquo;</a></td></tr>`
    : '';

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width,initial-scale=1">
  <meta name="color-scheme" content="light">
  <meta name="supported-color-schemes" content="light">
  <title>${safeTitle} ${safeAccent}</title>
  <style>
    @import url('https://fonts.googleapis.com/css2?family=Space+Grotesk:wght@500;600;700&family=Space+Mono:wght@700&display=swap');
    body{margin:0!important;padding:0!important;background:#f3f2ee;color:#0b0b0c;font-family:"Space Grotesk","Avenir Next",Avenir,"Segoe UI",Arial,sans-serif;-webkit-font-smoothing:antialiased}
    table{border-collapse:collapse;border-spacing:0}img{border:0;display:block;outline:none;text-decoration:none}a{text-decoration:none}
    .vendor-preheader{display:none!important;visibility:hidden;opacity:0;color:transparent;height:0;width:0;overflow:hidden;mso-hide:all}
    .vendor-page{width:100%;background:#f3f2ee}.vendor-page-pad{padding:36px 16px}.vendor-wrap{width:100%;max-width:720px;overflow:hidden;border:1px solid #dfddd6;border-radius:14px;background:#fff;box-shadow:0 12px 38px rgba(11,11,12,.10)}
    .vendor-mono{font-family:"Space Mono","SFMono-Regular",Consolas,"Liberation Mono",monospace!important}.vendor-cta{display:inline-block;padding:14px 21px;border:1px solid #0b0b0c;border-radius:8px;background:#0b0b0c;color:#fff!important;font-size:14px;line-height:1.2;font-weight:800}
    @media only screen and (max-width:760px){.vendor-page-pad{padding:18px 10px}.vendor-wrap{max-width:100%}}
    @media only screen and (max-width:620px){.vendor-page-pad{padding:8px 4px}.vendor-wrap{border-radius:10px}.vendor-header{padding:20px 22px!important}.vendor-header-tagline{display:none!important}.vendor-hero{padding:32px 24px 24px!important}.vendor-title{font-size:32px!important}.vendor-content{padding-left:24px!important;padding-right:24px!important}.vendor-cta{display:block!important;text-align:center!important}.vendor-footer-brand,.vendor-footer-copy{display:block!important;width:100%!important;padding:0!important}.vendor-footer-copy{padding-top:18px!important;border-left:0!important}.vendor-footer-logo{margin:0!important}}
    @media only screen and (max-width:420px){.vendor-header{padding:18px!important}.vendor-header-logo{width:124px!important}.vendor-hero{padding:28px 18px 22px!important}.vendor-title{font-size:27px!important;line-height:1.08!important}.vendor-content{padding-left:18px!important;padding-right:18px!important}.vendor-cta{padding:14px 16px!important}.vendor-footer{padding-left:18px!important;padding-right:18px!important}}
  </style>
</head>
<body>
  <div class="vendor-preheader">${escapeHtml(preheader || `${safeTitle} ${safeAccent}`)}</div>
  <table role="presentation" class="vendor-page" width="100%" cellpadding="0" cellspacing="0" border="0">
    <tr><td class="vendor-page-pad" align="center">
      <table role="presentation" class="vendor-wrap" width="720" cellpadding="0" cellspacing="0" border="0">
        <tr><td class="vendor-header" style="padding:24px 34px;background:#0b0b0c">
          <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr>
            <td valign="middle"><img class="vendor-header-logo" src="${reversedLogoUrl}" width="142" alt="smplfix" style="width:142px;max-width:100%;height:auto"></td>
            <td class="vendor-header-tagline vendor-mono" valign="middle" align="right" style="color:#f4f4f2;font-family:'Space Mono','SFMono-Regular',Consolas,'Liberation Mono',monospace;font-size:10px;line-height:1.4;letter-spacing:.20em;text-transform:uppercase">YOUR PROPERTY, HANDLED.</td>
          </tr></table>
        </td></tr>
        <tr><td class="vendor-hero" style="padding:42px 48px 30px;background:#fff">
          <p class="vendor-mono" style="margin:0 0 14px;color:${palette.ink};font-family:'Space Mono','SFMono-Regular',Consolas,'Liberation Mono',monospace;font-size:11px;line-height:1.3;font-weight:800;letter-spacing:.18em">${escapeHtml(eyebrow)}</p>
          <h1 class="vendor-title" style="margin:0;color:#0b0b0c;font-family:'Space Grotesk','Avenir Next',Avenir,'Segoe UI',Arial,sans-serif;font-size:40px;line-height:1.05;font-weight:700;letter-spacing:-.035em">${safeTitle}<br><span style="color:${palette.ink}">${safeAccent}</span></h1>
        </td></tr>
        <tr><td style="padding:0 48px"><div style="height:1px;background:#e3e1db;font-size:0;line-height:0">&nbsp;</div></td></tr>
        <tr><td class="vendor-content" style="padding:34px 48px 24px;background:#fff">
          ${greeting}
          <p style="margin:0;color:#28282b;font-size:16px;line-height:1.65">${escapeHtml(intro || '')}</p>
        </td></tr>
        <tr><td class="vendor-content" style="padding:0 48px 28px;background:#fff">
          <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="border:1px solid ${palette.border};border-left:4px solid ${palette.ink};border-radius:9px;background:${palette.soft}"><tr><td style="padding:20px 22px;color:#28282b;font-size:14px;line-height:1.65">${content}</td></tr></table>
        </td></tr>
        ${action}
        <tr><td style="padding:0 40px;background:#fff"><div style="height:1px;background:#e3e1db;font-size:0;line-height:0">&nbsp;</div></td></tr>
        <tr><td class="vendor-footer" style="padding:24px 48px 14px;background:#fff">
          <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr>
            <td class="vendor-footer-brand" width="150" valign="middle"><img class="vendor-footer-logo" src="${inkLogoUrl}" width="112" alt="smplfix" style="width:112px;max-width:100%;height:auto"></td>
            <td class="vendor-footer-copy" valign="middle" style="padding-left:22px;border-left:1px solid #dfddd6;color:#3f3f42;font-size:11px;line-height:1.7">Professional Home Services Management Platform<br>Questions? Reply to this email or contact <a href="mailto:${replyAddress}" style="color:#4d614c;font-weight:700">${replyAddress}</a>.</td>
          </tr></table>
        </td></tr>
        <tr><td class="vendor-content" style="padding:8px 48px 28px;background:#fff;color:#858589;font-size:10px;line-height:1.55">This message was sent by smplfix. Do not forward private links or sensitive information.</td></tr>
      </table>
    </td></tr>
  </table>
</body>
</html>`;
};

const sendPasswordResetEmail = async (email, resetToken) => {
  const resetUrl = buildPublicUrl(`/pages/reset-password.html?token=${encodeURIComponent(resetToken)}`);
  return deliverEmail({
    to: email,
    subject: 'Password Reset Request',
    text: `Hello,\n\nYou requested to reset your password for your smplfix account.\n\nReset password: ${resetUrl}\n\nThis link will expire in 1 hour. If you did not request this, please ignore this email.`,
    html: emailShell('Password Reset Request', `
      <p>Hello,</p>
      <p>You requested to reset your password for your smplfix dashboard account.</p>
      <p><a class="btn" href="${resetUrl}">Reset Password</a></p>
      <div class="panel">
        <p><strong>Copy link if the button does not open:</strong></p>
        <div class="link-box">${escapeHtml(resetUrl)}</div>
      </div>
      <div class="warning">
        <p><strong>This secure link expires in 1 hour.</strong></p>
        <p>If you did not request this password reset, you can safely ignore this email.</p>
      </div>
    `, { preheader: 'Reset your smplfix dashboard password.' })
  });
};

const sendAccountActionEmail = ({ recipients, token, requestedPortal, expiresAt, name, action }) => {
  const activation = action === 'activation';
  const page = activation ? '/pages/activate-account.html' : '/pages/reset-password.html';
  const url = buildPublicUrl(`${page}?token=${encodeURIComponent(token)}`);
  const title = activation ? 'Activate your SMPLfix account' : 'Reset your SMPLfix password';
  const button = activation ? 'Activate account' : 'Reset password';
  const expiry = expiresAt ? new Date(expiresAt).toLocaleString('en-US', { timeZone: 'America/Phoenix', dateStyle: 'medium', timeStyle: 'short' }) : activation ? '24 hours' : '1 hour';
  return deliverEmail({
    to: recipients,
    subject: title,
    text: `Hello ${name || 'there'},\n\n${activation ? 'Verify your email and create your password' : 'Choose a new password'}: ${url}\n\nThis single-use link expires ${expiry}. If you did not request this, ignore this email.`,
    html: emailShell(title, `<p>Hello ${escapeHtml(name || 'there')},</p><p>${activation ? `Verify your email and create a secure password for the ${escapeHtml(String(requestedPortal || 'SMPLfix').replaceAll('_', ' '))} portal.` : 'Use this private link to choose a new password.'}</p><p><a class="btn" href="${url}">${button}</a></p><div class="panel"><p><strong>Single-use link:</strong> This link expires ${escapeHtml(expiry)}.</p><p>Do not forward this message or share the link.</p></div><p>If you did not request this action, you can safely ignore this email.</p>`, { preheader: title })
  });
};

const sendAgentApprovalEmail = async (email, firstName, delivery = deliverEmail) => {
  const url = buildPublicUrl('/pages/login.html');
  return delivery({ to: email, subject: 'Your SMPLfix Agent Portal is ready',
    text: `Hello ${firstName || 'there'}, your Agent Portal access is approved. Sign in using your existing password: ${url}`,
    html: emailShell('Your Agent Portal is ready', `<p>Hello ${escapeHtml(firstName || 'there')},</p><p>Your agent account has been approved. Invite homeowners, track transactions, and request property services.</p><p><a class="btn" href="${url}">Sign in to SMPLfix</a></p><p>Use your existing password. Homeowners retain approval and payment control.</p>`) });
};

const sendCommercialApprovalEmail = async (email, firstName, delivery = deliverEmail) => {
  const url = buildPublicUrl('/pages/login.html');
  return delivery({ to: email, subject: 'Your SMPLfix Commercial Portal is ready', text: `Hello ${firstName || 'there'}, your commercial account is approved. Sign in with your existing password: ${url}`, html: emailShell('Your Commercial Portal is ready', `<p>Hello ${escapeHtml(firstName || 'there')},</p><p>Your commercial workspace access has been approved.</p><p><a class="btn" href="${url}">Sign in to SMPLfix</a></p><p>Use the password you created. Your assigned permissions control the properties and actions available to you.</p>`) });
};

const sendVendorInvitationEmail = async ({ email, companyName, categoryLabel, token, expiresAt, personalMessage, purpose = 'initial' }) => {
  const formUrl = buildPublicUrl('/pages/vendor-onboarding.html', `token=${encodeURIComponent(token)}`);
  const subject = purpose === 'changes_requested' ? 'Updates requested for your vendor application' : 'Your smplfix vendor onboarding invitation';
  return deliverEmail({
    to: email,
    subject,
    text: `${companyName ? `Hello ${companyName},` : 'Hello Vendor,'}\n\n${purpose === 'changes_requested' ? 'We reviewed your submission and need a few updates.' : 'You have been invited to complete the secure smplfix vendor onboarding form.'}\n\nAssigned service category: ${categoryLabel || 'General Services'}\n${personalMessage ? `\nMessage from our team: ${personalMessage}\n` : ''}\nOpen the secure form: ${formUrl}\n\nThis private one-time link expires ${new Date(expiresAt).toLocaleString('en-US', { timeZone: 'America/Phoenix' })} Arizona time. Do not forward it.`,
    html: vendorInvitationEmailShell({ companyName, categoryLabel, formUrl, expiresAt, personalMessage, purpose })
  });
};

const sendVendorSubmissionReceivedEmail = ({ email, companyName }) => deliverEmail({
  to: email,
  subject: 'Vendor application received',
  html: vendorLifecycleEmailShell({
    eyebrow: 'SUBMISSION CONFIRMED',
    title: 'Application',
    titleAccent: 'Received',
    recipientName: companyName || 'Vendor',
    intro: 'We received your vendor application and documents. Our team will review the submission and contact you if anything else is needed.',
    content: '<p style="margin:0 0 5px;color:#0b0b0c;font-weight:800">No action is required right now.</p><p style="margin:0">Your documents are retained securely for review and audit history.</p>',
    preheader: 'Your smplfix vendor application was received.',
    tone: 'success'
  })
});

const sendVendorDecisionEmail = ({ email, companyName, action, message, token, expiresAt, categoryLabel }) => {
  if (action === 'changes_requested') {
    return sendVendorInvitationEmail({ email, companyName, categoryLabel, token, expiresAt, personalMessage: message, purpose: 'changes_requested' });
  }
  const approved = action === 'approved';
  return deliverEmail({
    to: email,
    subject: approved ? 'Your vendor application is approved' : 'Update on your vendor application',
    html: vendorLifecycleEmailShell({
      eyebrow: approved ? 'WELCOME TO THE NETWORK' : 'APPLICATION DECISION',
      title: 'Vendor Application',
      titleAccent: approved ? 'Approved' : 'Update',
      recipientName: companyName || 'Vendor',
      intro: approved
        ? 'Your vendor application has been approved. Welcome to the smplfix vendor network.'
        : 'Our team has completed its review of your vendor application.',
      content: `${message ? `<p style="margin:0 0 14px"><strong style="color:#0b0b0c">Message from our team:</strong><br>${escapeHtml(message).replace(/\r?\n/g, '<br>')}</p>` : ''}<p style="margin:0 0 5px;color:#0b0b0c;font-weight:800">${approved ? 'Approved vendor status' : 'Application retained for review history'}</p><p style="margin:0">${approved ? 'Your vendor profile is now active in our system.' : 'Your submitted information and documents remain securely retained.'}</p>`,
      preheader: approved ? 'Your smplfix vendor application has been approved.' : 'There is an update on your smplfix vendor application.',
      tone: approved ? 'success' : 'danger'
    })
  });
};

const sendStaffVendorSubmissionEmail = ({ emails, companyName, vendorId }) => {
  if (!emails?.length) return Promise.resolve();
  const reviewUrl = buildPublicUrl('/pages/admin-dashboard.html', 'vendor-reviews');
  return deliverEmail({
    to: emails,
    subject: `Vendor application submitted: ${companyName}`,
    text: `${companyName} submitted a vendor application.\n\nReview vendor: ${reviewUrl}\nVendor reference: ${vendorId}`,
    html: vendorLifecycleEmailShell({
      eyebrow: 'STAFF REVIEW',
      title: 'Vendor Submission',
      titleAccent: 'Ready for Review',
      intro: `${companyName || 'A vendor'} submitted a vendor application and it is ready for review.`,
      content: `<p class="vendor-mono" style="margin:0 0 6px;color:#5d615b;font-family:'Space Mono','SFMono-Regular',Consolas,monospace;font-size:10px;font-weight:800;letter-spacing:.13em">VENDOR REFERENCE</p><p style="margin:0;color:#0b0b0c;font-size:16px;font-weight:800">${escapeHtml(vendorId)}</p>`,
      ctaUrl: reviewUrl,
      ctaLabel: 'Review Vendor',
      preheader: `${companyName} submitted a vendor application for review.`,
      tone: 'neutral'
    })
  });
};

const sendStaffVendorReviewUpdateEmail = ({ emails, companyName, vendorId, vendorEmail, action, message, deliveryError }) => {
  const recipients = [...new Set((emails || []).filter(Boolean))];
  if (!recipients.length) return Promise.resolve();
  const reviewUrl = buildPublicUrl('/pages/admin-dashboard.html', 'vendor-reviews');
  const labels = {
    approved: 'Vendor application approved',
    rejected: 'Vendor application rejected',
    changes_requested: 'Vendor changes requested',
    invitation_delivery_failed: 'Vendor invitation delivery failed',
    confirmation_delivery_failed: 'Vendor confirmation email delivery failed',
    decision_delivery_failed: 'Vendor decision email delivery failed',
    update_recipient_retry: 'Vendor onboarding update notice'
  };
  const title = labels[action] || 'Vendor onboarding update';
  const detail = deliveryError
    ? `Delivery issue: ${deliveryError}`
    : message || 'No additional message was provided.';
  const dangerActions = new Set(['rejected', 'invitation_delivery_failed', 'confirmation_delivery_failed', 'decision_delivery_failed']);
  const tone = dangerActions.has(action) ? 'danger' : action === 'approved' ? 'success' : action === 'changes_requested' ? 'warning' : 'neutral';
  return deliverEmail({
    to: recipients,
    subject: `${title}: ${companyName || vendorEmail || 'Vendor'}`,
    text: `${title}\n\nVendor: ${companyName || 'Vendor'}\n${vendorEmail ? `Vendor email: ${vendorEmail}\n` : ''}${detail}\n\nReview dashboard: ${reviewUrl}${vendorId ? `\nVendor reference: ${vendorId}` : ''}`,
    html: vendorLifecycleEmailShell({
      eyebrow: 'STAFF NOTIFICATION',
      title: 'Vendor Onboarding',
      titleAccent: title,
      intro: `${companyName || 'A vendor'} has a vendor onboarding update.`,
      content: `${vendorEmail ? `<p style="margin:0 0 8px"><strong style="color:#0b0b0c">Vendor email:</strong> ${escapeHtml(vendorEmail)}</p>` : ''}<p style="margin:0 0 8px">${escapeHtml(detail).replace(/\r?\n/g, '<br>')}</p>${vendorId ? `<p class="vendor-mono" style="margin:14px 0 0;color:#5d615b;font-family:'Space Mono','SFMono-Regular',Consolas,monospace;font-size:10px;font-weight:800;letter-spacing:.10em">REFERENCE&nbsp;&nbsp;${escapeHtml(vendorId)}</p>` : ''}`,
      ctaUrl: reviewUrl,
      ctaLabel: 'Open Vendor Reviews',
      preheader: `${title} for ${companyName || vendorEmail || 'a vendor'}.`,
      tone
    })
  });
};

const sendWebsiteRequestConfirmationEmail = ({ recipients, requestReference, customerName, email, phone, serviceDetails, token, completionTokenExpiresAt }) => {
  const completionUrl = token ? buildPublicUrl('/pages/complete-request.html', `token=${encodeURIComponent(token)}`) : '';
  const expiryText = completionTokenExpiresAt ? new Date(completionTokenExpiresAt).toLocaleString('en-US', { timeZone: 'America/Phoenix' }) : '';
  return deliverEmail({
  to: recipients,
  subject: `We received your request — ${requestReference}`,
  text: `Hello ${customerName},\n\nWe received your service request. Reference: ${requestReference}\nEmail: ${email}\nPhone: ${phone}\nService details: ${serviceDetails || 'Not provided'}\n\n${completionUrl ? `Complete your service request so we can begin collecting vendor quotes: ${completionUrl}\n${expiryText ? `This private link expires ${expiryText} Arizona time.\n` : ''}` : ''}\nThis message confirms receipt and is not a quote or scheduling confirmation.`,
  html: emailShell('Request Received', `
    <p>Hello ${escapeHtml(customerName)},</p>
    <p>Thank you for contacting smplfix. We received your request and our team will contact you.</p>
    <div class="panel">
      <p class="credential-label">Request Reference</p>
      <p><strong>${escapeHtml(requestReference)}</strong></p>
      <p><strong>Email:</strong> ${escapeHtml(email)}</p>
      <p><strong>Phone:</strong> ${escapeHtml(phone)}</p>
      <p><strong>Service details:</strong><br>${escapeHtml(serviceDetails || 'Not provided')}</p>
    </div>
    ${completionUrl ? `<p>Please complete the remaining job information so our team can begin collecting vendor quotes.</p><p><a class="btn" href="${completionUrl}">Complete Service Request</a></p><div class="notice"><p>This private link${expiryText ? ` expires ${escapeHtml(expiryText)} Arizona time and` : ''} should not be forwarded.</p></div>` : ''}
    <div class="notice">
      <p>This email confirms receipt only. It is not a quote or scheduling confirmation.</p>
    </div>
  `, { preheader: `Your service request ${requestReference} was received.` })
  });
};

const sendWebsiteOperationsAlertEmail = ({ recipients, requestReference, customerName, email, phone, serviceDetails }) => {
  const workflowUrl = buildPublicUrl('/pages/admin-dashboard.html', 'workflow-center');
  return deliverEmail({
    to: recipients,
    subject: `New website request: ${requestReference}`,
    text: `New website request ${requestReference}\nCustomer: ${customerName}\nEmail: ${email}\nPhone: ${phone}\nService details: ${serviceDetails || 'Not provided'}\nMissing: service category and service address\n\nOpen Workflow Center: ${workflowUrl}`,
    html: emailShell('New Website Request', `
      <p><strong>${escapeHtml(customerName)}</strong> submitted a website service request.</p>
      <div class="panel">
        <p class="credential-label">Request Reference</p>
        <p><strong>${escapeHtml(requestReference)}</strong></p>
        <p><strong>Email:</strong> ${escapeHtml(email)}</p>
        <p><strong>Phone:</strong> ${escapeHtml(phone)}</p>
        <p><strong>Service details:</strong><br>${escapeHtml(serviceDetails || 'Not provided')}</p>
      </div>
      <div class="warning">
        <p><strong>Missing intake information</strong></p>
        <p>Service category and service address require staff follow-up.</p>
      </div>
      <p><a class="btn" href="${workflowUrl}">Open Workflow Center</a></p>
    `, { preheader: `${requestReference} is ready in Workflow Center.` })
  });
};

const sendVendorQuoteInvitationEmail = ({ recipients, token, quoteReference, requestReference, vendorName, service, expiresAt, personalMessage, revision = false }) => {
  const formUrl = buildPublicUrl('/pages/vendor-quote.html', `token=${encodeURIComponent(token)}`);
  const title = revision ? 'Vendor Quote Revision Requested' : 'Vendor Quote Requested';
  return deliverEmail({
    to: recipients,
    subject: `${revision ? 'Revision requested' : 'Quote requested'}: ${requestReference}`,
    text: `Hello ${vendorName || 'Vendor'},\n\nsmplfix ${revision ? 'requested a revision to' : 'invited you to submit'} quote ${quoteReference} for ${service}.\n${personalMessage ? `\nMessage: ${personalMessage}\n` : ''}\nOpen secure quote form: ${formUrl}\n\nThe one-time link expires ${new Date(expiresAt).toLocaleString('en-US', { timeZone: 'America/Phoenix' })} Arizona time.`,
    html: emailShell(title, `
      <p>Hello ${escapeHtml(vendorName || 'Vendor')},</p>
      <p>smplfix ${revision ? 'requested an updated version of' : 'invited you to submit'} a quote for <strong>${escapeHtml(service)}</strong>.</p>
      <div class="panel"><p><strong>Request:</strong> ${escapeHtml(requestReference)}</p><p><strong>Quote:</strong> ${escapeHtml(quoteReference)}</p></div>
      ${personalMessage ? `<p><strong>Message from our team:</strong><br>${escapeHtml(personalMessage)}</p>` : ''}
      <p><a class="btn" href="${formUrl}">Open Secure Quote Form</a></p>
      <div class="notice"><p>This private one-time link expires ${escapeHtml(new Date(expiresAt).toLocaleString('en-US', { timeZone: 'America/Phoenix' }))} Arizona time. Do not forward it.</p></div>
    `, { preheader: `${title} for ${requestReference}.` })
  });
};

const sendVendorComplianceUpdateRequestEmail = ({ recipients, vendorName, requestReference, requirements }) => {
  const portalUrl = buildPublicUrl('/pages/login.html');
  const items = (requirements || []).filter(Boolean);
  return deliverEmail({
    to: recipients,
    subject: `Action required: update your SMPLfix vendor profile${requestReference ? ` for ${requestReference}` : ''}`,
    text: `Hello ${vendorName || 'Vendor'},\n\nBefore SMPLfix can send the next item${requestReference ? ` for ${requestReference}` : ''}, please sign in to the Vendor Portal and update: ${items.join('; ') || 'your compliance information'}.\n\nSign in: ${portalUrl}`,
    html: emailShell('Vendor Profile Update Required', `
      <p>Hello ${escapeHtml(vendorName || 'Vendor')},</p>
      <p>Before SMPLfix can continue${requestReference ? ` with <strong>${escapeHtml(requestReference)}</strong>` : ''}, please update your Vendor Portal profile.</p>
      <div class="warning"><p><strong>Required updates</strong></p><ul>${items.map(item => `<li>${escapeHtml(item)}</li>`).join('') || '<li>Review and complete your compliance profile.</li>'}</ul></div>
      <p><a class="btn" href="${portalUrl}">Sign In to Vendor Portal</a></p>
      <p class="muted">After the information is updated, the SMPLfix team can continue the order workflow.</p>
    `, { preheader: 'Your vendor profile needs an update before the workflow can continue.' })
  });
};

const sendVendorQuoteSubmissionConfirmationEmail = ({ recipients, quoteReference, requestReference, vendorName, total }) => deliverEmail({
  to: recipients,
  subject: `Quote received: ${quoteReference}`,
  text: `Hello ${vendorName || 'Vendor'},\n\nWe received quote ${quoteReference} for ${requestReference}. Total: $${Number(total || 0).toFixed(2)}. Our team will review it.`,
  html: emailShell('Quote Received', `
    <p>Hello ${escapeHtml(vendorName || 'Vendor')},</p><p>We received your quote and our team will review it.</p>
    <div class="panel"><p><strong>Quote:</strong> ${escapeHtml(quoteReference)}</p><p><strong>Request:</strong> ${escapeHtml(requestReference)}</p><p><strong>Total:</strong> $${escapeHtml(Number(total || 0).toFixed(2))}</p></div>
    <p class="muted">No further action is required unless our team requests a revision.</p>
  `, { preheader: `Your quote ${quoteReference} was received.` })
});

const sendVendorQuoteStaffAlertEmail = ({ recipients, quoteReference, requestReference, vendorName, total }) => {
  const workflowUrl = buildPublicUrl('/pages/admin-dashboard.html', 'incoming-quotes');
  return deliverEmail({
    to: recipients,
    subject: `Vendor quote submitted: ${quoteReference}`,
    text: `${vendorName} submitted ${quoteReference} for ${requestReference}. Total: $${Number(total || 0).toFixed(2)}.\n\nCompare quotes: ${workflowUrl}`,
    html: emailShell('Vendor Quote Submitted', `
      <p><strong>${escapeHtml(vendorName)}</strong> submitted a quote.</p>
      <div class="panel"><p><strong>Quote:</strong> ${escapeHtml(quoteReference)}</p><p><strong>Request:</strong> ${escapeHtml(requestReference)}</p><p><strong>Total:</strong> $${escapeHtml(Number(total || 0).toFixed(2))}</p></div>
      <p><a class="btn" href="${workflowUrl}">Compare Incoming Quotes</a></p>
    `, { preheader: `${quoteReference} is ready for comparison.` })
  });
};

const sendCustomerOutgoingQuoteEmail = ({ recipients, token, customerName, quoteReference, requestReference, customerTotal, validUntil }) => {
  const quoteUrl = buildPublicUrl(`/pages/customer-quote.html?token=${encodeURIComponent(token)}`);
  return deliverEmail({
    to: recipients,
    subject: `Your smplfix service quote - ${quoteReference}`,
    text: `Hello ${customerName || 'Customer'},\n\nYour service quote ${quoteReference} for request ${requestReference} is ready. Total: $${Number(customerTotal || 0).toFixed(2)}. Valid through ${new Date(validUntil).toLocaleDateString('en-US', { timeZone: 'America/Phoenix' })}.\n\nReview, approve, request changes, or download your quote: ${quoteUrl}\n\nApproval does not confirm scheduling.`,
    html: emailShell('Your Service Quote Is Ready', `
      <p>Hello ${escapeHtml(customerName || 'Customer')},</p>
      <p>Your smplfix quote is ready to review and download.</p>
      <div class="panel"><p><strong>Quote:</strong> ${escapeHtml(quoteReference)}</p><p><strong>Request:</strong> ${escapeHtml(requestReference)}</p><p><strong>Total:</strong> $${escapeHtml(Number(customerTotal || 0).toFixed(2))}</p><p><strong>Valid through:</strong> ${escapeHtml(new Date(validUntil).toLocaleDateString('en-US', { timeZone: 'America/Phoenix' }))}</p></div>
      <p><a class="btn" href="${quoteUrl}">View Secure Quote</a></p>
      <div class="notice"><p>Use the secure quote page to approve or request changes. Approval does not confirm scheduling.</p></div>
      <p class="muted">This private link provides access to your quote. Please do not forward it.</p>
    `, { preheader: `${quoteReference} is ready to review.` })
  });
};

const sendCustomerQuoteDecisionEmail = ({ recipients, token, decision, customerName, typedName, quoteReference, requestReference, revisionNumber, customerTotal, decisionAt, changeRequestMessage }) => {
  const approved = decision === 'approved';
  const quoteUrl = buildPublicUrl(`/pages/customer-quote.html?token=${encodeURIComponent(token)}`);
  const timestamp = new Date(decisionAt).toLocaleString('en-US', { timeZone: 'America/Phoenix', dateStyle: 'long', timeStyle: 'short' });
  const title = approved ? 'Quote Approval Confirmed' : 'Quote Change Request Received';
  return deliverEmail({
    to: recipients,
    subject: approved ? `Approval confirmed — ${quoteReference}` : `Change request received — ${quoteReference}`,
    text: approved
      ? `Hello ${customerName || 'Customer'},\n\nWe recorded ${typedName}'s approval of ${quoteReference}, revision ${revisionNumber}, at ${timestamp} Arizona time. Approved total: $${Number(customerTotal || 0).toFixed(2)}.\n\nView and download the quote: ${quoteUrl}\n\nApproval does not confirm scheduling.`
      : `Hello ${customerName || 'Customer'},\n\nWe recorded ${typedName}'s request for changes to ${quoteReference}, revision ${revisionNumber}, at ${timestamp} Arizona time.\n\nRequested changes: ${changeRequestMessage}\n\nOur team will prepare and send a new revision before approval can continue.`,
    html: emailShell(title, `
      <p>Hello ${escapeHtml(customerName || 'Customer')},</p>
      <p>${approved ? 'Your quote approval has been recorded.' : 'Your request for quote changes has been recorded.'}</p>
      <div class="panel">
        <p><strong>Quote:</strong> ${escapeHtml(quoteReference)} · Revision ${escapeHtml(revisionNumber)}</p>
        <p><strong>Request:</strong> ${escapeHtml(requestReference)}</p>
        <p><strong>Name:</strong> ${escapeHtml(typedName)}</p>
        <p><strong>Recorded:</strong> ${escapeHtml(timestamp)} Arizona time</p>
        ${approved ? `<p><strong>Approved total:</strong> $${escapeHtml(Number(customerTotal || 0).toFixed(2))}</p>` : `<p><strong>Requested changes:</strong> ${escapeHtml(changeRequestMessage)}</p>`}
      </div>
      ${approved ? `<p><a class="btn" href="${quoteUrl}">View Approved Quote</a></p><div class="notice"><p>Approval does not confirm scheduling. Our team will contact you with scheduling details.</p></div>` : '<div class="notice"><p>Approval is closed for this revision. Our team will send a new revision for review.</p></div>'}
    `, { preheader: approved ? `${quoteReference} approval is confirmed.` : `${quoteReference} change request was received.` })
  });
};

const sendStaffQuoteDecisionAlertEmail = ({ recipients, decision, customerName, typedName, quoteReference, requestReference, revisionNumber, customerTotal, decisionAt, changeRequestMessage }) => {
  const approved = decision === 'approved';
  const workflowUrl = buildPublicUrl('/pages/admin-dashboard.html', 'customer-approvals');
  const timestamp = new Date(decisionAt).toLocaleString('en-US', { timeZone: 'America/Phoenix', dateStyle: 'long', timeStyle: 'short' });
  return deliverEmail({
    to: recipients,
    subject: approved ? `Customer approved ${quoteReference}` : `Customer requested changes to ${quoteReference}`,
    text: `${customerName || 'Customer'} (${typedName}) ${approved ? 'approved' : 'requested changes to'} ${quoteReference}, revision ${revisionNumber}, at ${timestamp} Arizona time.${approved ? ` Total: $${Number(customerTotal || 0).toFixed(2)}.` : ` Requested changes: ${changeRequestMessage}`}\n\nOpen Customer Approvals: ${workflowUrl}`,
    html: emailShell(approved ? 'Customer Approved Quote' : 'Customer Requested Quote Changes', `
      <p><strong>${escapeHtml(customerName || 'Customer')}</strong> ${approved ? 'approved the customer quote.' : 'requested changes to the customer quote.'}</p>
      <div class="panel">
        <p><strong>Quote:</strong> ${escapeHtml(quoteReference)} · Revision ${escapeHtml(revisionNumber)}</p>
        <p><strong>Request:</strong> ${escapeHtml(requestReference)}</p>
        <p><strong>Entered name:</strong> ${escapeHtml(typedName)}</p>
        <p><strong>Recorded:</strong> ${escapeHtml(timestamp)} Arizona time</p>
        ${approved ? `<p><strong>Total:</strong> $${escapeHtml(Number(customerTotal || 0).toFixed(2))}</p>` : `<p><strong>Requested changes:</strong> ${escapeHtml(changeRequestMessage)}</p>`}
      </div>
      <p><a class="btn" href="${workflowUrl}">Open Customer Approvals</a></p>
    `, { preheader: approved ? `${quoteReference} is approved.` : `${quoteReference} needs a revision.` })
  });
};

const scheduleTime = value => new Date(value).toLocaleString('en-US', { timeZone: 'America/Phoenix', dateStyle: 'full', timeStyle: 'short' });
const sendVendorScheduleProposalEmail = ({ recipients, token, vendorName, customerName, scheduleReference, requestReference, service, proposedStart, proposedEnd }) => {
  const url = buildPublicUrl(`/pages/vendor-schedule.html?token=${encodeURIComponent(token)}`);
  return deliverEmail({ to: recipients, subject: `Schedule confirmation requested — ${scheduleReference}`, text: `Hello ${vendorName},\n\nPlease confirm the proposed Arizona schedule for ${service}: ${scheduleTime(proposedStart)} through ${scheduleTime(proposedEnd)}.\n\nReview: ${url}`, html: emailShell('Confirm Job Schedule', `<p>Hello ${escapeHtml(vendorName)},</p><p>Please review the proposed schedule for <strong>${escapeHtml(service)}</strong>.</p><div class="panel"><p><strong>Schedule:</strong> ${escapeHtml(scheduleReference)}</p><p><strong>Request:</strong> ${escapeHtml(requestReference)}</p><p><strong>Customer:</strong> ${escapeHtml(customerName)}</p><p><strong>Start:</strong> ${escapeHtml(scheduleTime(proposedStart))} Arizona time</p><p><strong>End:</strong> ${escapeHtml(scheduleTime(proposedEnd))} Arizona time</p></div><p><a class="btn" href="${url}">Review Schedule</a></p><p class="muted">This private link may not be forwarded.</p>`) });
};
const sendCustomerScheduleEmail = ({ recipients, customerName, scheduleReference, requestReference, service, address, proposedStart, proposedEnd, accessInstructions }) => deliverEmail({ to: recipients, subject: `Your service is scheduled — ${requestReference}`, text: `Hello ${customerName},\n\nYour ${service} service is confirmed from ${scheduleTime(proposedStart)} through ${scheduleTime(proposedEnd)} Arizona time at ${address}.\n\nAccess instructions: ${accessInstructions || 'None'}`, html: emailShell('Your Service Is Scheduled', `<p>Hello ${escapeHtml(customerName)},</p><p>Your service schedule is confirmed.</p><div class="panel"><p><strong>Request:</strong> ${escapeHtml(requestReference)}</p><p><strong>Schedule:</strong> ${escapeHtml(scheduleReference)}</p><p><strong>Service:</strong> ${escapeHtml(service)}</p><p><strong>Start:</strong> ${escapeHtml(scheduleTime(proposedStart))} Arizona time</p><p><strong>End:</strong> ${escapeHtml(scheduleTime(proposedEnd))} Arizona time</p><p><strong>Address:</strong> ${escapeHtml(address)}</p><p><strong>Access:</strong> ${escapeHtml(accessInstructions || 'No special instructions')}</p></div>`) });
const sendVendorScheduleDecisionEmail = ({ recipients, decision, vendorName, scheduleReference, service, proposedStart, proposedEnd, changeRequestMessage, completionToken, attachments }) => { const completionUrl=completionToken?buildPublicUrl('/pages/vendor-completion.html',`token=${encodeURIComponent(completionToken)}`):''; return deliverEmail({ to: recipients, subject: decision === 'accepted' ? `Work order confirmed — ${scheduleReference}` : `Schedule change request received — ${scheduleReference}`, text: decision === 'accepted' ? `Hello ${vendorName},\n\nThe schedule is confirmed for ${service}, ${scheduleTime(proposedStart)} through ${scheduleTime(proposedEnd)} Arizona time. Your work order is attached.${completionUrl?`\n\nSubmit completion photos after the job: ${completionUrl}`:''}` : `Hello ${vendorName},\n\nWe recorded your requested schedule changes: ${changeRequestMessage}`, html: emailShell(decision === 'accepted' ? 'Schedule Confirmed' : 'Change Request Received', decision === 'accepted' ? `<p>Hello ${escapeHtml(vendorName)},</p><p>The schedule is confirmed. Your immutable work-order PDF is attached.</p><div class="panel"><p><strong>Schedule:</strong> ${escapeHtml(scheduleReference)}</p><p><strong>Service:</strong> ${escapeHtml(service)}</p><p><strong>Start:</strong> ${escapeHtml(scheduleTime(proposedStart))} Arizona time</p><p><strong>End:</strong> ${escapeHtml(scheduleTime(proposedEnd))} Arizona time</p></div>${completionUrl?`<p><a class="btn" href="${completionUrl}">Submit Job Completion</a></p><p class="muted">Use this private link after the work is finished.</p>`:''}` : `<p>Hello ${escapeHtml(vendorName)},</p><p>Your requested schedule changes were recorded.</p><div class="panel"><p>${escapeHtml(changeRequestMessage)}</p></div>`), attachments }); };
const sendStaffScheduleAlertEmail = ({ recipients, decision, vendorName, customerName, scheduleReference, requestReference, service, proposedStart, proposedEnd, changeRequestMessage }) => { const url = buildPublicUrl('/pages/admin-dashboard.html', 'scheduling'); return deliverEmail({ to: recipients, subject: decision === 'accepted' ? `Vendor accepted ${scheduleReference}` : `Vendor requested schedule changes — ${scheduleReference}`, text: `${vendorName} ${decision === 'accepted' ? 'accepted' : 'requested changes to'} ${scheduleReference}. ${changeRequestMessage || ''}\n\n${url}`, html: emailShell(decision === 'accepted' ? 'Vendor Accepted Schedule' : 'Vendor Requested Schedule Changes', `<p><strong>${escapeHtml(vendorName)}</strong> ${decision === 'accepted' ? 'accepted the proposed schedule.' : 'requested schedule changes.'}</p><div class="panel"><p><strong>Schedule:</strong> ${escapeHtml(scheduleReference)}</p><p><strong>Request:</strong> ${escapeHtml(requestReference)}</p><p><strong>Customer:</strong> ${escapeHtml(customerName)}</p><p><strong>Service:</strong> ${escapeHtml(service)}</p><p><strong>Start:</strong> ${escapeHtml(scheduleTime(proposedStart))}</p><p><strong>End:</strong> ${escapeHtml(scheduleTime(proposedEnd))}</p>${changeRequestMessage ? `<p><strong>Changes:</strong> ${escapeHtml(changeRequestMessage)}</p>` : ''}</div><p><a class="btn" href="${url}">Open Scheduling</a></p>`) }); };

const sendVendorCompletionLinkEmail = ({ recipients, completionToken, vendorName, completionReference, requestReference, service }) => { const url=buildPublicUrl('/pages/vendor-completion.html',`token=${encodeURIComponent(completionToken)}`);return deliverEmail({to:recipients,subject:`Job completion link — ${completionReference}`,text:`Hello ${vendorName},\n\nAfter completing ${service}, upload the required before and after photos here:\n${url}`,html:emailShell('Submit Job Completion',`<p>Hello ${escapeHtml(vendorName)},</p><p>Use the secure link below after completing <strong>${escapeHtml(service)}</strong>.</p><div class="panel"><p><strong>Completion:</strong> ${escapeHtml(completionReference)}</p><p><strong>Request:</strong> ${escapeHtml(requestReference)}</p></div><p><a class="btn" href="${url}">Submit Completion Photos</a></p>`)})};
const sendVendorCompletionConfirmationEmail = ({ recipients, vendorName, completionReference, service, completedAt }) => deliverEmail({to:recipients,subject:`Completion received — ${completionReference}`,text:`Hello ${vendorName},\n\nCompletion for ${service} was recorded on ${scheduleTime(completedAt)} Arizona time.`,html:emailShell('Completion Received',`<p>Hello ${escapeHtml(vendorName)},</p><p>The completion and photo evidence were recorded.</p><div class="panel"><p><strong>Completion:</strong> ${escapeHtml(completionReference)}</p><p><strong>Service:</strong> ${escapeHtml(service)}</p><p><strong>Completed:</strong> ${escapeHtml(scheduleTime(completedAt))} Arizona time</p></div>`)});
const paymentInstructionsHtml = snapshot => {
  const methods = (snapshot?.paymentMethods || []).filter(method => method.enabled !== false);
  if (!methods.length) return `<p class="muted">Contact ${escapeHtml(DISPLAY_SUPPORT_ADDRESS)} for payment instructions.</p>`;
  return methods.map(method => `<p><strong>${escapeHtml(method.label)}:</strong><br>${escapeHtml(method.instructions).replace(/\n/g,'<br>')}</p>`).join('');
};
const sendCustomerCompletionSatisfactionEmail = ({
  recipients, satisfactionToken, customerName, completionReference, invoiceNumber, requestReference,
  orderReference, service, address, scopeOfWork, vendorName, scheduledStart, scheduledEnd, completedAt,
  completionNotes, amount, paymentInstructions, followup=false, resolutionNote, attachments
}) => {
  const url=buildPublicUrl('/pages/customer-satisfaction.html',`token=${encodeURIComponent(satisfactionToken)}`);
  const hasBefore = attachments?.some(item => item.inlineContentId === 'before-evidence');
  const hasAfter = attachments?.some(item => item.inlineContentId === 'after-evidence');
  const evidence = !followup && hasBefore && hasAfter
    ? `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:20px 0;border-collapse:separate">
        <tr>
          <td width="50%" style="padding:0 6px 0 0">
            <div style="padding:9px 12px;background:#eef5fc;border:1px solid #d9e6f2;border-bottom:0;border-radius:9px 9px 0 0;color:#075eb8;font-size:11px;font-weight:800;text-transform:uppercase;letter-spacing:.06em">Before service</div>
            <img src="cid:before-evidence" alt="Before service" width="286" style="display:block;width:100%;height:190px;object-fit:cover;border:1px solid #d9e6f2;border-radius:0 0 9px 9px">
          </td>
          <td width="50%" style="padding:0 0 0 6px">
            <div style="padding:9px 12px;background:#eaf8f1;border:1px solid #cce9db;border-bottom:0;border-radius:9px 9px 0 0;color:#087c50;font-size:11px;font-weight:800;text-transform:uppercase;letter-spacing:.06em">After service</div>
            <img src="cid:after-evidence" alt="After service" width="286" style="display:block;width:100%;height:190px;object-fit:cover;border:1px solid #cce9db;border-radius:0 0 9px 9px">
          </td>
        </tr>
      </table>`
    : '';
  const title = resolutionNote ? 'Your Service Issue Was Addressed' : followup ? 'Please Review Your Completed Service' : 'Your Service Is Ready for Review';
  const intro = resolutionNote
    ? `Our team recorded the following resolution: ${resolutionNote}`
    : followup
      ? 'Your completed service is still awaiting your review.'
      : 'The vendor has submitted completion details and photo evidence. Please review the work and confirm whether it is complete.';
  return deliverEmail({
    to:recipients,
    subject:resolutionNote?`Please review the resolved service — ${requestReference}`:followup?`Closeout reminder — ${requestReference}`:`Review completed work and invoice — ${invoiceNumber}`,
    text:`Hello ${customerName},\n\n${intro}\n\nService: ${service}\nAddress: ${address||''}\nCompletion: ${completionReference}\nInvoice: ${invoiceNumber}\nAmount due: $${Number(amount||0).toFixed(2)}\n\nReview work, evidence, invoice, and payment instructions: ${url}`,
    html:emailShell(title,`
      <p>Hello ${escapeHtml(customerName)},</p><p>${escapeHtml(intro)}</p>
      <div class="panel">
        <p><strong>Request:</strong> ${escapeHtml(requestReference)}${orderReference?` · ${escapeHtml(orderReference)}`:''}</p>
        <p><strong>Completion:</strong> ${escapeHtml(completionReference)}</p>
        <p><strong>Service:</strong> ${escapeHtml(service)}</p>
        ${address?`<p><strong>Address:</strong> ${escapeHtml(address)}</p>`:''}
        ${vendorName?`<p><strong>Contractor:</strong> ${escapeHtml(vendorName)}</p>`:''}
        ${scopeOfWork?`<p><strong>Approved scope:</strong> ${escapeHtml(scopeOfWork)}</p>`:''}
        ${scheduledStart?`<p><strong>Scheduled:</strong> ${escapeHtml(scheduleTime(scheduledStart))} through ${escapeHtml(scheduleTime(scheduledEnd))} Arizona time</p>`:''}
        <p><strong>Completed:</strong> ${escapeHtml(scheduleTime(completedAt))} Arizona time</p>
        ${completionNotes?`<p><strong>Completion notes:</strong> ${escapeHtml(completionNotes)}</p>`:''}
      </div>
      ${evidence}
      <div class="panel"><p><strong>Invoice:</strong> ${escapeHtml(invoiceNumber)}</p><p><strong>Amount due:</strong> $${escapeHtml(Number(amount||0).toFixed(2))}</p>${paymentInstructionsHtml(paymentInstructions)}</div>
      <p><a class="btn" href="${url}">Review Work &amp; Complete Closeout</a></p>
      <p class="muted">The secure page contains the complete before-and-after gallery. Payment proof is reviewed separately by the smplfix team.</p>
    `,{preheader:`Review completed work for ${requestReference}.`}),
    attachments
  });
};
const sendCustomerSatisfactionResultEmail = ({ recipients, customerName, completionReference, decision, issueMessage }) => deliverEmail({to:recipients,subject:decision==='issue_reported'?`We received your concern — ${completionReference}`:`Thank you for your feedback — ${completionReference}`,text:decision==='issue_reported'?`Hello ${customerName},\n\nWe recorded your concern: ${issueMessage}`:`Hello ${customerName},\n\nThank you for confirming that you are satisfied.`,html:emailShell(decision==='issue_reported'?'Your Concern Was Received':'Thank You',decision==='issue_reported'?`<p>Hello ${escapeHtml(customerName)},</p><p>We recorded your concern and our team will review it.</p><div class="panel"><p>${escapeHtml(issueMessage)}</p></div>`:`<p>Hello ${escapeHtml(customerName)},</p><p>Thank you for confirming that you are satisfied with the completed service.</p>`)});
const sendStaffCloseoutEmail = ({ recipients, completionReference, invoiceNumber, requestReference, customerName, vendorName, service, decision, issueMessage, resolutionNote }) => {const url=buildPublicUrl('/pages/admin-dashboard.html','workflow-center/stage-6');return deliverEmail({to:recipients,subject:decision==='issue_reported'?`Closeout issue reported — ${completionReference}`:resolutionNote?`Closeout issue resolved — ${completionReference}`:`Stage 6 update — ${completionReference}`,text:`${completionReference||'Closeout'} / ${requestReference||''}. ${issueMessage||resolutionNote||`${service||'Service'} completion recorded. Invoice ${invoiceNumber||''}.`}\n\n${url}`,html:emailShell(decision==='issue_reported'?'Customer Reported an Issue':resolutionNote?'Closeout Issue Resolved':'Stage 6 Update',`<div class="panel"><p><strong>Completion:</strong> ${escapeHtml(completionReference||'Closeout')}</p><p><strong>Request:</strong> ${escapeHtml(requestReference||'')}</p>${customerName?`<p><strong>Customer:</strong> ${escapeHtml(customerName)}</p>`:''}${vendorName?`<p><strong>Vendor:</strong> ${escapeHtml(vendorName)}</p>`:''}${issueMessage?`<p><strong>Issue:</strong> ${escapeHtml(issueMessage)}</p>`:''}${resolutionNote?`<p><strong>Resolution:</strong> ${escapeHtml(resolutionNote)}</p>`:''}</div><p><a class="btn" href="${url}">Open Completion &amp; Closeout</a></p>`)})};
const sendCustomerPaymentProofEmail = ({ recipients, customerName, proofReference, invoiceNumber, amount, rejectionReason, status }) => {
  const rejected=status==='rejected';const verified=status==='verified';
  const title=rejected?'Payment Proof Needs Attention':verified?'Payment Proof Verified':'Payment Proof Received';
  return deliverEmail({to:recipients,subject:`${title} — ${invoiceNumber}`,text:`Hello ${customerName},\n\n${title}. Proof ${proofReference} for $${Number(amount||0).toFixed(2)}.${rejectionReason?`\nReason: ${rejectionReason}`:''}`,html:emailShell(title,`<p>Hello ${escapeHtml(customerName)},</p><p>${verified?'Your payment proof was verified and the Payment was marked received.':rejected?'The submitted proof could not be verified. You may upload a replacement from your secure closeout page.':'We received your payment proof. It remains pending until a staff member verifies it.'}</p><div class="panel"><p><strong>Proof:</strong> ${escapeHtml(proofReference)}</p><p><strong>Invoice:</strong> ${escapeHtml(invoiceNumber)}</p><p><strong>Amount:</strong> $${escapeHtml(Number(amount||0).toFixed(2))}</p>${rejectionReason?`<p><strong>Reason:</strong> ${escapeHtml(rejectionReason)}</p>`:''}</div>`)});
};
const sendStaffPaymentProofEmail = ({ recipients, customerName, proofReference, invoiceNumber, requestReference, amount }) => {
  const url=buildPublicUrl('/pages/admin-dashboard.html','workflow-center/stage-6');
  return deliverEmail({to:recipients,subject:`Payment proof awaiting review — ${proofReference}`,text:`${customerName} submitted ${proofReference} for ${invoiceNumber}, $${Number(amount||0).toFixed(2)}.\n\n${url}`,html:emailShell('Payment Proof Awaiting Review',`<div class="panel"><p><strong>Proof:</strong> ${escapeHtml(proofReference)}</p><p><strong>Request:</strong> ${escapeHtml(requestReference)}</p><p><strong>Customer:</strong> ${escapeHtml(customerName)}</p><p><strong>Invoice:</strong> ${escapeHtml(invoiceNumber)}</p><p><strong>Amount:</strong> $${escapeHtml(Number(amount||0).toFixed(2))}</p></div><p><a class="btn" href="${url}">Review Payment Proof</a></p>`)});
};
const sendAgentClientInvitationEmail = ({ recipients, homeownerName, agentName, brokerageName, transactionLabel, closeDate, token, expiresAt }) => {
  const url = buildPublicUrl('/pages/agent-invitation.html', `invitation=${encodeURIComponent(token)}`);
  const greeting = homeownerName || 'Homeowner';
  const agent = brokerageName ? `${agentName} at ${brokerageName}` : agentName;
  return deliverEmail({
    to: recipients,
    subject: `${agentName} invited you to coordinate property services with SMPLfix`,
    text: `Hello ${greeting},\n\n${agent} invited you to connect ${transactionLabel} with SMPLfix through closing on ${scheduleTime(closeDate)}.\n\nReview and approve access: ${url}\n\nYou must sign in or create your own account. Your agent will never receive your password or payment authority. This link expires ${scheduleTime(expiresAt)}.`,
    html: emailShell('Review Your Agent Invitation', `<p>Hello ${escapeHtml(greeting)},</p><p><strong>${escapeHtml(agent)}</strong> invited you to coordinate property services for <strong>${escapeHtml(transactionLabel)}</strong>.</p><div class="panel"><p><strong>Close date:</strong> ${escapeHtml(scheduleTime(closeDate))}</p><p><strong>Account control:</strong> You keep estimate approval and payment authority.</p></div><p><a class="btn" href="${url}">Review Invitation</a></p><p class="muted">You must sign in or create your own residential account. This private link expires ${escapeHtml(scheduleTime(expiresAt))} and should not be forwarded.</p>`)
  });
};

const sendResidentialOrderMessageAlertEmail = ({ recipients, customerName, requestReference, orderReference, service, message }, delivery = deliverEmail) => {
  const url = buildPublicUrl('/pages/admin-dashboard.html', 'orders');
  const reference = requestReference || orderReference || 'Customer order';
  return delivery({
    to: recipients,
    subject: `New customer message — ${reference}`,
    text: `Hi Ryan,\n\n${customerName || 'A customer'} sent a message on ${reference}${service ? ` (${service})` : ''}:\n\n${message}\n\nOpen the order in SMPLfix: ${url}`,
    html: emailShell('New Customer Message', `<p>Hi Ryan,</p><p><strong>${escapeHtml(customerName || 'A customer')}</strong> sent a message on an order.</p><div class="panel"><p><strong>Order:</strong> ${escapeHtml(reference)}</p>${service ? `<p><strong>Service:</strong> ${escapeHtml(service)}</p>` : ''}<p><strong>Message:</strong></p><p>${escapeHtml(message)}</p></div><p><a class="btn" href="${url}">Open Orders</a></p><p class="muted">This message was also saved in the order notes.</p>`)
  });
};

const sendAgentPortalUpdateEmail = ({ recipients, subject, heading, message, pagePath = '/pages/agent-portal.html', actionPath = '#overview', actionLabel = 'Open Agent Portal' }, delivery = deliverEmail) => {
  const url = buildPublicUrl(pagePath, actionPath);
  return delivery({
    to: recipients,
    subject,
    text: `${message}\n\n${url}`,
    html: emailShell(heading || subject, `<p>${escapeHtml(message)}</p><p><a class="btn" href="${url}">${escapeHtml(actionLabel)}</a></p><p class="muted">Sign in to SMPLfix to view protected transaction details.</p>`)
  });
};

module.exports = {
  deliverEmail,
  getEmailDeliveryStatus,
  vendorInvitationEmailShell,
  vendorLifecycleEmailShell,
  sendPasswordResetEmail,
  sendAccountActionEmail,
  sendAgentApprovalEmail,
  sendCommercialApprovalEmail,
  sendVendorInvitationEmail,
  sendVendorSubmissionReceivedEmail,
  sendVendorDecisionEmail,
  sendStaffVendorSubmissionEmail,
  sendStaffVendorReviewUpdateEmail,
  sendWebsiteRequestConfirmationEmail,
  sendWebsiteOperationsAlertEmail,
  sendVendorQuoteInvitationEmail,
  sendVendorComplianceUpdateRequestEmail,
  sendVendorQuoteSubmissionConfirmationEmail,
  sendVendorQuoteStaffAlertEmail,
  sendCustomerOutgoingQuoteEmail,
  sendCustomerQuoteDecisionEmail,
  sendStaffQuoteDecisionAlertEmail
  ,sendVendorScheduleProposalEmail
  ,sendCustomerScheduleEmail
  ,sendVendorScheduleDecisionEmail
  ,sendStaffScheduleAlertEmail
  ,sendVendorCompletionLinkEmail
  ,sendVendorCompletionConfirmationEmail
  ,sendCustomerCompletionSatisfactionEmail
  ,sendCustomerSatisfactionResultEmail
  ,sendStaffCloseoutEmail
  ,sendCustomerPaymentProofEmail
  ,sendStaffPaymentProofEmail
  ,sendAgentClientInvitationEmail
  ,sendResidentialOrderMessageAlertEmail
  ,sendAgentPortalUpdateEmail
};
