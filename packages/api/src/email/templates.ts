import type { AuthEmailRenderer } from '@provon/auth/email-tokens/delivery';

export type ActionEmailPurpose =
  | 'email_verification'
  | 'password_reset'
  | 'organization_invitation';

export function createAuthEmailRenderer(siteUrl?: string): AuthEmailRenderer {
  return {
    render(input) {
      return actionEmailHtml({ ...input, siteUrl });
    },
  };
}

export function actionEmailHtml(input: {
  purpose: ActionEmailPurpose;
  heading: string;
  body: string;
  email?: string;
  action: string;
  url: string;
  expires: string;
  appUrl: string;
  siteUrl?: string;
}): string {
  const url = escapeHtml(input.url);
  const email = input.email ? escapeHtml(input.email) : null;
  const appUrl = escapeHtml(input.appUrl);
  const siteUrl = escapeHtml(input.siteUrl ?? 'https://provon.dev');
  const linkColor = '#0969da';
  const config = ACTION_EMAIL_PURPOSE_CONFIG[input.purpose];

  const emailLine = email
    ? `<p style="margin:0 0 24px 0;font-size:16px;line-height:1.5;color:#1f2328;">${escapeHtml(input.body)}<br><a href="mailto:${email}" style="color:${linkColor};text-decoration:none;font-weight:500;">${email}</a>.</p>`
    : `<p style="margin:0 0 24px 0;font-size:16px;line-height:1.5;color:#1f2328;">${escapeHtml(input.body)}</p>`;

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>${escapeHtml(input.heading)}</title>
</head>
<body style="margin:0;padding:0;background-color:#f6f8fa;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Helvetica,Arial,sans-serif;">
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0">
    <tr>
      <td align="center" style="padding:40px 16px;">
        <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="max-width:480px;">
          <tr>
            <td align="center" style="padding-bottom:24px;">
              <img src="${siteUrl}/icons/provon.png" alt="Provon" style="height:48px;display:block;">
            </td>
          </tr>
          <tr>
            <td style="background-color:#ffffff;border-radius:8px;padding:40px 32px;border:1px solid #d1d9e0;">
              <h1 style="margin:0 0 24px 0;font-size:24px;font-weight:600;color:#1f2328;text-align:center;">${escapeHtml(input.heading)}</h1>
              ${emailLine}
              <p style="margin:0 0 24px 0;text-align:center;">
                <a href="${url}" style="display:inline-block;padding:12px 24px;background-color:${config.actionColor};color:#ffffff;text-decoration:none;border-radius:6px;font-size:16px;font-weight:600;">${escapeHtml(input.action)}</a>
              </p>
              <p style="margin:0 0 24px 0;font-size:14px;line-height:1.5;color:#656d76;">${escapeHtml(config.explanation)}</p>
              <p style="margin:0 0 8px 0;font-size:14px;line-height:1.5;color:#656d76;">${escapeHtml(input.expires)}</p>
              <p style="margin:0;font-size:14px;line-height:1.5;color:#656d76;">Button not working? Paste the following link into your browser:<br><a href="${url}" style="color:${linkColor};text-decoration:none;word-break:break-all;">${url}</a></p>
            </td>
          </tr>
          <tr>
            <td align="center" style="padding-top:24px;font-size:12px;line-height:1.5;color:#656d76;">
              <a href="${appUrl}/settings/account/security" style="color:${linkColor};text-decoration:none;">Email preferences</a> &middot;
              <a href="${siteUrl}/terms" style="color:${linkColor};text-decoration:none;">Terms</a> &middot;
              <a href="${siteUrl}/privacy" style="color:${linkColor};text-decoration:none;">Privacy</a> &middot;
              <a href="${appUrl}/login" style="color:${linkColor};text-decoration:none;">Sign in to Provon</a>
            </td>
          </tr>
          <tr>
            <td align="center" style="padding-top:16px;font-size:12px;line-height:1.5;color:#656d76;">${escapeHtml(config.fallbackReason)}</td>
          </tr>
          <tr>
            <td align="center" style="padding-top:24px;font-size:12px;color:#656d76;">Provon, Inc.</td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;
}

const ACTION_EMAIL_PURPOSE_CONFIG: Record<
  ActionEmailPurpose,
  { actionColor: string; explanation: string; fallbackReason: string }
> = {
  email_verification: {
    actionColor: '#10B981',
    explanation: 'This will let you receive notifications and password resets from Provon.',
    fallbackReason:
      "You're receiving this email because you recently created a new Provon account or added a new email address. If this wasn't you, please ignore this email.",
  },
  password_reset: {
    actionColor: '#18181b',
    explanation: 'Use this secure link to choose a new password for your Provon account.',
    fallbackReason:
      "You're receiving this email because you requested a password reset for your Provon account. If this wasn't you, please ignore this email.",
  },
  organization_invitation: {
    actionColor: '#18181b',
    explanation: 'Click the button above to join the workspace.',
    fallbackReason:
      "You're receiving this email because someone invited you to join their Provon workspace. If you weren't expecting this invitation, you can safely ignore this email.",
  },
};

function escapeHtml(value: string): string {
  return value.replace(
    /[&<>"']/g,
    (character) =>
      (
        ({
          '&': '&amp;',
          '<': '&lt;',
          '>': '&gt;',
          '"': '&quot;',
          "'": '&#39;',
        }) as const
      )[character as '&' | '<' | '>' | '"' | "'"],
  );
}
