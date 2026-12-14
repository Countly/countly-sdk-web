// Tree-shake test (D21): consumer apps built with esbuild and with rollup
// against the built package. An app importing only the core must contain no
// plugin code; an app importing every plugin must contain all of it (the
// control that proves the markers are real).

import { build } from 'esbuild';
import { rollup } from 'rollup';
import { nodeResolve } from '@rollup/plugin-node-resolve';
import { mkdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';

const root = new URL('..', import.meta.url).pathname;
const dir = `${root}test-results/treeshake`;

/** A string literal only that plugin's code contains. */
const MARKERS = {
  sessions: 'begin_session',
  events: 'segmentation',
  consent: 'remote-config',
  views: '[CLY]_view',
  users: '$addToSet',
  serverConfig: '/o/sdk',
  crashes: '_not_os_specific',
  remoteConfig: 'omit_keys',
  clicks: 'pageX',
  scrolls: 'scrollTop',
  links: 'linkClick',
  forms: 'formSubmit',
};
const CORE_MARKER = 'countly-sender';

const apps = {
  'core-only': `import { createCountly } from '@countly/web';
createCountly({ app_key: 'k', url: 'https://x' });`,
  all: `import { createCountly } from '@countly/web';
import { sessions } from '@countly/web/sessions';
import { events } from '@countly/web/events';
import { consent } from '@countly/web/consent';
import { views } from '@countly/web/views';
import { users } from '@countly/web/users';
import { serverConfig } from '@countly/web/server-config';
import { crashes } from '@countly/web/crashes';
import { remoteConfig } from '@countly/web/remote-config';
import { clicks } from '@countly/web/clicks';
import { scrolls } from '@countly/web/scrolls';
import { links } from '@countly/web/links';
import { forms } from '@countly/web/forms';
createCountly({
  app_key: 'k',
  url: 'https://x',
  features: [consent(), serverConfig(), sessions(), events(), views(), users(), crashes(), remoteConfig(), clicks(), scrolls(), links(), forms()],
});`,
};

rmSync(dir, { recursive: true, force: true });
mkdirSync(`${dir}/node_modules/@countly`, { recursive: true });
symlinkSync(root, `${dir}/node_modules/@countly/web`, 'dir');
for (const [name, src] of Object.entries(apps)) writeFileSync(`${dir}/${name}.js`, src);

const bundlers = {
  async esbuild(entry) {
    const out = await build({ entryPoints: [entry], bundle: true, format: 'esm', write: false, absWorkingDir: dir });
    return out.outputFiles[0].text;
  },
  async rollup(entry) {
    const bundle = await rollup({ input: entry, plugins: [nodeResolve()], onwarn: () => {} });
    const { output } = await bundle.generate({ format: 'es' });
    return output[0].code;
  },
};

const failures = [];
for (const [bundler, run] of Object.entries(bundlers)) {
  for (const app of Object.keys(apps)) {
    const code = await run(`${dir}/${app}.js`);
    if (!code.includes(CORE_MARKER)) failures.push(`${bundler}/${app}: the core is missing`);
    for (const [plugin, marker] of Object.entries(MARKERS)) {
      const has = code.includes(marker);
      if (app === 'core-only' && has) failures.push(`${bundler}/${app}: contains ${plugin} code ("${marker}")`);
      if (app === 'all' && !has) failures.push(`${bundler}/${app}: ${plugin} code is missing ("${marker}")`);
    }
    console.log(`${bundler}/${app}: ${code.length} B`);
  }
}

if (failures.length) {
  console.error(failures.join('\n'));
  process.exit(1);
}
console.log('tree-shaking ok: a core-only app ships no plugin code');
