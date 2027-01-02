/** Lets a calendar program add, move or remove a meeting. */
export interface CalendarFile {
  method: 'REQUEST' | 'CANCEL';
  content: string;
}

/** What an email says, without how it looks. Every text may come from a person. */
export interface Letter {
  subject: string;
  /** One paragraph each. */
  lines: string[];
  action?: { label: string; url: string };
  calendar?: CalendarFile;
}

const ESCAPES: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
};
const escape = (text: string) => text.replace(/[&<>"']/g, (char) => ESCAPES[char]!);

const FOOTER = 'Email tự động từ MeetDibs, vui lòng không trả lời.';

/** The same content twice: some programs show only the plain text. */
export function renderLetter({ subject, lines, action }: Letter) {
  const text = [...lines, ...(action ? [`${action.label}: ${action.url}`] : []), FOOTER].join(
    '\n\n',
  );
  const paragraphs = lines
    .map((line) => `<p style="margin:0 0 12px">${escape(line).replaceAll('\n', '<br>')}</p>`)
    .join('');
  const button = action
    ? `<p style="margin:20px 0"><a href="${escape(action.url)}" style="display:inline-block;padding:12px 20px;border-radius:8px;background:#1f2937;color:#ffffff;text-decoration:none">${escape(action.label)}</a></p>`
    : '';
  const html = `<!doctype html><html lang="vi"><head><meta charset="utf-8"><title>${escape(subject)}</title></head><body style="margin:0;padding:24px;font:16px/1.5 system-ui,sans-serif;color:#1f2937"><div style="max-width:560px;margin:0 auto">${paragraphs}${button}<p style="margin:24px 0 0;font-size:13px;color:#6b7280">${FOOTER}</p></div></body></html>`;
  return { subject, text, html };
}
