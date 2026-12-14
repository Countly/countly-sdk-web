# Modular SDK, phase 3: design

Extends `modular-sdk.md` (§8 phase 3). Reference citations `:N` are
`lib/countly.js:N`, mapped in `reference-map.md`. Decisions continue from D33
in `decisions.md`.

## 1. Outcome

An integrator can report errors, read values configured on the server
(including A/B test variants), and collect the interaction data behind the
dashboard's click and scroll heatmaps, link clicks and form submissions. Each
feature is enabled by importing one more entry:

```ts
import { crashes } from '@countly/web/crashes';
import { remoteConfig } from '@countly/web/remote-config';
import { clicks } from '@countly/web/clicks';
import { scrolls } from '@countly/web/scrolls';
import { links } from '@countly/web/links';
import { forms } from '@countly/web/forms';

const countly = createCountly({ app_key, url, features: [crashes(), remoteConfig(), clicks(), scrolls()] });
countly.crashes.report(err, { segments: { checkout: 'step2' } });
await countly.remoteConfig.ready;
countly.remoteConfig.get('button_color');
```

**Out of scope:**
- `collect_from_forms` (`:7022`) and `collect_from_facebook` (`:7153`): these turn form or Facebook data into user details, which belongs with `users`.
- Profile picture upload (`:6794`).
- The legacy remote config API `method=fetch_remote_config`.
- Stack-trace limits set by server config (`lbc`, `ltl`, `ltlpt`): D29 keeps core knobs out of server config.
- `_opengl` and `_bat` on crash reports. The first creates a WebGL context during an error, and the second reads a browser API that is being removed.
- Feedback, content and push, which are phase 4.
- **The heatmap overlay (D34). Known gap:** the dashboard draws click and scroll heatmaps by opening the site with a `window.name` hand-off. The site's SDK then loads `/views/heatmap.js`, and that script reads the old SDK's global `Countly` (§2). This SDK defines no such global, so on a site using it the heatmap view cannot draw. The clicks and scrolls are still collected and stored. Closing the gap needs either an SDK entry that defines the members the script reads, or an overlay script that does not depend on the SDK.

### Success criteria

1. **Crashes, automatic.** An uncaught error is sent as a fatal `crash`, and an unhandled promise rejection as a non-fatal one. The report includes the fields listed for `:8241` except `_opengl` and `_bat`. On the local stack it appears in `drill_events` as a `[CLY]_crash` row under the device id.
2. **Crashes, manual.** `crashes.report(err, { fatal?, segments? })` sends one report. `crashes.log(line)` adds a breadcrumb: at most 100 are kept and the oldest is dropped first, they are sent as `_logs` with the next report, then cleared. `beforeSend(report)` can change a report, or drop it by returning null. Stacks are cut to 30 lines of at most 200 characters (`:8199`).
3. **Remote config.** At start and after any device-id change, the SDK fetches `GET /o/sdk?method=rc&oi=1`. The values are stored and shared across tabs, `get(key?)` reads them, and `fetch(keys?)` refetches on demand. `enroll(keys)` sends `method=ab`. Without `remote-config` consent nothing is fetched or enrolled (the reference enrolls without consent, `:6378`; D41) and `get` returns the stored values. On the local stack, a parameter created in the app is returned by `get`.
4. **Clicks.** A click sends `[CLY]_action` `{type:'click', x, y, width, height, view, domain}` (`:6701`), throttled to one per second. On the local stack it lands in `drill_events` as a `[CLY]_action` row, which the heatmap reads from; `/o/actions` itself needs a dashboard token, so the e2e checks the table (D41).
5. **Scrolls.** The furthest scroll depth is sent as `[CLY]_action` `{type:'scroll', y, width, height, view, domain}` when the page is hidden and when the view changes (`:10919`).
6. **Links.** A click on an `<a>` sends a `linkClick` event `{href, text, id, view}` (`:6774`).
7. **Forms.** A submit sends a `formSubmit` event `{id, name, action, method, view}` (`:6946`). Field values are sent only when `values:true` (D37).
8. **Size and tree-shaking.** Each new entry has a size budget, and the core-only fixture still contains no plugin code.

## 2. Current state

- The host gates queued events and requests through the interceptor chain (consent, then server config at order 10). A direct `fetch` such as the server-config request has no gate (`src/plugins/server-config.ts`).
- `views` keeps the current view's path but announces nothing when it changes (`src/plugins/views.ts`).
- Server config applies `eb`/`ew` only to events with feature `events` (`src/plugins/server-config.ts`). The reference applies them to every key that does not start with `[CLY]_` (`:5312`), which includes `linkClick` and `formSubmit`.
- Dev stack, checked 2026-12-14:
  - `GET /o/sdk?method=rc&oi=1` answers `{}` from the API origin with CORS `*`. `method=ab` answers `{"result":"Successfully enrolled in ab tests"}`.
  - Parameters live in `countly_out.remoteconfig_parameters<appId>` (`platform/plugins/remote-config/api/api.js:423`).
  - A `crash` posted to `/i` reaches `drill_events` as `[CLY]_crash` only when it carries `_error` and `_app_version` and the server can work out `_os`. The OS comes from the user agent, either the browser's `User-Agent` header or `metrics._ua` (`platform/plugins/crashes/api/ingestor.js:119`, `platform/api/ingestor/usage.ts:992`). Browsers always send the header.
  - The overlay script is `/views/heatmap.js` on the dashboard origin (`platform/plugins/views/frontend/public/heatmap.js`). It reads a global `Countly`: `app_key`, `url`, `token`, `passed_data`, `getViewUrl()`, and `_internals.{get,set,remove}ValueInStorage('cly_token')`. Both dashboards open it through the `window.name` hand-off (`platform/ui/src/plugins/heatmaps/data/open-overlay.ts`).

## 3. Design

### Host addition

- **`host.allowed(feature): boolean`** runs the request interceptors on an empty probe tagged with `feature` and reports whether it survived. Remote config uses it to gate its own `fetch`, so consent and server config (`tracking:false`) stay the only authority. Nothing is enqueued.
- **`host.live`** says whether the instance is live, so a plugin with a promise of its own (`remoteConfig.ready`) can settle it when `start` will never run (D41).

### Plugins

| Plugin | Public API | Behaviour | Feature |
|---|---|---|---|
| `crashes({ beforeSend?, segments? })` | `report(err, { fatal?, segments? })`, `log(line)` | Installs `error` and `unhandledrejection` listeners on install (D39). Builds the error string as `:8199`, including the message-less `error` event form (`:6174`). Report fields: `_error`, `_nonfatal`, `_javascript`, `_not_os_specific`, `_app_version`, `_resolution`, `_run` (seconds since `createCountly`), `_online`, `_background`, `_view` (pathname), `_logs`, `_custom`. Enqueues `{ crash }`. No client-side de-duplication (D38). | `crashes` |
| `remoteConfig({ auto? })` | `get(key?)`, `fetch(keys?, omit?)`, `enroll(keys)`, `ready: Promise<void>` | `method=rc` only (D35). Sends `app_key`, `device_id`, `av`, `oi=1`, `keys`/`omit_keys`, and `metrics` only when `host.allowed('sessions')`. The result replaces the stored values, or is merged into them when keys were named (`:6347`). Values are stored in plugin storage, so other tabs re-read them. Fetches at start and on `deviceIdChanged`, unless `auto:false` (D36). After a no-merge change the stored values are wiped first (`:4703`). `ready` resolves after the first fetch settles. | `remote-config` |
| `clicks({ root? })` | — | `click` on `root ?? document`, throttled to one per second. `pageX/pageY`, document width and height, `view` = pathname, `domain` unless `track_domains:false`. | `clicks` |
| `scrolls({ root? })` | — | Records the furthest `scrollY` plus the viewport height. Sends on `pageHidden` and on the `viewChanged` signal, then resets. Sends at most once per view. | `scrolls` |
| `links({ root? })` | — | `click` on `root ?? document`, closest `<a>`, event `linkClick`. | `clicks` |
| `forms({ root?, values?, hidden? })` | — | `submit` on `root ?? document`, event `formSubmit`. Field values follow D37. | `forms` |
| `views()` (change) | — | Emits `viewChanged` before tracking each new view. | — |
| `serverConfig()` (change) | — | `eb`/`ew` and the segmentation lists apply to every event key not starting with `[CLY]_`, whatever its feature (`:5312`). | — |

### Critical rules

| Rule | Enforcement point | Check |
|---|---|---|
| No password, card or one-time-code value ever leaves the page | `forms` reads values only when `values:true` (D37), and then through the `:6957` filters | unit: a form with each sensitive field kind, with values on |
| A crash inside the SDK's own error handler does not loop | the listeners ignore errors raised while a report is being built | unit: `beforeSend` throws once, no second report |
| Remote config is never fetched without its consent | `host.allowed('remote-config')` before `fetch` | unit with consent denied |

## 4. Open decisions

1. ~~Heatmap overlay~~: left out, recorded as a known gap (§1), D34.
2. ~~Remote config API~~: `method=rc` with `oi=1`, plus `enroll` (`method=ab`); no legacy `fetch_remote_config`, D35.
3. ~~When remote config fetches~~: at start and after a device-id change; `auto:false` turns it off, D36.
4. ~~Form field values~~: opt-in `forms({ values: true })`, through the reference's filters (password, ever-was-password, sensitive autocomplete and names, card numbers by Luhn, SSN, `cly_user_ignore`, `cly_form_allow`), D37.
5. ~~Repeated crashes~~: every occurrence is sent, no client de-duplication, D38.
6. ~~Crash listeners~~: installed when the plugin is installed, D39.

No decisions are open for phase 3.

## 5. Requirements and their source

| Requirement | Source |
|---|---|
| Phase-3 scope: crashes, remoteConfig, clicks, scrolls, links, forms | spec §8 (D26) |
| Heatmap overlay out of phase 3, kept as a known gap | Davide (D34) |
| Wire shapes, throttles, truncation | reference `:N` |
| A crash needs `_app_version` and a detectable OS | dev stack, §2 |

## 6. Compatibility

- Wire: unchanged `/i` protocol, plus `GET /o/sdk?method=rc|ab` (API origin, CORS `*`).
- The dashboard's heatmap overlay does not work on sites using this SDK (D34).
- Storage: new keys under plugin scopes only.

## 7. Defaults and gates

| Setting | Default |
|---|---|
| `remoteConfig({ auto })` | true (D36) |
| `forms({ values })` | false (D37) |
| `forms({ hidden })` | false |
| crash breadcrumbs | 100 |
| stack trace | 30 lines × 200 characters |
| click throttle | 1 s |

## 8. Test plan

- **Unit:**
  - crashes: error-string forms, truncation, breadcrumbs, `beforeSend`, and the no-loop rule.
  - remote config: replace versus merge, consent gating, wipe and refetch on a no-merge change.
  - clicks: throttle and fields. scrolls: depth, sent once per view, reset on `viewChanged`.
  - links: closest anchor. forms: every filter with values on, and no values with them off.
  - server config: `eb` applies to `linkClick`.
- **Browser:**
  - A thrown error and a rejected promise each produce one report.
  - Remote config is fetched once at start, and another tab reads the stored values.
- **E2E (local stack):**
  - A crash appears in `drill_events` as `[CLY]_crash`.
  - A parameter inserted into `remoteconfig_parameters<appId>` is returned by `get`, and the test removes it in `finally`.
  - A click lands in `drill_events` as `[CLY]_action`.
  - A `linkClick` and a `formSubmit` reach `drill_events`.
- **Size:** budgets for the six new entries and the grown core and `views`, set after the phase at measured size + 10% (D24).
