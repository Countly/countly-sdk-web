# Countly Web SDK, modular (TypeScript): design

Behavioural reference: `countly-sdk-web` v26.8.1, mapped in `reference-map.md`
(citations `:N` = `lib/countly.js:N`, i.e. `../../lib/countly.js` at 26.8.1). Supersedes
the Rust/wasm design (D12, D19). Decisions are logged in `decisions.md`.

## 1. Outcome

An integrator installs `@countly/web`, imports only the features they use, and
ships only that code:

```ts
import { createCountly } from '@countly/web';
import { sessions } from '@countly/web/sessions';
import { events } from '@countly/web/events';

const countly = createCountly({ app_key, url, features: [sessions(), events()] });
countly.events.add({ key: 'purchase', count: 1, sum: 9.99 });
```

A feature that is not imported is not in the bundle, and the server cannot turn
it on (D15).

**Out of scope:**
- the legacy `Countly` global and `Countly.q` (D1);
- CDN prebuilt bundles (open);
- every plugin beyond slice 1 (§8).

### Success criteria (slice 1)

1. **Tree-shaking.** A fixture app that imports only `@countly/web`, built with esbuild and with rollup, contains no code from `sessions`, `events` or `consent`. CI checks this (D21).
2. **Size budgets.** Every entry stays under its brotli budget (§7), checked in CI (D21).
3. **Sessions.** With `sessions()`:
   - opening the page sends `begin_session` with `metrics`;
   - staying sends a `session_duration` every `session_update`;
   - leaving the page sends the duration, while the session cookie keeps the session alive across a reload.
4. **Events.** With `events()`, custom events with `count`, `sum`, `dur` and segmentation reach `drill_events` on the local stack.
5. **Consent.** With `consent()`:
   - Before `add('events')`, events are dropped by the interceptor chain and never queued.
   - After it, they flow.
   - A `consent=` snapshot request is queued, debounced 1 s (`:4014`).
6. **Dependencies.** A plugin whose `requires` is not satisfied logs one error at `createCountly` and is not started, and the others run (D18).
7. **Delivery** keeps slice 1's behaviour (D5, D6):
   - persisted and FIFO, surviving a reload;
   - 4xx dropped, 5xx and network errors retried with backoff;
   - one sender across tabs, at-least-once delivery.
8. **Safety.** On the server or below the browser floor, the instance is inert: no exception reaches the page (D3, D8).

## 2. Current state

- The reference SDK is one 12,227-line class closure, so nothing tree-shakes. Its sizes and feature split are in §11 of `reference-map.md`.
- Consent, sessions and server config are woven through it (gate map, `reference-map.md` §6).
- Slice 1 (`websdk/`) proved the queue, multi-tab and retry design. That design moves here as TypeScript. The Rust core and the effects boundary are dropped.

## 3. Design

### Core (D16)

`createCountly(config)` contains only what cannot be disabled:

- **Device id**: stored, then config, then a generated UUIDv4.
- **Storage**: localStorage, namespaced `cly/<app_key>/`.
- **Request queue**:
  - per-tab queue keys;
  - a Web Locks sender, the same as slice 1 (D6);
  - base params stamped at enqueue;
  - the retry policy from D5.
- **Event batching pipeline**: `addEvent` writes to a buffer, flushed into an `events=[…]` request every 500 ms or at 100 events.
- **Interceptor chain** (D17).
- **Plugin host**: ordering, `requires`, lifecycle.

The core has no public custom-events API. `countly.events` exists only when
`events()` is installed.

### Plugin contract

```ts
interface Plugin<Api = void> {
  name: string;                    // also the key on the instance: countly.<name>
  requires?: string[];             // D18
  setup(host: Host): Api;          // returns the plugin's public API
}

interface Host {
  config: Readonly<CoreConfig>;
  storage: PluginStorage;                                    // scoped to cly/<app>/<plugin>/
  enqueue(params: Params, feature: Feature): boolean;       // through the chain; false = dropped
  addEvent(e: CountlyEvent, feature: Feature): boolean;     // through the chain; false = dropped
  flush(): void;                                             // batch pending events ahead of the next request
  intercept(i: Interceptor, order: number): void;           // D17
  on(hook: 'start' | 'pageHidden', fn: () => void): void;   // DOM work goes in 'start', never in setup
  exclusive(name: string, fn: () => void): Promise<void>;   // cross-tab lock for this app
  now(): number;
  log: Logger;
}

type Verdict<T> = T | null;       // a value passes (possibly modified); null drops
interface Interceptor {
  event?(e: CountlyEvent, ctx: { feature: Feature }): Verdict<CountlyEvent>;
  request?(p: Params, ctx: { feature: Feature }): Verdict<Params>;
}
```

- A plugin's own settings are arguments of its factory (`sessions({ session_update: 10 })`), not a config slice on the host. Unused settings then ship only with the plugin that reads them.
- `deviceIdChanged` is deferred to phase 2, together with the device-id change API that would fire it.
- Every `enqueue` and `addEvent` carries the `feature` it belongs to. Consent
  filters on it, using the reference's gate map (`reference-map.md` §6).
- The core fixes the order: consent (0), server config (10, a later slice),
  then plugin interceptors in config order.
- Plugins import only types from `@countly/web`. A runtime import of another
  plugin is a lint error, so core and plugins can't reach into each other.

### Slice-1 plugins (D22)

| Plugin | Public API | Behaviour | Feature |
|---|---|---|---|
| `sessions()` | `begin()`, `end()` | Auto-tracking as in `:4443`. Visibility, focus and inactivity pause time. The cookie window keeps a session alive across reloads (`:4538`). One session is shared by all tabs: an active tab accounts time under a cross-tab lock, so two windows never count the same second. Leaving the page reports pending duration. | `sessions` |
| `events()` | `add(e)`, `start(key)`, `end(key, e?)` | Validates and truncates segmentation (limits in `:458`), then calls `host.addEvent`. | `events` |
| `consent()` | `add(f)`, `remove(f)`, `has(f)` | An interceptor at order 0 that drops anything whose feature isn't opted in. State is persisted. A change queues a debounced `consent=` snapshot. | (none) |

### Critical rules

| Rule | Enforcement point | Check |
|---|---|---|
| An unimported plugin ships no code | `sideEffects: false`, one subpath per plugin, no barrel re-export, core never imports a plugin | tree-shake fixture test (D21) |
| No event or request bypasses consent | `enqueue`/`addEvent` are the only write paths, and both run the chain | unit test: every host write path with consent denied |
| One sender across tabs | Web Locks holder only | two-page browser test (ported from slice 1) |
| Errors never reach the page | the core wraps every public method and plugin `setup` | facade test: a plugin that throws in `setup` |

## 4. Open decisions

1. ~~Consent required by presence~~: decided, D23. Installing `consent()` means consent is required.
2. ~~Budget numbers~~: decided, D24. They are fixed after slice 1 at measured size + 10%, and the CI check only reports until then.
3. ~~Repository~~: decided, D25. It goes in `websdk/` on branch `modular`.

No decisions are open for slice 1. CDN bundles are deferred.

## 5. Requirements and their source

| Requirement | Source |
|---|---|
| Import only what you need; disabled code isn't loaded | Davide (D13) |
| Plugins listed in config, chosen at build time only | D14, D15 |
| Minimal core | D16 |
| Interceptor-chain gate | D17 |
| Declared dependencies | D18 |
| One package with subpath exports | D20 |
| Budgets and a tree-shake test in CI | D21 |
| Delivery semantics from slice 1 | D5, D6 |
| `sdk_name` `javascript_modular` | assumed |

## 6. Compatibility

- Wire: new SDK → current `/i`, unchanged protocol. Checked by an e2e on the local stack.
- Storage: no migration from the legacy SDK's keys (D1). The legacy and new SDKs on one page are unsupported.

## 7. Defaults and gates

| Setting | Default |
|---|---|
| `url`, `app_key` | required; missing → inert + log |
| `features` | `[]`: core only, nothing user-visible is tracked |
| `queue_size` | 1000 |
| `session_update` (sessions slice) | 60 s |
| `use_session_cookie` / `session_cookie_timeout` | true / 30 min |
| consent state | all opted out (when `consent()` is installed) |
| Budgets, brotli | core 4,755; sessions 1,139; events 583; consent 546 (slice 1 measured + 10%, D24) |

## 8. Phases

1. **Slice 1:** core + `sessions`, `events`, `consent` + the CI size guard.
2. `views`, `users` (user details), `serverConfig` (an interceptor at order 10), device-id change.
3. `crashes`, `remoteConfig`, `clicks`, `scrolls`, `links`, `forms`.
4. `feedback`, `content`, `push`, log gathering; CDN bundles (open).

Each phase is a set of new subpaths. Existing entries don't change.

## 9. Test plan

- **Unit (vitest, Node):**
  - host: ordering, `requires`, a throwing `setup`;
  - interceptor chain: pass, modify, drop, ordering;
  - queue policy per outcome;
  - each plugin against a fake host.
- **Browser (Playwright `facade` project):**
  - buffering and replay;
  - two-tab leader hand-off;
  - inert mode.
- **E2E:** a page with all three plugins sends to the local stack (`countly-up --with-ingestor`). Assert `drill_events` rows, and that no events arrive before consent.
- **Size:** per-entry brotli budgets, plus the esbuild and rollup fixtures grepped for plugin markers.

## 10. Operator impact

None. Client library only.
