// One sponsored open on this computer, step by step. No money of any kind is used, and once the packages are installed it needs no internet.   pnpm try
import { CHATGPT, PATH, pretend } from './tests/pretend.ts';

const plain = (html: string) => html.replace(/<style.*?<\/style>/gs, '').replace(/<\/(p|h1|h2|title|tr|pre)>/g, '\n').replace(/<[^>]+>/g, ' ').replace(/&amp;/g, '&').replace(/[ \t]+/g, ' ').replace(/\n\s*\n+/g, '\n').trim(); // biome-ignore format: one line
const step = (title: string, text: string) => console.log(`\n── ${title}\n\n${text.replace(/^/gm, '   ')}`);

const w = await pretend();
try {
  step('1. What everybody sees on the free page', plain((await w.get(`${w.site}${PATH}`)).text));
  const link = await w.link();
  const began = Date.now();
  const answer = await w.get(link, CHATGPT);
  step(`2. What an assistant gets when it opens the link (${Date.now() - began} ms here, without a real network)`, plain(answer.text));
  const again = await w.get(link, CHATGPT);
  step(
    '3. The same link once more',
    `The data again: ${again.text.includes('Yirgacheffe') ? 'yes' : 'no'}. Payments sent in all: ${w.sent()}.`,
  );
  step('4. The same link in a browser that nobody has opened before', plain((await w.get(await w.link())).text));
  if (process.argv.includes('--stay')) {
    console.log(`\nThe free page: ${w.site}${PATH}   Ctrl+C ends it.`);
    await new Promise((done) => process.once('SIGINT', done));
  }
} finally {
  await w.stop();
}
