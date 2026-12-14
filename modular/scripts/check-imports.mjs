// A plugin may only `import type`. A runtime import of the core or of another
// plugin would make importing that plugin pull the other code into the bundle
// (design/modular-sdk.md §3, critical rules). The core imports no plugin.

import { readdirSync, readFileSync } from 'node:fs';

const root = new URL('..', import.meta.url).pathname;
const runtimeImport = /^\s*(import|export)\s+(?!type\s)[^;]*?\bfrom\s+['"]([^'"]+)['"]/gm;
const problems = [];

for (const file of readdirSync(`${root}src/plugins`)) {
  const src = readFileSync(`${root}src/plugins/${file}`, 'utf8');
  for (const m of src.matchAll(runtimeImport)) problems.push(`src/plugins/${file}: runtime import of ${m[2]}`);
}

for (const file of ['src/index.ts', ...readdirSync(`${root}src/core`).map((f) => `src/core/${f}`)]) {
  const src = readFileSync(`${root}${file}`, 'utf8');
  if (/from\s+['"][^'"]*plugins\//.test(src)) problems.push(`${file}: the core imports a plugin`);
}

if (problems.length) {
  console.error(problems.join('\n'));
  process.exit(1);
}
console.log('imports ok: plugins import only types, the core imports no plugin');
