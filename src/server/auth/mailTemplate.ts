/**
 * The one layout for RESTORA account email (password reset, address
 * verification, security notices): a plain-text part and a matching HTML part
 * with the RESTORA header, an optional button and an optional code block.
 *
 * Inline styles and tables only (mail clients drop <style> and scripts), no
 * remote images or fonts (nothing is fetched when the message is opened, so
 * opening it tells nobody anything), and every value is HTML-escaped.
 */
export type BrandedEmail = {
  /** The heading inside the message (the subject line is separate). */
  title: string;
  /** Paragraphs, in order. */
  lines: string[];
  /** The main action: a button in HTML, a bare URL in text. */
  action?: { label: string; url: string };
  /** A value the person may have to type or paste (a reset code), with its caption. */
  code?: { label: string; value: string };
  /** Small print under the body. */
  footer?: string[];
};

const BRAND = "RESTORA";
const TAGLINE = "The Operating System for Restaurants";

export function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]!));
}

export function brandedEmail(m: BrandedEmail): { text: string; html: string } {
  const footer = m.footer ?? [];
  const text = [
    m.title,
    "",
    ...m.lines.flatMap((l) => [l, ""]),
    ...(m.action ? [`${m.action.label}:`, m.action.url, ""] : []),
    ...(m.code ? [`${m.code.label}:`, m.code.value, ""] : []),
    ...footer,
    ...(footer.length ? [""] : []),
    `${BRAND} — ${TAGLINE}`,
  ].join("\n");

  const p = (l: string, style = "margin:0 0 14px;font-size:15px;line-height:22px;color:#33302a;") => `<p style="${style}">${escapeHtml(l)}</p>`;
  const action = m.action
    ? `<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:8px 0 18px;"><tr><td style="border-radius:8px;background:#b4532a;">` +
      `<a href="${escapeHtml(m.action.url)}" style="display:inline-block;padding:12px 22px;font-size:15px;font-weight:600;color:#ffffff;text-decoration:none;">${escapeHtml(m.action.label)}</a></td></tr></table>` +
      p("If the button does not work, copy this address into your browser:", "margin:0 0 6px;font-size:13px;line-height:19px;color:#6b665c;") +
      `<p style="margin:0 0 18px;font-size:13px;line-height:19px;word-break:break-all;"><a href="${escapeHtml(m.action.url)}" style="color:#b4532a;">${escapeHtml(m.action.url)}</a></p>`
    : "";
  const code = m.code
    ? p(`${m.code.label}:`, "margin:0 0 6px;font-size:13px;line-height:19px;color:#6b665c;") +
      `<p style="margin:0 0 18px;padding:12px 14px;border:1px solid #e4dccb;border-radius:8px;background:#faf6ec;font-family:Consolas,Menlo,monospace;font-size:14px;line-height:20px;word-break:break-all;color:#33302a;">${escapeHtml(m.code.value)}</p>`
    : "";
  const html =
    `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escapeHtml(m.title)}</title></head>` +
    `<body style="margin:0;padding:0;background:#f6f0e4;font-family:Segoe UI,Helvetica,Arial,sans-serif;">` +
    `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background:#f6f0e4;"><tr><td align="center" style="padding:28px 12px;">` +
    `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width:560px;background:#ffffff;border:1px solid #e4dccb;border-radius:12px;">` +
    `<tr><td style="padding:22px 28px;border-bottom:1px solid #e4dccb;"><span style="font-size:20px;font-weight:700;letter-spacing:2px;color:#b4532a;">${BRAND}</span>` +
    `<span style="display:block;margin-top:2px;font-size:12px;color:#6b665c;">${TAGLINE}</span></td></tr>` +
    `<tr><td style="padding:26px 28px 10px;"><h1 style="margin:0 0 16px;font-size:20px;line-height:26px;color:#1f1c17;">${escapeHtml(m.title)}</h1>` +
    m.lines.map((l) => p(l)).join("") + action + code + `</td></tr>` +
    `<tr><td style="padding:14px 28px 22px;border-top:1px solid #e4dccb;">` +
    footer.map((l) => p(l, "margin:0 0 8px;font-size:12px;line-height:18px;color:#6b665c;")).join("") +
    `<p style="margin:0;font-size:12px;line-height:18px;color:#6b665c;">${BRAND} — ${TAGLINE}</p></td></tr>` +
    `</table></td></tr></table></body></html>`;
  return { text, html };
}

/** Times in account email: UTC, readable, unambiguous ("12 Nov 2026, 14:05 UTC"). */
export function mailTime(at: Date): string {
  const d = at.toISOString();
  const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  return `${Number(d.slice(8, 10))} ${months[Number(d.slice(5, 7)) - 1]} ${d.slice(0, 4)}, ${d.slice(11, 16)} UTC`;
}
