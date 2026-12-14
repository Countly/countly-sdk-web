// Builds one ESM file per package entry into dist/, plus declarations.
//   dist/index.js      core (`@countly/web`)
//   dist/<plugin>.js   one per plugin (`@countly/web/<plugin>`)
// Plugins import only types from the core, so each file stands alone.

import { build } from 'esbuild';
import { execFileSync } from 'node:child_process';
import { rmSync } from 'node:fs';

const root = new URL('..', import.meta.url).pathname;
export const entries = {
  index: 'src/index.ts',
  sessions: 'src/plugins/sessions.ts',
  events: 'src/plugins/events.ts',
  consent: 'src/plugins/consent.ts',
  views: 'src/plugins/views.ts',
  users: 'src/plugins/users.ts',
  'server-config': 'src/plugins/server-config.ts',
  crashes: 'src/plugins/crashes.ts',
  'remote-config': 'src/plugins/remote-config.ts',
  clicks: 'src/plugins/clicks.ts',
  scrolls: 'src/plugins/scrolls.ts',
  links: 'src/plugins/links.ts',
  forms: 'src/plugins/forms.ts',
};

rmSync(`${root}dist`, { recursive: true, force: true });

await build({
  entryPoints: Object.fromEntries(Object.entries(entries).map(([k, v]) => [k, `${root}${v}`])),
  outdir: `${root}dist`,
  bundle: true,
  format: 'esm',
  minify: true,
  target: 'es2022',
  legalComments: 'none',
});

execFileSync(
  `${root}node_modules/.bin/tsc`,
  ['-p', `${root}tsconfig.build.json`, '--noEmit', 'false', '--declaration', '--emitDeclarationOnly', '--outDir', `${root}dist/types`],
  { stdio: 'inherit' },
);

console.log('built dist/');
