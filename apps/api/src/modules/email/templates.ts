function escapeHtml(value: string) {
  return value.replace(/[&<>"']/g, (character) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    "\"": "&quot;",
    "'": "&#39;",
  })[character] ?? character);
}

export function buildActionEmail(options: {
  greetingName?: string | null;
  instruction: string;
  url: string;
  appName?: string;
  description?: string;
  title?: string;
  logoUrl?: string;
  footer?: string;
  accentColor?: string;
}) {
  const appName = options.appName ?? "Your account";
  const greeting = options.greetingName ? `Hello ${options.greetingName},` : "Hello,";
  const description = options.description ?? "Use the button below to securely continue to your account.";
  const footer = options.footer ?? "If you did not request this email, you can safely ignore it.";
  const title = options.title ?? options.instruction;
  const accentColor = options.accentColor ?? "#111827";
  if (!/^#[0-9a-fA-F]{6}$/.test(accentColor)) throw new Error("Invalid email accent color");
  if (options.logoUrl && new URL(options.logoUrl).protocol !== "https:") throw new Error("Email logo must use HTTPS");
  const text = `${appName}\n\n${greeting}\n\n${description}\n\n${options.instruction}: ${options.url}\n\n${footer}`;
  const url = escapeHtml(options.url);

  return {
    html: `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="color-scheme" content="light"><title>${escapeHtml(title)}</title></head>
<body style="margin:0;padding:0;background-color:#f3f4f6;color:#111827;font-family:Arial,Helvetica,sans-serif;">
  <div style="display:none;max-height:0;overflow:hidden;mso-hide:all;">${escapeHtml(description)}</div>
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background-color:#f3f4f6;">
    <tr><td align="center" style="padding:40px 16px;">
      <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:560px;background-color:#ffffff;border:1px solid #e5e7eb;border-radius:12px;">
        <tr><td style="padding:32px 32px 24px;border-bottom:1px solid #e5e7eb;font-size:22px;font-weight:bold;color:#111827;">${options.logoUrl ? `<img src="${escapeHtml(options.logoUrl)}" alt="${escapeHtml(appName)}" width="56" height="56" style="display:block;margin-bottom:16px;border:0;">` : ""}${escapeHtml(appName)}</td></tr>
        <tr><td style="padding:32px;">
          <h1 style="margin:0 0 24px;font-size:26px;line-height:34px;color:#111827;">${escapeHtml(title)}</h1>
          <p style="margin:0 0 16px;font-size:16px;line-height:26px;color:#374151;">${escapeHtml(greeting)}</p>
          <p style="margin:0 0 28px;font-size:16px;line-height:26px;color:#374151;white-space:pre-line;">${escapeHtml(description)}</p>
          <table role="presentation" cellspacing="0" cellpadding="0"><tr><td bgcolor="${accentColor}" style="border-radius:6px;mso-padding-alt:14px 24px;">
            <a href="${url}" style="display:inline-block;padding:14px 24px;border:1px solid ${accentColor};border-radius:6px;background-color:${accentColor};color:#ffffff;font-size:16px;font-weight:bold;line-height:22px;text-decoration:none;">${escapeHtml(options.instruction)}</a>
          </td></tr></table>
          <p style="margin:28px 0 8px;font-size:13px;line-height:20px;color:#6b7280;">If the button does not work, copy and paste this link into your browser:</p>
          <p style="margin:0;font-size:12px;line-height:20px;word-break:break-all;overflow-wrap:anywhere;"><a href="${url}" style="color:#4b5563;text-decoration:underline;">${url}</a></p>
        </td></tr>
        <tr><td style="padding:24px 32px;border-top:1px solid #e5e7eb;font-size:13px;line-height:20px;color:#6b7280;">${escapeHtml(footer)}</td></tr>
      </table>
    </td></tr>
  </table>
</body>
</html>`,
    text,
  };
}
