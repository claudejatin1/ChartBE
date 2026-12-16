// Rebuild vendor/pinets.mjs (a Node ESM bundle of PineTS) from VelaChart's vendored source.
//   npm i --no-save esbuild acorn acorn-walk astring
//   node scripts/build-pinets.mjs ../VelaChart/vendor/pinets/src
// PineTS is AGPL-3.0 (see vendor/PINETS-LICENSE).
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import * as esbuild from 'esbuild';

const src = resolve(process.argv[2] || '../VelaChart/vendor/pinets/src');
const pick = (b) => [`${b}.ts`, `${b}/index.ts`, b].find((f) => existsSync(f)) ?? b;

await esbuild.build({
  stdin: { contents: `export { PineTS, convertV4ToV5 } from ${JSON.stringify(resolve(src, 'index.ts'))};`, resolveDir: process.cwd(), loader: 'ts' },
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node20',
  outfile: 'vendor/pinets.mjs',
  legalComments: 'inline',
  banner: { js: '// PineTS (https://github.com/LuxAlgo/PineTS) bundled for Node from VelaChart/vendor/pinets by scripts/build-pinets.mjs.\n// SPDX-License-Identifier: AGPL-3.0-only. Copyright (C) LuxAlgo. See vendor/PINETS-LICENSE.' },
  tsconfigRaw: { compilerOptions: { experimentalDecorators: true } },
  plugins: [{ name: 'pinets-alias', setup(b) { b.onResolve({ filter: /^@pinets\// }, (a) => ({ path: pick(resolve(src, a.path.slice(8))) })); } }],
});
console.log('wrote vendor/pinets.mjs');
