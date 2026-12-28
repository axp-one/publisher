// Planted faults: does a test notice when a protection is gone? Each run takes one line of the program out, or turns it round, in a copy of this folder,
// and runs one test file there. It has to fail.   pnpm faults [words of a name, or a file]   AT_ONCE=4: so many at the same time.
import { spawn } from 'node:child_process';
import { cpSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { FAULTS, type Fault } from './tests/faults.ts';

const root = import.meta.dirname;
const only = process.argv.slice(2).join(' ');
const todo = FAULTS.filter((f) =>
  f
    .slice(0, 2)
    .concat(f[4])
    .some((x) => x.includes(only)),
);
const total = todo.length;
if (!total) throw new Error(`no fault with "${only}" in its name`);

/** Runs one test file. How many tests failed, and undefined if it broke before any test could. */
async function run(dir: string, test: string): Promise<number | undefined> {
  const child = spawn('npx', ['vitest', 'run', '--bail', '1', test], { cwd: dir, env: { ...process.env, NO_COLOR: '1' } });
  let out = '';
  for (const s of [child.stdout, child.stderr]) s.on('data', (d) => (out += d));
  await new Promise((done) => child.on('close', done));
  const said = /^\s+Tests\s+(?:(\d+) failed)?/m.exec(out);
  return said ? Number(said[1] ?? 0) : undefined;
}
const missed: string[] = [];
async function plant([name, file, from, to, test]: Fault): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), 'planted-'));
  try {
    cpSync(root, dir, { recursive: true, verbatimSymlinks: true, filter: (p) => !['.git', '.pnpm', '.wrangler', 'dist'].includes(basename(p)) });
    symlinkSync(join(root, 'node_modules/.pnpm'), join(dir, 'node_modules/.pnpm')); // large, and only read
    const text = readFileSync(join(dir, file), 'utf8');
    if (!text.includes(from)) throw new Error(`${name}: this line is not in ${file} any more`);
    writeFileSync(join(dir, file), text.replaceAll(from, () => to));
    const failed = (await run(dir, test)) ?? (await run(dir, test)); // one that broke before any test ran proves nothing, and gets a second try
    if (!failed) missed.push(name);
    console.log(`${failed ? 'noticed' : 'MISSED '}  ${name}  (${test})`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
} // biome-ignore format: long lines

// Without a fault every test has to pass. If one fails already, everything below would look noticed.
for (const test of new Set(todo.map((f) => f[4]))) if ((await run(root, test)) !== 0) throw new Error(`${test} fails without a fault`);
await Promise.all(
  Array.from({ length: Number(process.env.AT_ONCE ?? 4) }, async () => {
    for (let f = todo.shift(); f; f = todo.shift()) await plant(f);
  }),
);
console.log(missed.length ? `\n${missed.length} of ${total} missed: ${missed.join(', ')}` : `\nAll ${total} planted faults were noticed.`);
process.exit(missed.length ? 1 : 0);
