# Modular SDK, phase 2: design

Extends `modular-sdk.md` (§8 phase 2). Reference citations `:N` are
`lib/countly.js:N`, mapped in `reference-map.md`. Decisions continue from D27
in `decisions.md`.

## 1. Outcome

An integrator can track page views, set user properties, change the device id
(with or without merging the old profile), and let the server's SDK behaviour
settings switch tracking off, each by importing one more entry:

```ts
import { views } from '@countly/web/views';
import { users } from '@countly/web/users';
import { serverConfig } from '@countly/web/server-config';

const countly = createCountly({ app_key, url, features: [consent(), sessions(), views(), users(), serverConfig()] });
countly.views.track('/checkout');
countly.users.details({ name: 'Ada', custom: { plan: 'pro' } });
countly.changeDeviceId('user-42', { merge: true });
```

**Out of scope:** offline mode and the temporary id (`:4435`); UTM capture
(`:3268`); orientation events; remote config, which reuses the same refetch
trigger in phase 3; log gathering and the connection test (`lg`, `ct`).

### Success criteria

1. **Views.** `views.track(name?)` sends a `[CLY]_view` event with `name`, `visit:1`, `view`, `domain`, and `start:1` on the first view of a session. The next view, or leaving the page, sends the previous view's `dur` under the same event `id`. All of it reaches `drill_events` on the local stack.
2. **Users.** `users.details({...})` sends `user_details` with the reference truncation limits. The `custom` operators (`set`, `setOnce`, `increment`, `incrementBy`, `multiply`, `max`, `min`, `push`, `pushUnique`, `pull`, `unset`) are batched and sent by `save()`. The profile on the local stack shows the values.
3. **Device id, merge.** `changeDeviceId(id, { merge: true })` queues one `old_device_id` request stamped with the new id. Requests queued before the change keep the old id. On the local stack the two profiles become one.
4. **Device id, no merge.** `changeDeviceId(id)` sends the old id's pending events and an `end_session` under the old id, then the new id starts with no consent given, and a new session begins once consent allows.
5. **Device id, other tabs.** A second open tab adopts the new id within one storage event, after sending its own pending events under the old id.
6. **Server config.** With `serverConfig()`, the SDK fetches `/o/sdk?method=sc` at start and every 4 h (one tab fetches, all apply). `tracking:false` stops every new request and event; `st`, `vt`, `cet`, `crt` drop their feature; the event and segmentation allow/block lists apply as in `:5363`.
7. **Size and tree-shaking.** Each new entry has a budget; the core-only fixture still contains no plugin code.

## 2. Current state

- The core owns the device id: resolved once at start, stored as `"<t> <id>"` under `cly/<app>/id`, stamped on every request at enqueue (`src/index.ts`, `createCountly`). Nothing can change it after start.
- There is no hook a plugin can use to learn about another plugin's state; plugins see only the host.
- The dev stack answers `/o/sdk?method=sc` from the API origin with `Access-Control-Allow-Origin: *` and `{"v":2,"t":…,"c":{}}` (checked 2026-12-13). The server can now also send `jt`, `lg`, `gzip` beside `c` (`platform/plugins/sdk/api/api.js:140`).
- The ingestor merges on `old_device_id` (`platform/api/ingestor/requestProcessor.ts:503`).

## 3. Design

### Core additions

- **`countly.changeDeviceId(id, { merge? })`** (decision 1). Rejects an empty or identical id.
  - Without merge: fires `deviceIdChanging` (plugins wrap up under the old id), flushes events, then switches.
  - With merge: switches, then enqueues `{ old_device_id }` with feature `''` (no consent check, `:4685`).
  - Writes `cly/<app>/id` as `"0 <id>"`. Requests already queued keep their old id (stamped at enqueue).
  - Fires `deviceIdChanged({ merge })` after the switch.
- **Other tabs** see the `id` storage event, flush their own event buffer under the old id and adopt the new id. They fire no hooks: the shared state (session, consent) was already reset by the changing tab (D33). No hand-over window like `:11370` is needed: each tab's queue is already stamped.
- **Host hooks:** `on('deviceIdChanging' | 'deviceIdChanged', fn)`. A `deviceIdChanging` handler may return a promise; the switch waits for it, so a session's end, taken under the cross-tab lock, still goes out under the old id.
- **Plugin signals:** `host.emit(name)` / `host.on(name, fn)` for plugin-defined signals (`sessionBegan`). A plugin never imports another; an absent emitter simply never fires.
- **Host also gains** `deviceId()` (server config sends it) and `exclusive` accepting an async function.

### Plugins

| Plugin | Public API | Behaviour | Feature |
|---|---|---|---|
| `views({ auto? })` | `track(name?, segments?)` | Builds `[CLY]_view` as `:6533`. `start:1` when no tab showed a view for `visit_timeout` (30 min, the session cookie window), or on the first view after `sessionBegan` (D33). The server stores the duration as a `[CLY]_view_update` row. Duration: on the next view, on `pageHidden`, on `deviceIdChanging`; the timer restarts when the page is visible again. `auto` (decision 3). | `views` |
| `users()` | `details(u)`, `set`, `setOnce`, `increment`, `incrementBy`, `multiply`, `max`, `min`, `push`, `pushUnique`, `pull`, `unset`, `save()` | `details` flushes events first, then enqueues `user_details` (`:5853`). Operators accumulate as `:5906`; `save()` sends them. Pending operators are saved on `pageHidden` and `deviceIdChanging`. | `users` |
| `serverConfig()` | `get()` | Fetches `/o/sdk?method=sc` with `fetch` at start when the stored copy is older than `scui` (min 4 h), under `exclusive('sc')` so one tab fetches. Stores `c` in plugin storage; other tabs re-read on use. Interceptor at order 10 applies the keys in D29. Refetches right after any `deviceIdChanged`, merge included (D33). Sends `method`, `app_key`, `device_id`, `av`. | (none) |
| `sessions()` (change) | — | `deviceIdChanging` without merge: `end()`. `deviceIdChanged` without merge: begin again if `auto`. Emits `sessionBegan`. | `sessions` |
| `consent()` (change) | — | `deviceIdChanged` without merge: clear all consents locally, no request (`:4662`, decision 4). | (none) |

### Critical rules

| Rule | Enforcement point | Check |
|---|---|---|
| A request is stamped with the id current at enqueue | `Delivery.enqueue` reads base params at call time | unit: queue, change id, assert old id on the earlier request |
| A no-merge change never sends the old user's data under the new id | `deviceIdChanging` fires and events flush before the switch | unit: pending event + change → event carries old id |
| Server config can only remove, never add | its interceptor returns the input, a filtered copy, or `null` | unit: every key against a fixed event |
| The `old_device_id` request is not dropped by consent | feature `''` is always allowed by the consent interceptor | unit with consent denied |

## 4. Open decisions

1. ~~Where device-id change lives~~: core method `countly.changeDeviceId`, D28.
2. ~~Server-config keys~~: only what the interceptor can enforce; `cr` and the core knobs ignored, D29.
3. ~~Automatic view tracking~~: opt-in `views({ auto: true })`, D30.
4. ~~Consent after a no-merge change~~: cleared locally, no request, D31.

No decisions are open for phase 2.

## 5. Requirements and their source

| Requirement | Source |
|---|---|
| Phase-2 scope: views, users, server config, device-id change | spec §8 (D26) |
| Wire shapes and gates | reference `:N` |
| Offline mode, UTM out of phase 2 | assumed |

## 6. Compatibility

- Wire: unchanged `/i` protocol plus `GET /o/sdk?method=sc` (API origin, CORS `*`).
- Storage: new keys under plugin scopes only; `id` format unchanged.

## 7. Defaults and gates

| Setting | Default |
|---|---|
| `views({ auto })` | false (D30) |
| server config refresh | 4 h, `scui` lower bound 4 |
| server config before first fetch | nothing applied (everything allowed) |

## 8. Test plan

- **Unit:** device-id change with and without merge (stamping, hook order, consent cleared); views start/duration/id; users operator accumulation and truncation; server config per key, with the order-10 interceptor after consent.
- **Browser:** two tabs, change id in one, the other adopts; view duration on hide; server config fetched once across two tabs.
- **E2E (local stack):** a view and its duration in `drill_events`; user properties on the profile; a merge joins two profiles; `tracking:false` set on the app stops new rows.
- **Size:** budgets for `views`, `users`, `server-config` and the grown core, fixed after the phase at measured + 10% (D24).
