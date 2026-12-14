# `@countly/web`: modular Countly Web SDK (preview)

A small core plus one ES module per feature; a site ships only what it
imports. Not published; this folder is a proposal next to the current SDK in
`../lib/`, which it does not change.

```ts
import { createCountly } from '@countly/web';
import { consent } from '@countly/web/consent';
import { sessions } from '@countly/web/sessions';
import { events } from '@countly/web/events';
import { views } from '@countly/web/views';

const countly = createCountly({
  app_key: 'YOUR_APP_KEY',
  url: 'https://your.countly.server',
  features: [consent(), sessions(), events(), views({ auto: true })],
});
countly.consent.add(['sessions', 'events', 'views']);
countly.events.add({ key: 'signup', segmentation: { plan: 'pro' } });
```

Entries: `sessions`, `events`, `consent`, `views`, `users`, `server-config`,
`crashes`, `remote-config`, `clicks`, `scrolls`, `links`, `forms`.

## Design

- `design/modular-sdk.md`: the architecture (core, plugin host, interceptor
  chain, multi-tab delivery) and the phase plan.
- `design/phase-2.md`, `design/phase-3.md`: per-phase specs.
- `design/decisions.md`: the decisions log the code and specs cite as `Dnn`.
- `design/reference-map.md`: the current SDK's behaviour, by line of
  `../lib/countly.js` (cited as `:N`).

## Commands

```bash
npm ci
npm test            # typecheck, import rules, unit, build, size budgets, tree-shake, browser
npm run test:e2e    # against a running Countly; see tests/e2e for the env variables
```
