// The driver the harness runs: `node /bot/main.ts` (Node 22).
//
// It reads every case from /input/cases.json — a JSON array of { id, input } —
// answers each case on its own with run() from solve.js, and writes the
// answers, in the cases' order, to /output/answers.json. Outside a container
// the MAKEFUN_INPUT_DIR and MAKEFUN_OUTPUT_DIR environment variables stand
// in for /input and /output.
//
// The V8 flag below is set before solve.js is imported, so all of the
// solver's work runs with incremental marking off, the same condition the
// house baseline runs under.

import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setFlagsFromString } from 'node:v8';

setFlagsFromString('--no-incremental-marking');

/** solve.js, imported by its URL (a .js module carries no types) and typed by its contract. */
const { run } = (await import(new URL('./solve.js', import.meta.url).href)) as {
  run: (input: unknown) => unknown;
};

const inputDir = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const outputDir = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

const cases = JSON.parse(readFileSync(join(inputDir, 'cases.json'), 'utf8')) as {
  id: string;
  input: unknown;
}[];

const answers: unknown[] = new Array(cases.length);
for (let i = 0; i < cases.length; i++) {
  // Each case is answered alone; nothing is carried from one case to the next.
  answers[i] = run(cases[i]!.input);
}
writeFileSync(join(outputDir, 'answers.json'), JSON.stringify(answers));
