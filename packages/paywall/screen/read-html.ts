import type { ReadHtml } from '@axp/core/rows';

const tidy = (s: string | null) => (s ?? '').replace(/\s+/g, ' ').trim();
/** The browser's own reader: it runs nothing and loads nothing. */
export const html: ReadHtml = (body) => {
  const page = new DOMParser().parseFromString(body, 'text/html');
  for (const hidden of page.querySelectorAll('script,style,template,noscript,head')) hidden.remove();
  return {
    rows: [...page.querySelectorAll('tr')].map((r) =>
      [...r.children].filter((c) => /^T[DH]$/.test(c.tagName)).map((c) => tidy(c.textContent)),
    ),
    text: tidy(page.body?.textContent ?? ''),
  };
};
