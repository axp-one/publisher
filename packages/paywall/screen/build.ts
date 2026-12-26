// Puts the page's program and look into src/screen.gen.ts, as text that the Worker sends. Run after each change in this folder: node screen/build.ts

import { readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';

const here = import.meta.dirname;
// wrangler brings it along, so this is nobody new.
const { build } = createRequire(createRequire(import.meta.url).resolve('wrangler/package.json'))('esbuild') as {
  build(o: object): Promise<{ outputFiles: { text: string }[] }>;
};
export async function screen(): Promise<string> {
  const made = await build({
    entryPoints: [join(here, 'app.ts')], bundle: true, write: false, format: 'esm', target: 'es2022', charset: 'utf8', legalComments: 'none', treeShaking: true,
  }); // biome-ignore format: one list
  const text = (s: string) => JSON.stringify(s);
  // Not made smaller: whoever installs it can read it.
  return `// Made by screen/build.ts from the files in screen/. Do not edit.\nexport const SCREEN_JS = ${text(made.outputFiles[0]?.text ?? '')};\nexport const SCREEN_CSS = ${text(readFileSync(join(here, 'style.css'), 'utf8'))};\n`;
}
if (import.meta.main) writeFileSync(join(here, '../src/screen.gen.ts'), await screen());
