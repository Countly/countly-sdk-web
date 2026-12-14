# Countly Web SDK 26.8.1 — reference map for the Rust/wasm rewrite

Source: `reference/countly-sdk-web` (`lib/countly.js` 12,227 lines, `lib/countly.d.ts` 751, `lib/countly_sw.js` 1,197).
Citation convention: a bare number or `:N` means `lib/countly.js:N`; `d.ts:N` = `lib/countly.d.ts:N`; `sw:N` = `lib/countly_sw.js:N`.
Constants: `SDK_NAME="javascript_native_web"`, `SDK_VERSION="26.8.1"` (564-565). Defaults `configurationDefaultValues` (458-472): BEAT_INTERVAL 500ms, QUEUE_SIZE 1000, FAIL_TIMEOUT_AMOUNT 60s, SESSION_UPDATE 60s, MAX_EVENT_BATCH 100, SESSION_COOKIE_TIMEOUT 30min.

Contents: 1 Public API & config · 2 Wire protocol · 3 Queues · 4 Storage · 5 Device ID · 6 Consent · 7 Sessions · 8 Browser APIs · 9 Limits · 10 Tests · 11 Size · Appendix: quirks/bugs.

## 1. Public API surface

### 1.1 Init configuration, URL inputs, statics
#### `getConfig(key, ob, override)` semantics (:694-703)
- If `ob` is non-empty (`Object.keys(ob).length`): return `ob[key]` if `!== undefined`, else `override`. **Globals (`Countly.<key>`) are NOT consulted.**
- If `ob` is empty/falsy: return `Countly[key]` if defined, else `override`.
- Consequence: the "async snippet" style (`Countly.app_key=…; Countly.init()`) works because `Countly.init` passes `{}` (:12035). Mixing (e.g. `Countly.onload=[fn]` + `init({app_key…})`) silently drops the globals.
- Values are taken as-is: no type validation/coercion (except `device_id` number → string :3302-3305, `content_zone_timer_interval` clamp, `disable_*` booleans negated/`!!`).

#### Read in the constructor, before `_initialize` (:11928-11985)
| option | default | effect | line |
|---|---|---|---|
| `queue_size` | 1000 | max request queue length (`_SCSizeReqQueue`); server key `rqs` overrides | :11929 |
| `max_events` | 100 | event batch size per request (`_SCSizeEventBatch`); server `eqs` | :11930 |
| `session_update` | 60 (s) | session_duration extension interval (`_SCIntervalSessionUpdate`); server `sui` | :11931 |
| `content_zone_timer_interval` | 30 (s) | content poll interval; `max(v,15)*1000` ms; server `czi` (>14) | :11932 |
| `require_consent` | false | `_SCEnableConsentRequired`; server `cr` | :11942 |
| `max_key_length` | 128 | `_SCLimitKeyLength`; server `lkl` | :11943 |
| `max_value_size` | 256 | `_SCLimitValueSize`; server `lvs` | :11944 |
| `max_segmentation_values` | 100 | `_SCLimitSegmentationValues`; server `lsv` | :11945 |
| `max_breadcrumb_count` | 100 | `_SCLimitBreadcrumbCount`; server `lbc` | :11946 |
| `max_stack_trace_lines_per_thread` | 30 | `_SCLimitStackTraceLinesPerThread`; server `ltlpt` | :11947 |
| `max_stack_trace_line_length` | 200 | `_SCLimitStackTraceLineLength`; server `ltl` | :11948 |
| `disable_backoff_mechanism` | false | `_SCBackoffMechanismEnabled = !v`; server `bom` | :11949 |
| `disable_health_check` | false | `_disableHealthCheck = !!v` | :11950 |
| `fake_request_handler` | null | test: replaces network transport (also `_internals.setFakeRequestHandler`) | :11973, :11734 |
| `app_key` | null | instance key; storage key prefix | :11979 |
| `url` | "" | server base URL, trailing `/` stripped once; `""` ⇒ `ignore_visitor=true` + ERROR | :11980, :3008-3011 |
| `serialize` | `Countly.serialize` | storage serializer | :11981 |
| `deserialize` | `Countly.deserialize` | storage deserializer | :11982 |
| `disable_sdk_behavior_settings_updates` | false | `_isSCDisabled`: skip server-config fetch (stored/`behavior_settings` still applied) | :11983, :2696 |
| `test_mode_time` | 0 | test: if truthy, overrides every request's `timestamp` in `_prepareRequest` | :11985, :9061-9063 |

Hardcoded constructor defaults that have NO init option: `_SCInterval`=4 h (:11933), all `_SCTracking*`=true (:11934-11939), `_SCEnableContent`=false (:11940), `_SCEnableRefreshContentZone`=true (:11941), backoff `bom_at`=10 s, `bom_rqp`=0.5, `bom_ra`=24 h, `bom_d`=60 s (:11951-11954), `dort`=0 (:11955), all allow/block lists empty (:11956-11964), `_requestTimeoutDuration`=30000 ms (:11967), `_contentEndPoint`="/o/sdk/content" (:11919), `_apiPath`="/i", `_readPath`="/o/sdk" (:11870-11871).

#### Read in `_initialize` (:2919-3396)
| option | default | effect | line |
|---|---|---|---|
| `ignore_referrers` | [] | referrers to drop; non-array → [] | :2920, :3005 |
| `track_form_values` | true | false ⇒ form submits recorded without values | :2921 |
| `fail_timeout` | 60 (s) | pause after failed request | :2922 |
| `inactivity_time` | 20 (min) | inactivity before session considered idle | :2923 |
| `use_session_cookie` | true | session continuity across page loads via `cly_session` | :2924 |
| `session_cookie_timeout` | 30 (min) | session cookie expiry | :2925 |
| `offline_mode` | false | start in offline (temp id `[CLY]_temp_id`) mode, see device-id order below | :2926 |
| `sdk_name` | "javascript_native_web" | override `sdk_name` param | :2927 |
| `sdk_version` | "26.8.1" | override `sdk_version` param | :2928 |
| `interval` | 500 (ms) | heartbeat tick (`_beatInterval`) | :2929 |
| `getViewName` | `Countly.getViewName` | fn → view name | :2930 |
| `getViewUrl` | `Countly.getViewUrl` | fn → view url | :2931 |
| `getSearchQuery` | `Countly.getSearchQuery` | fn → `location.search`, parsed for URL params at init | :2932, :3269 |
| `namespace` | "" | storage key prefix `<ns>/<app_key>/<key>` | :2934, :11047-11051 |
| `clear_stored_id` | false | flush events with old id, then delete `cly_id`,`cly_id_type`,`cly_session` | :2935, :3104-3130 |
| `onload` | [] | callbacks `fn(instance)` run once by `_notifyLoaders` (constructor end + each heartbeat) | :2936, :8954-8964 |
| `utm` | `{source,medium,campaign,term,content: true}` | filter of `utm_*` URL params stored as user props | :2937-2943 |
| `ignore_prefetch` | true | `visibilityState==="prerender"` ⇒ ignore visitor | :2944, :8305 |
| `rc_automatic_optin_for_ab` | true | RC auto A/B opt-in; if false and `use_explicit_rc_api` false ⇒ forces explicit API | :2945, :3001-3004 |
| `use_explicit_rc_api` | true | new vs legacy RC API | :2946 |
| `debug` | false | console logging (`_log` prints when `this.debug`) | :2947, :10086 |
| `test_mode` | false | request queue never sent (heartbeat, sendNextRightAway, mustWaitForQueue bypass) | :2948, :9521, :9637, :11482 |
| `test_mode_eq` | false | event queue never flushed to request queue | :2949, :9470, :11335, :11437 |
| `metrics` | {} | metric overrides merged into `metrics` (`_ua` also used as UA) | :2950, :9855, :9909 |
| `headers` | {} | extra HTTP headers on every request (and Tier-1 CT probes) | :2951, :10577, :1869 |
| `app_version` | "0.0" | `av` / `_app_version` | :2952 |
| `country_code` | null | location param (needs `location` consent + `lt`) | :2953, :9047-9056 |
| `city` | null | idem | :2954 |
| `ip_address` | null | idem (sent if `!== null`) | :2955, :9054 |
| `ignore_bots` | true | UA bot regex ⇒ ignore visitor | :2956, :8309 |
| `force_post` | true | POST always; else GET unless body ≥2000 chars | :2957, :10558 |
| `remote_config` | false | true/fn ⇒ `fetch_remote_config(cb)` 1 ms after construct | :2958, :12011-12013 |
| `ignore_visitor` | false | do not track at all; `_initialize` returns early (no device id, no SC fetch) | :2959, :3066-3075 |
| `track_domains` | true (browser) / undefined (worker) | add `domain` segment to views/clicks | :2960, :6592, :6711 |
| `storage` | "default" | `"default"`\|`"localstorage"`\|`"cookie"`\|`"none"`\|custom `{getItem,setItem,removeItem}` object; `"cookie"` ⇒ `_lsSupport=false` | :2961-2964, :11041-11075 |
| `enable_orientation_tracking` | true (browser) | `[CLY]_orientation` on session start | :2965, :4519 |
| `heatmap_whitelist` | [] | origins allowed to load heatmap.js via `passed_data` (url always appended) | :2966, :3047-3063 |
| `content_whitelist` | [] | origins accepted for content iframe postMessage (url appended, trailing `/` stripped) | :2967, :3032-3038, :8743 |
| `global_content_segmentation` | null | applied via `_setGlobalContentSegmentation` | :2968-2971 |
| `content_theme` | null | applied via `_setContentTheme` | :2972-2975 |
| `salt` | null | SHA-256 `checksum256` param | :2976, :10556 |
| `push_vapid_public_key` | null | web push | :2977 |
| `push_service_worker_path` | "/countly_sw.js" | web push | :2978 |
| `push_service_worker_scope` | null (= `countly-push/` next to worker) | web push | :2980, :562 |
| `push_service_worker_registration` | null | supplied SW registration | :2981 |
| `push_auto_register` | true | web push | :2982 |
| `push_subscribe_timeout` | 30000 ms | web push | :2983, :557 |
| `push_notification_listener` | null | fn only, else null | :2984-2985 |
| `crash_filter_callback` | null | crash filter | :2994 |
| `behavior_settings` | {} | initial server config `{c:{…}}`, used ONLY if storage has no `cly_config`, then persisted as `cly_config` | :2995-3000 |
| `device_id` | undefined | developer id (number → string); see priority | :3301-3305 |

#### URL / window inputs at init
| input | effect | line |
|---|---|---|
| `?cly_id=v` | stored as `cly_cmp_id` (campaign id) | :3289-3290 |
| `?cly_uid=v` | stored as `cly_cmp_uid` | :3291-3292 |
| `?cly_device_id=v` | device id, type URL_PROVIDED (3) | :3293-3294, :3320-3325 |
| `?utm_<tag>=v` | if `utm[tag]` truthy: `userData.set("utm_"+tag)`; other configured tags `unset`; `userData.save()`; also `_freshUTMTags` | :3295-3298, :3380-3393 |
| query parse | split `&`, first `=`, `decodeURIComponent` per part with raw fallback; `+` NOT converted to space | :3272-3288 |
| `window.name` starting `"cly:"` | JSON → `passed_data` | :3018-3023 |
| `location.hash` starting `"this.#cly:"` | JSON → `passed_data` — **babel-mangled literal (should be `#cly:`), so hash path is dead** | :3024-3029 |
| `passed_data {token,purpose,url,app_key?}` | if app_key matches (or absent and instance is global): store token (`cly_old_token` dedupe); `purpose==="heatmap"` & url whitelisted ⇒ `ignore_visitor=true`, show loader, load `<url>/views/heatmap.js` | :3039-3065 |
| storage `cly_ignore` truthy | `ignore_visitor=true` | :3012-3015 |

#### Device-id priority (:3301-3363)
1. stored `cly_id` (not temp) → type from `cly_id_type`, missing ⇒ DEVELOPER_SUPPLIED(0); offline mode forced off.
2. `cly_device_id` URL param → URL_PROVIDED(3).
3. `device_id` config (truthy) → DEVELOPER_SUPPLIED(0) only if `ob.device_id !== undefined` (or `Countly.device_id` when ob empty), else type stays SDK_GENERATED.
4. `offline_mode` or previous stored temp id → `"[CLY]_temp_id"`, TEMPORARY_ID(2).
5. generated UUID v4-ish (`xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx`, Math.random) (:640-660), SDK_GENERATED(1).
Then persist `cly_id`, `cly_id_type`; non-temp ⇒ `_giveTemporaryIdRequestsToCurrentId`. Last init step: `_getAndSetServerConfig()` (:3395).

#### Globals (non-config) read
| global | effect | line |
|---|---|---|
| `Countly.debug` | `checkIfLoggingIsOn` (loader), APM-load message | :1372-1378, :12088 |
| `Countly.noHeartBeat` | skip heartbeat start (testing) | :12006 |
| `Countly.loadAPMScriptsAsync` | `init` first loads boomerang + countly_boomerang (poll 50 ms, give up 1500 ms) then re-calls `init` | :12036-12039, :12054-12104 |
| `Countly.customSourceBoomerang` / `customSourceCountlyBoomerang` | override CDN URLs (:488-489) | :12067-12068 |
| `Countly.device_id` | type detection when ob empty | :3334 |

#### Statics / module surface (:12028-12227)
- `Countly.features` = sorted copy of feature values (:290-292, :12030): `apm, attribution, clicks, content, crashes, events, feedback, forms, location, push, remote-config, scrolls, sessions, star-rating, users, views` (:270-287).
- `Countly.q` (:12031) array of `[method, ...args]` or functions. `Countly.onload` (:12032).
- `Countly.CountlyClass` (:12033).
- `Countly.init(conf)` (:12034-12053): `conf||{}`; key = `conf.app_key || Countly.app_key`; if no instance for that key → `new CountlyClass(conf)`; **first** instance ever: `Countly.i={}` and every enumerable own prop of the instance copied onto `Countly` (so `Countly.add_event` etc. work); store `Countly.i[appKey]`. Existing key ⇒ returns existing instance, new conf ignored.
- `_global = !Countly.i` at construction (:11868) ⇒ only the first instance is "global" (processes `Countly.q`, accepts key-less `passed_data`).
- `_processAsyncQueue` (:9755-9818): no-op until `Countly.i` exists; splices whole `Countly.q`; non-global instance keeps only calls whose `req[0]` names another (non-main) instance's app_key (`_isForSecondaryInstance` :9824-9826), others are re-`unshift`ed for main. Per item: function ⇒ call; array ⇒ optional leading app_key selects `Countly.i[key]`; then `inst[name](...)`, else prefixes `userData.`, `content.`, `feedback.` dispatch to sub-objects, else `Countly[name](...)`. Throws are caught & logged. Called from `_heartBeat` only if global & queue non-empty (:9456), and on journey trigger (:5468), and :11332.
- `_notifyLoaders` (:8954-8964): runs each `this.onload` fn with instance, then clears; called at construction end (:12004) and every heartbeat (:9447).
- Constructor tail (:12000-12025): client hints init (buffers requests ≤1 s, :2611-2651), `_initialize`, `_notifyLoaders`, `setTimeout(1ms)` → heartbeat + `remote_config` fetch, sets `<html data-countly-useragent>`, `_initTimestamp`, `sendInstantHCRequest()`, enters content zone if `_SCEnableContent` (stored config).
- Static helpers: `serialize` (objects→JSON, else as-is; errors swallowed) :12111-12121; `deserialize` (`""`→`""`, try JSON.parse else raw) :12128-12140; `getViewName` / `getViewUrl` = `location.pathname` or `"web_worker"` :12146-12162 (identical); `getSearchQuery` = `location.search` or undefined :12168-12173.
- `Countly.DeviceIdType` = `{DEVELOPER_SUPPLIED:0, SDK_GENERATED:1, TEMPORARY_ID:2}` (URL_PROVIDED 3 not exposed) :12179-12183; internal enum :449-454; also copied to instance :2933.
- Global `storage` event listener (browser): ignores non-localStorage areas, key split `<ns>/<app_key>/<key>`, dispatches to matching instance `_internals.onStorageChange` if namespace matches (:12188-12207).
- `Countly.default = Countly` (non-enumerable), `__esModule=true` (:12214-12223).


### 1.2 Server config / SDK behaviour settings
#### Fetch: `_getAndSetServerConfig` (:2690-2750)
- Skipped if `device_id === "[CLY]_temp_id"` or `_isSCDisabled` (resolves provisional logs) (:2691-2700).
- Request: GET/POST to `url + "/o/sdk"` with params `app_key, device_id, sdk_version, sdk_name, t` (device-id type), `timestamp` (ms), `hour`, `dow`, `av` (app_version), `method=sc` (:2702-2713). Sent via `_makeNetworkRequest(..., useBroadResponseValidator=true, forced=true)` (:2745) — `forced` bypasses `networking=false` (:10457) so the SDK can always recover. No consent check. Still blocked if `device_id` empty (:10450).
- Response handling (:2721-2744): `JSON.parse`; `armed = !!config.ct`, then `delete config.ct` before anything stores it; `_populateServerConfig(config)`; `_syncPushWorkerConfig()`; store whole object as `cly_config` (even without `c`); `_applyLogGatheringConfig(config.lg)` (live response only); if armed ⇒ `_runConnectionTest(Date.now()-scStart)`. Parse error ⇒ ERROR log.
- Poll: after every attempt (success or not) `clearTimeout` + `setTimeout(refetch, _SCInterval h)`; default 4 h, server `scui` min 4 (:2746-2749, :2860).
- Other triggers: `change_id` without merge → immediate; with merge queued → `_serverConfigAfterMerge=true`, fetched after the merge request is sent and no `old_device_id` request remains (:4697-4701, :9726-9727, :9584-9589); `disable_offline_mode` (:4494); another tab writing `cly_config` re-populates (no fetch) (:11619-11625). `halt` resets `_serverConfigAfterMerge` (:4198) but does NOT remove `cly_config` from storage (:4096-4118).

#### Initial load (:2995-3000)
`_serverConfigCache = storage cly_config`; if absent ⇒ `behavior_settings` option, persisted to `cly_config`. ⇒ once anything is stored, `behavior_settings` in code is ignored forever (until storage cleared). `lg` from stored config is never applied at init (:2736).

#### `_populateServerConfig(mainCache)` (:2796-2913)
Reads `mainCache.c` (must be object, else no-op). Each key applied only if `hasOwnProperty` — **absent keys keep their current value (sticky within page lifetime); no reset to defaults**.
| key | field | default | effect / validation | used at |
|---|---|---|---|---|
| `networking` | `_SCNetwork` | true | false ⇒ no requests except forced (SC); queue send stops; push reporting null; explicit RC errors | :2801, :9696, :10457, :3817, :6328 |
| `tracking` | `_SCTrackingAll` | true | false ⇒ `_toRequestQueue` and `_add_cly_events` drop everything | :2804, :9409, :5296 |
| `rqs` | `_SCSizeReqQueue` | 1000 / `queue_size` | queue cap (drop oldest when `length > cap`, so cap+1 entries) | :2807, :9425, :2678 |
| `eqs` | `_SCSizeEventBatch` | 100 / `max_events` | events per request | :2810, :9471-9477 |
| `sui` | `_SCIntervalSessionUpdate` | 60 / `session_update` | session extend seconds | :2813, :9463 |
| `czi` | `_SCIntervalContent` | 30 s | only if `> 14`, stored `*1000` | :2816, :8527 |
| `ecz` | `_SCEnableContent` | false | true & content not yet entered ⇒ `_enterContentZoneInternal()` | :2819-2824, :12021, :4495 |
| `cr` | `_SCEnableConsentRequired` | `require_consent` | consent gate; releases held log lines | :2825-2828, :4265, :4314, :10172 |
| `st` | `_SCTrackingSession` | true | false ⇒ begin_session/session_duration no-op, end_session unless `force` | :2829, :4506, :4561, :4586 |
| `crt` | `_SCTrackingCrashes` | true | false ⇒ track_errors/recordError no-op | :2832, :6163, :8191 |
| `vt` | `_SCTrackingViews` | true | false ⇒ track_pageview & view duration no-op | :2835, :6538, :8975 |
| `cet` | `_SCTrackingEvents` | true | false ⇒ `add_event` default branch denies custom events (internal keys use own consents) | :2838, :4749 |
| `lkl` | `_SCLimitKeyLength` | 128 | see A3 | :2841 |
| `lvs` | `_SCLimitValueSize` | 256 | see A3 | :2844 |
| `lsv` | `_SCLimitSegmentationValues` | 100 | see A3 | :2847 |
| `lbc` | `_SCLimitBreadcrumbCount` | 100 | see A3 | :2850 |
| `ltlpt` | `_SCLimitStackTraceLinesPerThread` | 30 | see A3 | :2853 |
| `ltl` | `_SCLimitStackTraceLineLength` | 200 | see A3 | :2856 |
| `scui` | `_SCInterval` | 4 (h) | `max(scui,4)`; takes effect at next reschedule | :2859, :2749 |
| `lt` | `_SCTrackingLocation` | true | false ⇒ country_code/city/ip_address not attached | :2862, :9047 |
| `dort` | `_SCDropOldRequestTime` | 0 (h) | >0 ⇒ drop queue-front requests with `timestamp < now - dort h` before sending | :2865, :9665-9678 |
| `rcz` | `_SCEnableRefreshContentZone` | true | false ⇒ `refreshContentZone` no-op | :2868, :8535 |
| `bom` | `_SCBackoffMechanismEnabled` | `!disable_backoff_mechanism` | backoff on/off | :2871, :9535 |
| `bom_at` | `_SCBackoffAcceptedTimeout` | 10 (s) | slow-response threshold | :2874, :9541 |
| `bom_rqp` | `_SCBackoffRQPercentage` | 0.5 | queue fill fraction | :2877, :9545 |
| `bom_ra` | `_SCBackoffRequestAge` | 24 (h) | max request age | :2880, :9549 |
| `bom_d` | `_SCBackoffDuration` | 60 (s) | backoff length | :2883, :9554 |
| `eb` | `_SCEventBlacklist` | [] | array only | :2886 |
| `ew` | `_SCEventWhitelist` | [] | array only | :2889 |
| `upb` | `_SCUserPropertyBlacklist` | [] | array only | :2892 |
| `upw` | `_SCUserPropertyWhitelist` | [] | array only | :2895 |
| `sb` | `_SCSegmentationBlacklist` | [] | array only (global) | :2898 |
| `sw` | `_SCSegmentationWhitelist` | [] | array only (global) | :2901 |
| `esb` | `_SCEventSegmentationBlacklist` | {} | plain object `{eventKey:[segKeys]}` | :2904 |
| `esw` | `_SCEventSegmentationWhitelist` | {} | plain object | :2907 |
| `jte` | `_SCJourneyTriggerEvents` | [] | array; matching event ⇒ flush + journey content request | :2910, :5460-5480 |
No type checks on scalars (e.g. `rqs:"x"` accepted). Top-level response keys outside `c`: `ct` (connection test arm, stripped), `lg` (log gathering) (:2727-2737).

#### Allow/block lists
- Events `_isEventAllowedByBehaviorSettings` (:5363-5371): blacklist non-empty ⇒ allowed iff not in it (**whitelist then ignored**); else whitelist non-empty ⇒ allowed iff in it; else true. Exact string match.
- Applied in `_add_cly_events` (:5312-5316) only to keys NOT starting `"[CLY]_"`; checked on the **untruncated** key, before truncation (:5317-5321).
- Segmentation `_filterSegmentationByBehaviorSettings(eventKey, seg)` (:5379-5420): shallow copy of own props; global: `sb` non-empty ⇒ delete listed keys, else `sw` non-empty ⇒ keep only listed; then per-event: `esb[eventKey]` non-empty array ⇒ delete listed, else `esw[eventKey]` non-empty ⇒ keep only listed. Both global and per-event apply (intersection). Called with the **truncated** event key (:5323), before `truncateObject` (so seg keys matched untruncated). Skipped for `[CLY]_` events.
- User props `_isUserPropertyAllowed` (:5426-5434): same blacklist-wins precedence. `_filterUserCustomProperties` (:5440-5455) used in `user_details` on `custom` BEFORE truncation (:5878); `userData.set` checks AFTER key truncation (:5952-5958). Grep shows `_isUserPropertyAllowed` only in `set`/`user_details` paths visible here (other userData ops at :5982-6072 truncate but call `_change_custom_property` → :5906; filtering there is the user-details agent's area).

#### Backoff thresholds `_checkBackoffConditions(params)` (:9534-9562), called after each successful queue send (:9725)
- Skip if disabled or already in backoff.
- Activate iff ALL: `_lastRequestDuration > bom_at` (seconds; duration from `getTimestamp()` second granularity :10595-10597, :10778-10780) AND `queue.length < rqs * bom_rqp` AND `round((now_ms - request.timestamp)/1000) < bom_ra*3600`.
- On activate: `_isInBackoff=true`, `_backoffEndTime = now_s + bom_d`, HC `incrementBackoffCount`. Else `resetLastRequestBackoffStatus`. While in backoff `_sendRequestFromQueue` resolves false (:9691).


### 1.3 Device ID, consent, sessions, events, views, user details, crashes, remote config, misc
Consent column = `check_consent(feature)` gate; with `require_consent` false every check returns true (4265-4268).

#### Device ID / consent / misc

| method | signature (d.ts) | wire effect | consent | line |
|---|---|---|---|---|
| `get_device_id()` | `(): string` (d.ts:96) | none | — | 4304 |
| `get_device_id_type()` | `(): DeviceIdType` (d.ts:90) | none; maps URL_PROVIDED(3)→DEVELOPER_SUPPLIED(0); unknown → -1 | — | 4280-4299 |
| `set_id(newId)` | `(string)` (d.ts:248) | rejects `null/undefined/""`; current type DEV(0) or URL(3) → `change_id(id,false)`, else `change_id(id,true)` | — | 4613-4626 |
| `change_id(newId, merge)` | `(string, boolean)` (d.ts:242) | see C2 | none for merge request ("no consent check since 21.11.0") | 4632-4712 |
| `enable_offline_mode()` / `disable_offline_mode(id?)` | d.ts:125/131 | see C2 | — | 4435 / 4454 |
| `group_features(obj)` | `(object)` (d.ts:46) | none | — | 4234 |
| `check_consent(f)` / `check_any_consent()` | d.ts:53/59 | none | — | 4263 / 4312 |
| `add_consent(f\|f[])` / `remove_consent(f\|f[])` | d.ts:114/120 | `consent=` request (C3) | — | 4331 / 4375 |
| `opt_out()` | d.ts:141 | sets `ignore_visitor=true`, stores `cly_ignore=true`; push unsubscribed. No request. Deprecated | — | 7209-7217 |
| `opt_in()` | d.ts:136 | stores `cly_ignore=false`, clears ignore, re-runs `_checkIgnore` (bots/prerender may re-ignore), restarts heartbeat if none | — | 7234-7244 |
| `halt()` | NOT in d.ts | testing reset: clears `Countly.i`, `Countly.q`, all in-memory state, removes ~all `cly_*` localStorage keys | — | 4042-4119+ |

#### Sessions

| method | signature | wire | consent | line |
|---|---|---|---|---|
| `begin_session(noHeartBeat, force)` | `(boolean, boolean)` (d.ts:221) | `begin_session=1&metrics={...}` (C4) | sessions; else params stashed in `_lastParams.begin_session` and replayed on `add_consent("sessions")` | 4505-4555, replay 4349-4351 |
| `session_duration(sec)` | `(number)` (d.ts:227) | `session_duration=sec` | sessions; requires started session | 4560-4579 |
| `end_session(sec, force)` | `(number, boolean)` (d.ts:234) | `end_session=1&session_duration=sec` ONLY if `!use_session_cookie \|\| force`; otherwise just `session_duration(sec)` | sessions | 4585-4608 |
| `track_sessions()` | `()` (d.ts:494) | auto mode (C4) | sessions (via begin_session) | 4443-4526 |

All three session methods are no-ops if SC `st` false (`end_session` unless `force`) (4506, 4561, 4586).

#### Events & timed events

| method | signature | wire | consent | line |
|---|---|---|---|---|
| `add_event(ev)` | `{key,count?,sum?,dur?,segmentation?}` (d.ts:259) | queued in event queue | per key: `[CLY]_nps`/`_survey`→feedback; `_star_rating`→star-rating; `_view`→views; `_orientation`→users; `_action`→clicks OR scrolls; `_push_action`→push; other → events AND SC `cet` | 4722-4755 |
| `start_event(key)` | `(string)` | none; stores `getTimestamp()` (SECONDS) under truncated key; duplicate start ignored | — | 5728-5741 |
| `cancel_event(key)` | `(string): boolean` | none | — | 5747-5762 |
| `end_event(key\|ev)` | d.ts:285 | `dur = now_s - start_s` (integer seconds), then `add_event` | via add_event | 5767-5791 |

`_add_cly_events` order: `ignore_visitor`/SC tracking gate (5296) → require `key` (5300) → `userData.save(true)` (5305) → behaviour-settings event black/whitelist for non-`[CLY]_` keys (5312-5316) → key truncation to `max_key_length` (128) except internal keys (5319-5321) → segmentation filter (SC `sb/sw/esb/esw`) for non-internal (5322-5324) → `truncateObject` segmentation (5325) → build (5326-5337). Blacklist wins over whitelist (5363-5371, 5391-5418).

#### Views

| method | signature | line |
|---|---|---|
| `track_pageview(page?, ignoreList?, viewSegments?)` | d.ts:502 | 6533-6659 |
| `track_view(...)` | alias | 6666-6669 |

`track_pageview` sequence:
1. Gate: `!isBrowser && !page` → return; SC `vt` false → return (6534-6541).
2. If scroll tracking and a last view: flush scroll view (6544-6549).
3. `_reportViewDuration()` for previous view (6550).
4. **View-ID rotation happens unconditionally, before consent/ignore checks**: `previousViewId = currentViewId; currentViewId = secureRandom()` (6551-6552).
5. `page` truncated to key length; if `page` is an array it is the ignoreList (6554-6559); default `getViewName()` = `location.pathname` (6561-6563, 12146-12151). `undefined`/`""`/`null` → return (6564-6571).
6. ignoreList entries compiled `new RegExp(item)`, tested against page name (6572-6584).
7. Segmentation: `{name, visit:1, view:getViewUrl()}` (pathname, 12157) → truncated → `domain=location.hostname` if `track_domains` (default true) (6585-6594).
8. `start:1` logic (6595-6618):
   - `use_session_cookie` true: if no session started yet, `start:1` iff `cly_session` missing/expired; if session started, `start:1` iff `_firstView` true (set true by begin_session when it actually sends, 4540-4542), then cleared.
   - cookie false: `start:1` iff `document.referrer` host ≠ current host.
9. UTM: every `_freshUTMTags` key added as `utm_<tag>` on EVERY view of this page load (not only first) (6621-6630).
10. `referrer=document.referrer` if `_isReferrerUsable` (6633-6636).
11. `viewSegments` truncated and merged without overriding built-ins (6637-6644).
12. Consent views → `[CLY]_view` event with id = `currentViewId`; `_lastView=page`, `_lastViewTime=now_s` (6647-6655). Else stash `_lastParams.track_pageview` for replay on `add_consent("views")` (6657, replay 4352-4355).

View duration (`_reportViewDuration` 8970-8993): requires `_lastView`, SC `vt`, views consent. Emits `[CLY]_view` with `dur = trackTime ? now_s - lastViewTime : lastViewStoredDuration`, `segmentation={name:lastView}`, **event `id` = `currentViewId` (the same id as the view's start event)**; since it is called before rotation, `pvid` = the previous-previous view. Called from: track_pageview (6550), end_session (4594), change_id w/o merge (4654).

`_isReferrerUsable` (10036-10070+): non-empty, parses by `urlParseRE` (599), host (`matches[11]`) present and ≠ `location.hostname`, and no `ignore_referrers` entry is a substring (`indexOf`) of the referrer. Also feeds `metrics._store` (9981-9983).

UTM capture at init (3268-3300, 3380-3393): query parsed from `getSearchQuery()` (`location.search`); `decodeURIComponent` per part, `+` NOT turned into space (3278); `utm_<x>` kept only if `this.utm[x]` truthy (default source/medium/campaign/term/content, 2937-2943). If any UTM present: for each allowed tag `userData.set("utm_"+tag, v)` else `userData.unset("utm_"+tag)`, then `userData.save()` → a `user_details` request (3380-3393).

#### User details / custom properties

`user_details(user)` (5853-5886, d.ts:320): consent users. Flushes async queue + event queue first (5857-5859). Drops non-`custom` keys blocked by SC `upb/upw` (5861-5868). Truncation: name/username/email/organization/phone/gender/byear → `max_value_size` (256); `picture` → 4096; custom filtered + truncateObject (5870-5879). Calls `userData.save()` then queues `user_details=JSON({name,username,email,organization,phone,picture,gender,byear,custom})` (5880-5884).

`userData` ops → wire inside `user_details={"custom":{...}}` on `save()`:

| op | stored in `_customData[key]` | wire shape | truncation | line |
|---|---|---|---|---|
| `set(k,v)` | `v` (plain, overwrites any pending op object) | `"k": v` | key 128, value 256; `makeJsonSafe` | 5945-5959 |
| `unset(k)` | `""` | `"k": ""` (NOT `$unset`) | none | 5965-5972 |
| `set_once(k,v)` | `{$setOnce: v}` | `"k":{"$setOnce":v}` | key, value | 5979-5985 |
| `increment(k)` | `{$inc: 1}` | `$inc` | key | 5991-5996 |
| `increment_by(k,v)` | `{$inc: v}` | `$inc` | key, value | 6003-6009 |
| `multiply(k,v)` | `{$mul: v}` | `$mul` | key, value | 6016-6022 |
| `max(k,v)` | `{$max: v}` | `$max` | key, value | 6029-6035 |
| `min(k,v)` | `{$min: v}` | `$min` | key, value | 6042-6048 |
| `push(k,v)` | `{$push: [v,...]}` (appends) | `$push` array | key, value | 6055-6061 |
| `push_unique(k,v)` | `{$addToSet: [v,...]}` | `$addToSet` array | key, value | 6068-6074 |
| `pull(k,v)` | `{$pull: [v,...]}` | `$pull` array | NONE (no truncation) | 6081-6084 |
| `save()` | — | queue `user_details={"custom":_customData}`, then clear | — | 6089-6118 |

- Scalar ops overwrite the same op on that key (`_customData[key][mod] = value`), array ops accumulate; several ops may coexist on one key object (5911-5921).
- Op methods check users consent at record time (5901) and SC user-property filter (5902); `set`/`unset` do NOT check consent at record time (only filter), save does (6091).
- `save(forEvents)`: no-op without users consent or empty data (6091). If `!forEvents`: process async queue + force-flush events first (6094-6106). Re-filters by SC, then queues (6107-6117). `save(true)` is called implicitly before begin_session (4546), session_duration (4574), end_session (4597), every `_add_cly_events` (5305) and change_id w/o merge (4658) — so pending custom data is flushed ahead of those.
- d.ts declares `save(): void` (d.ts:417); runtime takes `forEvents`.

#### Crashes

| method | signature | behaviour | consent | line |
|---|---|---|---|---|
| `track_errors(segments?)` | d.ts:443 | browser only; SC `crt` gate; sets `Countly.i[app_key].tracking_crashes=true`; installs listeners ONCE per window (`window.cly_crashes`), segments stored as `_crashSegments` | none at install | 6158-6206 |
| `log_error(err, segments?)` | d.ts:450 | `recordError(err, true, segments)` | crashes | 6212-6216 |
| `recordError(err, nonfatal, segments?)` | d.ts:458 | builds crash | crashes + SC `crt` | 8190-8299 |
| `add_log(record)` | d.ts:464 | breadcrumb ring buffer, value truncated 256, cap `max_breadcrumb_count` (100) dropping oldest; cap ≤0 keeps none | crashes | 6221-6236 |

Listeners: `window.error` → `dispatchErrors(event.error, false)` (FATAL); if no `error` object builds `"msg\nat url:line:col\n"` (6174-6198). `unhandledrejection` → `new Error("Unhandled rejection (reason: <stack-with-message | reason>).")`, NONFATAL (6201-6204). `dispatchErrors` fans out to every `Countly.i[k]` with `tracking_crashes` (711-720).

Error string (8199-8240): object with `.stack` → `_stackWithMessage` (prepends `"Name: message\n"` if the stack doesn't start with it, 8175-8183); else `name:` + `message\n` + `in fileName\n` + `on lineNumber` + `:columnNumber`; non-object → `String(err)`. Truncation only if total length > `ltl*ltlpt` (200*30): keep first 30 lines, each cut to 200 chars.

Crash request (8241-8297): `crash=JSON(obj)` + `metrics={"_ua":...}` (8281-8284, envelope adds rest).

| `crash` field | value | line |
|---|---|---|
| `_resolution` | metrics `_resolution` | 8244 |
| `_error` | string above | 8245 |
| `_app_version` | metrics `_app_version` | 8246 |
| `_run` | seconds since SDK construct (`_startTime`) | 8247 |
| `_not_os_specific` | `true` | 8249 |
| `_javascript` | `true` | 8250 |
| `_bat` | `floor(level*100)` if `navigator.battery` etc. | 8251-8254 |
| `_online` | `!!navigator.onLine` | 8255-8257 |
| `_background` | `!document.hasFocus()` | 8258-8260 |
| `_logs` | breadcrumbs joined `"\n"` (only if any); breadcrumbs then cleared | 8261-8264 |
| `_nonfatal` | boolean | 8265 |
| `_view` | `getViewName()` | 8266 |
| `_custom` | truncated segments (arg or `_crashSegments`) | 8267-8271 |
| `_opengl` | `experimental-webgl` `gl.VERSION` | 8272-8278 |

NOT sent in crash: `_os`, `_os_version`, `_device`, `_browser` etc. `crash_filter_callback(obj)` may mutate or return falsy to drop (8285-8293).

#### Remote config & A/B

| method | wire | consent | line |
|---|---|---|---|
| `fetch_remote_config(keys?, omit_keys?, cb?)` | GET/POST to `url + /o/sdk` (readPath, 4055): `method=rc` (or `fetch_remote_config` when `use_explicit_rc_api=false`), `av`, `keys=JSON[]`, `omit_keys=JSON[]`, `oi=1\|0` only in explicit mode (= `rc_automatic_optin_for_ab`, default true → `oi=1`), `metrics=JSON(_getMetrics())` ONLY if sessions consent, + envelope | remote-config; else cb(Error, cached) | 6243-6285, 6294-6373 |
| `enrollUserToAb(keys)` | `method=ab&keys=JSON[]&av=` to `/o/sdk`; response only logged | **none** | 6378-6403 |
| `get_remote_config(key?)` | none; reads cache | — | 6409-6415 |

- Arg juggling: a function in position 1 or 2 is the callback when `cb` absent (6249-6273).
- Response: with `keys`/`omit_keys` → merge into cache; else replace whole cache. Persisted as `cly_remote_configs` (6347-6356).
- SC `networking` false → cb(Error) without request (6328-6334).
- Defaults: `use_explicit_rc_api` true, `rc_automatic_optin_for_ab` true (2945-2946); if both false → forced explicit (3001-3004). No separate `ab_fetch` call exists; auto-enroll = `oi=1` on the rc request.
- Init: `remote_config` config (true or callback) triggers `fetch_remote_config(remote_config)` 1 ms after construct (12011-12013). On `change_id` with `remote_config`: cache wiped and refetched (deferred until after merge request is sent when merging) (4703-4711).

#### Orientation, attribution, APM

| method | wire | consent | line |
|---|---|---|---|
| `_report_orientation(o?)` (internal) | event `[CLY]_orientation` seg `{mode: "landscape"\|"portrait"}` (`innerWidth>innerHeight`, 1275-1277) | users | 5796-5806 |
| `recordDirectAttribution(cid?, cuid?)` | `campaign_id=cid \|\| stored cly_cmp_id \|\| "cly_organic"`; `campaign_user=cuid \|\| stored cly_cmp_uid` only if truthy | attribution | 5823-5839 |
| `report_conversion(...)` | deprecated alias; NOT in d.ts | — | 5814-5817 |
| `report_trace(trace)` | `apm=JSON({type,name,stz,etz,apm_metrics,apm_attr?,timestamp:stz,hour,dow})` | apm | 6130-6153 |

- Orientation auto-reported on each actual `begin_session` when `enable_orientation_tracking` (default true) + debounced 200 ms `resize` listener installed once (4519-4532).
- URL params at init: `cly_id` → stored `cly_cmp_id`; `cly_uid` → stored `cly_cmp_uid` (3289-3292). `cly_id` is a CAMPAIGN id, not a device id.
- **report_trace bug**: required props are `type,name,stz,etz,apm_metrics` (6133-6139) but truncation is applied to `trace.app_metrics` (6142), which is not copied to the payload. d.ts (d.ts:430-437) documents `app_metrics` — a caller following d.ts is rejected ("don't have the property: apm_metrics"). `hour`/`dow` from now, not `stz`.

#### Location

No `set_location`/`disable_location` method in this build (grep finds none). Location only via init `country_code`, `city`, `ip_address` (2953-2955, default null) and is attached per request by `_prepareRequest` (9047-9058) — `location` consent + SC `lt`.


### 1.4 Interaction features: clicks, scrolls, links, forms, feedback/ratings, content, journeys, push, logs, heatmap hand-off
### D0. Constants used below

| Name | Value | Ref |
|---|---|---|
| internal event keys | `[CLY]_nps`, `[CLY]_survey`, `[CLY]_star_rating`, `[CLY]_view`, `[CLY]_orientation`, `[CLY]_action`, `[CLY]_push_action` | 304-312 |
| feature (consent) names | sessions, events, views, scrolls, clicks, forms, crashes, attribution, users, star-rating, location, apm, feedback, remote-config, push, content | 270-287 |
| consent per internal key (add_event path) | nps/survey→feedback, star_rating→star-rating, view→views, orientation→users, action→`clicks OR scrolls`, push_action→push, else events (and `SCTrackingEvents`) | 4724-4750 |
| read path / write path | `/o/sdk` (`_readPath`) / `/i` (`_apiPath`) | 4055 |
| content endpoint / iframe id | `/o/sdk/content` / `cly-content-iframe` | 11919, 11926 |
| request timeout | 30000 ms | 11967 |
| SDK name/version | `javascript_native_web` / `26.8.1` | 564-565 |
| contentReservedSegmentationKeys | widget_id, platform, app_version, rating, ratingSum, comment, email, contactMe, platform_version_rate, shown, closed, answered, answers, type, summaryUpdated, campaign_id, schedule_id, content_id, journey_id, journey_definition_id, journey_instance_id, journeyId, journeyDefinitionId, journeyInstanceId, blockId, dismissed, element, element_id, started, commented + prefix `answ` | 573-574 |
| pushMessageTypes (wire contract w/ SW) | countly_push_{action,subscription_change,ready,ack,received,closed,log,config,worker_version} | 510-520, sw:37-45 |
| pushWorkerParams | `cly_debug`, `cly_persist` | 527-530 |
| pushStorageKeys | cly_push_{endpoint,vapid_key,scope,opt_out,merged_ids,session_token} | 537-544 |
| pushConstants | MAX_SEEN_ACTION_IDS 20, MAX_MERGED_DEVICE_IDS 20, SUBSCRIBE_TIMEOUT_MS 30000, VAPID 65 bytes prefix 0x04, TOKEN_PROVIDER "WEB", BLACKLISTED_TOKEN "BLACKLISTED", DEFAULT_SCOPE_FOLDER "countly-push/" | 554-563 |
| logGatheringDefaultValues | levels "ewidv", batch 100, min 10, max buffered 500, flush 60000 ms, max msg 4096 | 345-354 |
| logLevelToWireChar | ERROR e, WARNING w, INFO i, DEBUG d, VERBOSE v | 334-340 |
| `Countly.getViewUrl` default | `window.location.pathname`; `"web_worker"` outside browser | 12157-12162 |

Common event envelope fields (`hour`, `dow`, `id`=secureRandom, `cvid`/`pvid`) are added by `_add_cly_events` (5330-5338) — see other parts; journey trigger hook at 5356.

---


#### D1.1 Clicks (heatmap) — `track_clicks(parent?)` 6674-6727
- Browser only. Listener: `click` on `parent || document` (6683, 6726).
- Throttle: one click per 1000 ms (`shouldProcess` flag + `setTimeout 1000`) (6684-6722).
- Coords: `event.pageX/pageY`; polyfill from `clientX + body.scrollLeft + documentElement.scrollLeft` if `pageY` undefined (1230-1239).
- Consent: `clicks` (6700).
- Event: `key "[CLY]_action"`, segmentation (6701-6716):
  | key | value |
  |---|---|
  | type | `"click"` |
  | x, y | pageX, pageY |
  | width | `getDocWidth()` = max(body/docEl scrollWidth, offsetWidth, clientWidth) (1256-1259) |
  | height | `getDocHeight()` (1246-1249) |
  | view | `this.getViewUrl()` |
  | domain | `window.location.hostname` — added **after** truncation, only if `track_domains` (default true in browser) (6711-6713, 2960) |
- Segments truncated by `truncateObject(key len, value size, seg count)` (6710).
- No `count` passed (defaulted in add_cly_events).

#### D1.2 Scrolls — `track_scrolls(parent?)` 6732-6746, `_processScroll` 10897, `_processScrollView` 10908
- Listeners on `parent || window`: `scroll` → `_processScroll`; `beforeunload` → `_processScrollView` (6744-6745).
- `_processScroll`: `scrollRegistryTopPosition = max(prev, window.scrollY, body.scrollTop, docEl.scrollTop)` (10902).
- `_processScrollView` fires once per registry-open window (`isScrollRegistryOpen` → false) (10913-10914). Consent `scrolls` (10918).
- Event `[CLY]_action` segmentation (10919-10934): `type:"scroll"`, `y: topPosition + getViewportHeight()` (viewport = min(body/docEl clientHeight, offsetHeight, innerHeight) 1266-1269), `width`, `height` (doc), `view`; `domain` appended post-truncation if `track_domains`. **No `x`.**
- SPA: `track_pageview` calls `_processScrollView` on view change when a previous view exists and scrolls tracked, then reopens registry & resets top to 0 (6544-6549). Not via history hooks.

#### D1.3 Links — `track_links(parent?)` 6751-6789
- `click` on `parent || document`; target = closest ancestor `<a>` (966-974).
- Consent `clicks`. Event **key `"linkClick"`** (custom event, not `[CLY]_action`), segmentation `{href: elem.href, text: elem.innerText, id: elem.id, view}` (6774-6782). No throttle, no truncation call here.

#### D1.4 Forms — `track_forms(parent?, trackHidden?)` 6924-7016
- `submit` on `parent || document`. Event **key `"formSubmit"`** (custom), consent `forms` (7006-7010).
- Base segmentation: `id`, `name`, `action`, `method` from `form.attributes.X.nodeValue` (undefined if absent), `view` (6946-6952).
- Values only if init `track_form_values` (default true, 2921). Per `form.elements[i]` (6957-6997):
  1. skip if `_neverReadField`: `type==="password"`, or ever-was-password (tracked via MutationObserver on `type` attr, attributeOldValue, subtree; WeakMap) (6841-6864), or autocomplete token ∈ {current-password,new-password,one-time-code} or starts `cc-` (6880-6887).
  2. skip if element or any ancestor has class containing `cly_user_ignore` (substring match) (6893-6900).
  3. `allowed` = class list contains exact token `cly_form_allow` (6962). If not allowed and `isSensitiveFieldName(name|id|labels[].textContent)` → skip (6907-6918, 6963).
  4. Value extraction: select → multi: `", "`-joined selected values (`typeof input.multiple !== "undefined"` — true for every `<select>`, so single selects go through multi path too) (609-619, 6967-6972); checkbox/radio → value if checked; hidden → only if `trackHidden`; other input/textarea → value.
  5. Drop field if any value `looksLikeCardNumber` (13-19 digit run w/ single space/dash separators, not preceded by `+`, Luhn) (1542-1573) or (not allowed and `looksLikeSsn` `^\d{3}([ -]?)\d{2}\1\d{4}$`) (1580-1583).
  6. Key `"input:" + (name || id || type || nodeName)`; arrays concatenated then joined `", "` (6995-7002).
- Sensitive name matcher `fieldNameMatches` (1499-1516): lowercase stripped of non-alnum contains any SENSITIVE_FIELD_PARTS (1478) OR camel/separator-split whole word ∈ SENSITIVE_FIELD_WORDS (1483).
  - PARTS: password passwd passwort passcode passphrase cardnum ccnum ccexp cardexp creditcard debitcard cardholder nameoncard securitycode securitynum seccode verificationcode onetimecode authcode iban routingnum sortcode accountnum bankaccount socialsec socsec nationalid taxid taxnum passport driverlicen driverslicen apikey privatekey clientsecret accesstoken authtoken csrf xsrf
  - WORDS: pass pwd pw pin otp cc cvv cvc csc cvn exp expiry pan ssn bic swift token secret auth

#### D1.5 `collect_from_forms(parent?, useCustom?)` 7022-7148
- `submit` on `parent||document`; labels map from `parent.getElementsByTagName("LABEL")` `htmlFor → innerText||textContent||innerHTML` (7043-7051).
- Per element: skip neverRead (7054), skip ignoredByMarkup (7056); extract value (same rules, hidden included); skip card-number-shaped (7082).
- Classification (first match wins) (7086-7127):
  | rule | target |
  |---|---|
  | class contains `cly_user_` → first class token starting `cly_user_`, key = rest | `userdata[key]=value` (even hidden/sensitive) |
  | hidden, or sensitive name/id/label | skip |
  | type=email / name\|id\|label contains "email" / input whose whole value `isWholeEmail` | `email` (first whole-email only) |
  | name/id/label contains "username" | `username` (first) |
  | type=tel / autocomplete tel* / phone-ish name (PARTS phone mobile telefon msisdn; WORDS tel cell gsm) | `phone` if `isPhoneShaped` (5-15 digits, `^\+?[\d\s()./-]+$`) (1591-1597) |
  | name/id/label contains "org" or "company" | `organization` (first) |
  | name/id/label contains "name" | `name += value + " "` (trailing space kept) |
- If any → `user_details(userdata)` or `user_details({custom: userdata})` (7134-7143). Consent `users` via user_details (389).

#### D1.6 `collect_from_facebook(custom?)` 7153-7205
- Requires global `FB.api`. `FB.api("/me", cb)`: name, email, gender male→"M"/female→"F", `byear` = last `/`-segment of birthday if 4 chars, organization = `work[0].employer.name`; `custom` map `{ourKey: "dot.path"}` → `data.custom[ourKey]`. → `user_details(data)`.

#### D1.7 `uploadUserProfilePicture(file)` 6794-6836 + transport 10520-10687
- Consent `users`; requires `file.type` starting `image`; FileReader `readAsDataURL`; base64 after comma.
- Queued request (persisted in queue as base64!): `{__imageUpload:true, imageData, imageName: name||"avatar", imageType: type||"application/octet-stream", user_details:"{}"}` (6826-6832).
- On send: image keys (`__imageUpload,imageData,imageName,imageType,type`) stripped from params (10545-10554); fields via `prepareFormFields` (sorted `[k, String(v)]`; checksum over `k=v&...` **unencoded** values when salt) (754-776). Body `FormData`: first `user_details[picture]` = Blob(base64→bytes, mime) with filename, then each field (10673-10686). XHR POST, no explicit Content-Type, custom headers except content-type (10561-10585). Fetch path strips query from URL (10765).

#### D1.8 Rating widgets (legacy star-rating plugin)
| API | Behaviour | Ref |
|---|---|---|
| `recordRatingWidgetWithID({widget_id, rating, contactMe?, platform?, app_version?, email?, comment?})` (`report_feedback` alias, deprecated) | consent star-rating; requires widget_id & rating; event `[CLY]_star_rating` count 1, seg = picked props; `app_version` default `metrics._app_version||app_version`; rating clamped 1..5 (not rounded); + global content seg | 7258-7306 |
| `presentRatingWidgetWithID(id)` (`show_feedback_popup` alias) | consent star-rating; not offline; `POST {url}/o/feedback/widget` `{widget_id, av}` only (`_makeNetworkRequest` adds no common params; no app_key/device_id) broad validator → `_processWidget(widget,false)` | 7446-7476 |
| `initializeRatingWidgets(ids?)` (`initialize_feedback_popups`) | ids default storage `cly_fb_widgets`; removes `.countly-feedback-sticker`; `POST /o/feedback/multiple-widgets-by-id` `{widgets: JSON.stringify(ids), av}`; per widget: `is_active==="true"`, `target_devices[userAgentDeviceDetection()]`, `hide_sticker` string→bool; `target_page==="all"` or any `target_pages[k]` exact pathname or wildcard `*` prefix match → `_processWidget(w,true)` | 7496-7559 |
| `enableRatingWidgets({popups|widgets})` (`enable_feedback`) | stores `cly_fb_widgets`; `loadCSS({url}/star-rating/stylesheets/countly-feedback-web.css)`; injects `<div id="cfbg">`; calls initialize | 7581-7606 |
- `_processWidget(w, hasSticker)` 8871-8950: skip if `#countly-feedback-sticker-{id}` exists; DOM `div.countly-iframe-wrapper#countly-iframe-wrapper-{id}` > `span.countly-feedback-close-icon#countly-feedback-close-icon-{id}` "x" + `iframe#countly-feedback-iframe[name=countly-feedback-iframe]` src `{url}/feedback?widget_id=&app_key=&device_id=&sdk_version=` (+`th=` theme). Sticker: `div.countly-feedback-sticker {trigger_position}-{trigger_size}` with inline FA "grin" SVG, colors from `trigger_font_color`/`trigger_bg_color` (prefix `#` if len<7), text `trigger_button_text`; click shows wrapper+`#cfbg`. No postMessage handling for this legacy iframe.

#### D1.9 Feedback widgets (nps / survey / rating) — surveys plugin
| API | Wire | Ref |
|---|---|---|
| `get_available_feedback_widgets(cb(list,err))` | consent feedback; not offline (returns silently, no cb); `POST {url}/o/sdk` `{method:"feedback", device_id, app_key, av}`; strict-object validator; cb(`response.result||[]`) | 7673-7714 |
| `getFeedbackWidgetData(widget, cb)` | `POST {url}/o/surveys/{nps|survey|rating}/widget` `{widget_id, shown:1, sdk_version, sdk_name, platform, app_version}`; broad validator; cb(parsed) | 7720-7784 |
| `feedback.showNPS/showSurvey/showRating(nameIDorTag?)` | list → first of type, or match `name===` / `_id===` / `tg.includes()` → `present_feedback_widget(w,null,null,null)` | 7612-7668 |
| `present_feedback_widget(widget, id?, className?, segmentation?)` | see below | 7792-8117 |
| `reportFeedbackWidgetManually(widget, data, result|null)` | see below | 7334-7426 |

`present_feedback_widget` iframe URL (7812-7875):
`{url}/feedback/{nps|survey|rating}?widget_id=&app_key=&device_id=&sdk_name=[&platform=]&app_version=&sdk_version=&custom=<JSON>&origin=<window.origin||location.origin>[&provided_url=<url pathname, no trailing slash>]&widget_v=web[&th=d|l]`
- `custom` = `{tc:1, sg?: globalContentSeg merged under given seg, width, height}` (width/height = `_getResolution(true)` viewport) (7852-7861).
- CSS: rating → `/star-rating/stylesheets/countly-feedback-web.css`, family "ratings"; else `/surveys/stylesheets/countly-surveys.css`, family "surveys" (7830-7841).
- DOM: removes all `#csbg` and `.countly-{family}-wrapper`; appends `<div id="csbg">` + `div.countly-{family}-wrapper countly-{family}-wrapper--{type} [appearance.position for survey]#countly-{family}-wrapper-{_id}` into `#id` / first `.className` / body; rating gets `div.countly-ratings-overlay` (click hides); iframe `#countly-{family}-iframe` (7876-7955).
- iframe `onload` 2nd+ time → hide wrapper and `#csbg` (fallback close) (7881-7897).
- Show policy (survey) `appearance`/`showPolicy`: `afterPageLoad` (readyState complete), `afterConstantDelay` (10000 ms), `onAbandon` (document `mouseleave`), `onScrollHalfwayDown` (scrollY ≥ docHeight/2), default immediate (8024-8092). nps: immediate. rating: on readyState complete → sticker (`appearance.hideS`, `text`, `text_color`, `bg_color`, `position-size`) (7990-8023, 8096-8112).
- postMessage page→iframe: on window `resize` (debounce 200 ms) `{type:'resize', width:innerWidth, height:innerHeight}` target `'*'` (7961-7976).
- postMessage iframe→page (`_interpretFeedbackWidgetMessage` 8118-8168): accept only `event.source === iframe.contentWindow` (no origin check); data object or JSON string; `resize_me:{l:{x,y,w,h}, p:{...}}` → pick `l` if viewport width≥height, set wrapper+iframe px; `close === true|1` → hide wrapper, iframe, `#csbg`. **The SDK records no event from these messages**; the widget page itself submits.
- Listeners (`message`, `resize`) added per present call and never removed (7957, 7961).

`reportFeedbackWidgetManually` (7334-7426): consent feedback; not offline; needs `_id`; per type:
| type | event key | result handling | props copied |
|---|---|---|---|
| nps | `[CLY]_nps` | `rating` parseFloat, NaN→abort, round, clamp 0..10 | rating, comment |
| survey | `[CLY]_survey` | ≥1 key | all keys of result (`answ-<qid>`) |
| rating | `[CLY]_star_rating` | rating required, round, clamp 1..5 | rating, comment, email, contactMe |
- segmentation base `{widget_id:_id, platform:this.platform, app_version: metrics._app_version||app_version}`; `result===null` → `closed:1`; + global content seg; count 1.

#### D1.10 Global content segmentation & theme
- `content.setGlobalContentSegmentation(obj|null)` / init `global_content_segmentation` (8341-8388, 2968-2971): null/{} clears; keeps string/bool/finite-number and arrays thereof (filtered, items value-truncated); drops reserved keys (also if key truncated to key-limit is reserved); then `truncateObject`.
- Merge rule `_withGlobalContentSegmentation`: event's own keys win; global appended after (8395-8408). Applied to: star rating (7303), manual feedback (7421), feedback widget `custom.sg` (7854), content-iframe events (8787).
- Theme: `content.setTheme("dark"|"light"|false|null)` / init `content_theme` (8415-8427). `th` param = set theme → `d`/`l`; false → none; null → page `getComputedStyle(documentElement).colorScheme`, else `meta[name=color-scheme]`, single scheme only; else `matchMedia(prefers-color-scheme)` (8434-8468). Inserted before `#` fragment (8474-8483).

#### D1.11 Content zone — `Countly.content.{enterContentZone(filterCb?), refreshContentZone(), exitContentZone(), setGlobalContentSegmentation, setTheme}` 8314-8333
- Auto-enter: at end of init and after device-id change if server config `ecz` true (12021-12024, 4495-4498); when `ecz` arrives in server config and not yet sent (2819-2824).
- `_enterContentZoneInternal(forced, cb)` 8491-8528: browser only; no-op if in zone and not forced; stores filter cb; sets wanted; consent `content` else wait; if <4000 ms since init → retry after 4001 ms; set `inContentZone`; unless forced send request now; `setInterval(sendContentRequest, SCIntervalContent)`.
  - Interval: init `content_zone_timer_interval` sec, min 15, default 30 → ms (11932); server `czi` (>14) ×1000 (2816-2818).
- `refreshContentZone`: only if `rcz` (default true, 11941, 2868); exit → process async queue → flush events → re-enter after 1000 ms (8534-8547).
- `exitContentZone`: wanted=false, exited=true, clear entry timer + interval, close iframe (8321-8326, 8553-8568).
- Request (`_prepareContentRequest` 8569-8594 + `_prepareRequest` common params): `POST {url}/o/sdk/content`
  | param | value |
  |---|---|
  | method | `"queue"` |
  | la | `navigator.language` (fallbacks) split `-`[0] |
  | resolution | JSON `{l:{w:max(vw,vh),h:min}, p:{w:min,h:max}}` of viewport |
  | cly_ws | 1 |
  | cly_origin | `window.location.origin` |
  | dt | `userAgentDeviceDetection()` desktop/tablet/phone |
  | + common | app_key, device_id, sdk_name/version, t, av, timestamp etc. (from `_prepareRequest`) |
- Response: needs `html` (URL string) and `geo {l:{x,y,w,h}, p:{...}}` else nothing (8630-8634). Filter: query params of `html` → `contentFilterCallback(params) === false` → drop (8636-8651). Re-check consent & exited (8654-8663). Then display, `clearInterval` (no polling while shown), add `message` + `resize` listeners (8664-8689).
- `_displayContent` 8692-8738: URL rebased: if `html` doesn't start with `this.url`, base = `stripTrailingSlash(url) + html.pathname`; append `provided_url=<url pathname>` and `th=`. iframe `#cly-content-iframe`, `position:absolute` (`fixed` if URL contains `feedback/survey`), geo `l` if vw≥vh else `p`, `border:none`, `zIndex 999999`, appended to body.
- Messages (`_interpretContentMessage` 8739-8824): `event.origin` must equal origin of an entry in `contentWhitelist` (init `content_whitelist` + `this.url`, trailing slashes stripped, 3032-3038); data must be object; source must be the iframe. Fields:
  - `event`: object or array → each gets global content seg merged, then `_add_cly_events` (internal, bypasses public add_event filters); `close===1` closes first.
  - `link` string: `close===1` closes; `isSafeActionUrl` (1447-1472: blocked scheme list, http/https/contact schemes ok, relative ok, unknown scheme only as `scheme://`) → `window.open(link,"_blank","noopener")`.
  - `resize_me {l,p}` → reposition iframe.
  - `close===1` → `_closeContentFrame`.
  - page→iframe: `{type:'resize', width, height}` `'*'` on window resize (debounce 200 ms) (8672-8687).
- `_closeContentFrame` 8838-8852: remove listeners, remove iframe, if still `inContentZone` → `_enterContentZoneInternal(true)` (forced: restarts interval without immediate request).

#### D1.12 Journeys — `_SCJourneyTriggerEvents` (server config `jte`, array) 2910-2912, 11964
- Hook: every `_add_cly_events` push to event queue calls `_handleJourneyTrigger(initialKey, e.id)` (5356). Not for events queued for another device owner (5345-5352 returns earlier).
- `_handleJourneyTrigger` 5460-5481: key ∈ jte → process async queue, flush events to request queue, add event id to `journeyPendingEventIds` (Set), if in progress set pending else run.
- `_processJourneyTriggerQueueAndContent` (async/regenerator) 5489-5532: inProgress guard; `_drainRequestQueueForJourney`; if flushed → `_triggerJourneyContentRequestWithRetries()`; finally if pending → setTimeout 0 re-run (flush again).
- `_drainRequestQueueForJourney` 5540-5587: flush pending request buffer (client hints), take back tab handover, send up to initial queue length one by one via `_sendNextRequestFromQueueForJourney`; false on first failure.
- `_sendNextRequestFromQueueForJourney` 5594-5649: offline → false; empty → true; while not ready / in backoff / failTimeout / holding: wait 500 ms up to 5 times; then `_sendRequestFromQueue("journey_trigger_send_request", onSent)`; onSent removes sent event ids parsed from `params.events` (5656-5674).
- `_triggerJourneyContentRequestWithRetries(attempt, waits)` 5682-5712: skip if content iframe exists; if pending ids remain: retry every 300 ms up to 3 waits, then clear; `_sendContentRequest(cb)`; on failure retry after 1000 ms up to 3 attempts total. **Does not require being in content zone / `ecz`** (only consent content inside sendContentRequest 8602).

#### D1.13 Push (page side)
Init options (2977-2985): `push_vapid_public_key` (null), `push_service_worker_path` ("/countly_sw.js"), `push_service_worker_scope` (null → `<sw dir>/countly-push/`), `push_service_worker_registration` (reg or promise), `push_auto_register` (true), `push_subscribe_timeout` (30000), `push_notification_listener` (fn).

Public API:
| API | Returns / wire | Ref |
|---|---|---|
| `enable_push_notifications(opts?)` | Promise `{subscribed:true, endpoint}` or `{subscribed:false, reason ∈ unsupported,no_consent,missing_vapid_key,invalid_vapid_key,denied,default,service_worker_conflict,service_worker_missing,service_worker_redundant,timeout,subscription_conflict,disabled,error(+error)}` | 4772-4861 |
| `disable_push_notifications(opts?)` | not consent-gated; sets opt-out record; unsubscribe Countly sub; queue blacklist token; `{unsubscribed:true}` / `{unsubscribed:false, reason}` | 5092-5157 |
| `record_push_action(messageId, buttonIndex=0)` | event + forced event flush | 5178-5209 |
| `set_push_notification_listener(fn|null)` | listener gets `{type: received|clicked|closed, messageId,title,message,url,buttons:[{title,url}],payload, [buttonIndex,buttonTitle]}` | 5233-5266 |

Enable flow: support check (`navigator.serviceWorker` (try/catch, sandbox throws), `PushManager in window`, `Notification`) (9076-9092) → consent → VAPID decode (base64url, reject inner whitespace, 65 bytes, [0]==0x04) (4797-4804, 9382+) → remove opt-out → join in-flight promise → `Notification.requestPermission` **first** (user-activation) incl. legacy callback form (9259-9278) → `_resolvePushRegistration`: supplied reg, else `getRegistration(scope)`; refuse if a *foreign* script owns exact non-Countly scope; else `register(swPath + ?cly_debug=1&cly_persist=0 as applicable, {scope})`; wait `statechange` → activated (4877-4942, 4977-4989) → private reg → `registration.update()` → `_subscribeAndRegisterToken` with timeout race: reuse existing sub if same key (options.applicationServerKey bytes, else stored key), else if Countly's own unsubscribe then `pushManager.subscribe({userVisibleOnly:true, applicationServerKey})`; foreign → `subscription_conflict` (5001-5036).

Token request (`_sendPushToken` 9294-9347) → request queue (`/i`):
```
token_session=1
web_token=<JSON.stringify(subscription.toJSON())>   | "BLACKLISTED" to unregister
token_provider=WEB
locale=<navigator.language>   (if present)
+ common request params
```
- Dedup: auto sessions → stored `cly_push_session_token {endpoint, deviceId}`; else in-memory last token+deviceId (9357-9364). Renewed per new session (9370-9375).
- After send: stores endpoint, vapid key, scope; syncs worker config; announce if first use.
- Device-id change: merge → remember `[from,to]` pairs (max 20) in `cly_push_merged_ids`; no merge → drop endpoint record & merges, auto-register for new user (3759-3771). Leaving user's token blacklisted under old device id via `_asDeviceId` (3698-3745).
- Auto-register (`_autoRegisterPush` 3664-3692): needs VAPID key, `push_auto_register` (or keepRegistered+endpoint), no opt-out, `Notification.permission==="granted"`, consent push → silent enable. Scheduled setTimeout 1 after listener init (3453-3455); on SW `subscription_change` (3441).
- `opt_out` also unsubscribes (sets opt-out) (7209-7230).

`[CLY]_push_action` event (5189-5209): `count:1`, seg `{i: messageId, b: buttonIndex|0, p:"w"}`; timestamp = SW `ts` if given; `cvid` empty if owner set or click older than `pushListeningSince` (outsideViews); owner → queued as separate request under owner's device id (5345-5352); then `_sendEventsForced`.

Page ↔ SW protocol (page listener 3410-3456; SW handler sw:1114-1156):
| dir | type | payload | ref |
|---|---|---|---|
| page→SW | `countly_push_ready` | `{debug, config, owner, scope, [persist:false]}` sent after `getRegistration` lookup and on `controllerchange` | 3779-3789, 3869-3874, 3889-3891 |
| page→SW | `countly_push_config` | `{config|null, owner, scope, [persist:false]}` on token register/blacklist, device-id change, server-config fetch, opt in/out | 3847-3861, 2733 |
| page→SW | `countly_push_ack` | `{aid}` to `event.source` | 3538-3541 |
| SW→page | `countly_push_worker_version` | `{version, scope}` (reply to ready); page warns on mismatch | sw:1136, 3463-3469 |
| SW→page (one client) | `countly_push_action` | `{messageId,title,message,url,buttons,payload,buttonIndex,buttonTitle,aid:"<msgId>_<btn>_<ms>",scope,ts,owner?,recorded?}` | sw:1060-1092 |
| SW→all | `countly_push_received` / `countly_push_closed` | describe fields | sw:1019-1028, 1098-1107 |
| SW→all | `countly_push_log` | `{level,message}` (debug only) | sw:436-447 |
| SW→all | `countly_push_subscription_change` | `{}` | sw:1195 |
- `config` = `{url: url+"/i", app_key, device_id, t, sdk_name, sdk_version, av, [salt], [vapid_key]}` or null when ignored/offline/tracking or networking off/no consent (3816-3838). `owner` = `{device_id, t}`, null if opted out by choice, undefined unknown (3795-3806).
- Post target: given worker → `registration.active` → `navigator.serviceWorker.controller` (3883-3903).
- Page filters messages by `data.scope` == own scope (3423); dedups by `aid` (20 recent) (3639-3651); without consent leaves action with SW (no ACK) (3513-3516); owner not current & not `recordable` → leave (3517-3520).

Service worker (`countly_sw.js`):
- Lifecycle: `skipWaiting` + `clients.claim` unless `self.COUNTLY_PUSH_LIFECYCLE===false` (sw:941-949). Flags: `self.COUNTLY_PUSH_DEBUG` / `?cly_debug=1`; `self.COUNTLY_PUSH_PERSIST=false` / `?cly_persist=0` (sw:341-346).
- `push` (sw:964-1030): payload JSON (`event.data.json()`, fallback `{message: text}`); ignored unless `payload.c.i`. Notification: title `payload.title`, `body: message`, `data:{i, l, b, p: whole payload}`, `icon`, `tag`+`renotify:true`, `requireInteraction`, `image: c.m`, actions `btn_1..btn_2` (max 2). Broadcast `received`.
- `notificationclick` (sw:1036-1096): close; `btn_N` → button N-1 (url override); openUrl only http(s) (sw:456-469); target client: same URL → focused → first (`matchAll({type:"window", includeUncontrolled:true})`); focus or `openWindow`; if target: remember + postMessage; else record from SW (`clyReportKept`).
- SW self-report (sw:739-800): `fetch POST config.url`, form-urlencoded body sorted keys, null/undefined skipped, `app_key, device_id, t, sdk_name, sdk_version, av, timestamp(ms), hour, dow, tz(-offset), events=[{key:"[CLY]_push_action",count:1,segmentation:{i,b,p:"w"},timestamp,hour,dow}], metrics={"_ua":UA}`, `checksum256` (SHA-256 upper hex) if salt; 10 s timeout. Event has **no `id`/`cvid`**.
- `pushsubscriptionchange` (sw:1161-1197): use `newSubscription`, else resubscribe with old key or stored `vapid_key`; if key matches stored → token_session from SW (`token_session=1, token_provider=WEB, web_token, locale`); broadcast `subscription_change`.
- IndexedDB (sw:54-59, 107-163): db `countly_push` v1; stores `actions` (keyPath `aid`), `config` (keys `"reporting <scope>"`, `"owner <scope>"`). Max 20 pending actions, offer window 10 s per client (sw:49-50, 514-570). Falls back to memory when IDB broken/persist off.

#### D1.14 Log gathering (`_SCLogGathering`) 10080-10436
- State `{enabled, decided, gatherId, levels, batchSize}`; starts undecided → **captures all levels speculatively** from construction (10145-10154, 11965).
- Directive: `lg` key of a **live** `/o/sdk?method=sc` response (2737) or a `cly_config` storage mirror from another tab carrying `lg` (11619-11625). `lg = {e: bool, i: gatherId, l: "ewidv"-subset, b: batch}`; missing → `{e:false}`; enabled without `i` → disabled; batch clamped [10,500] (10262-10332).
- Decided-not-gathering cases: temp id, SC disabled, SC request failed/unparseable, visitor ignored (2693-2743, 3069).
- Capture (`_captureLogLine` 10340-10364): entry `{t: Date.now(), l: char, m: "[Countly] "+msg(+" "+json third arg), cut to 4096}`; multi-instance prefix `[app_key]` (10101-10103). Consent per line by method prefix (`logLineConsent` table 360-439; unknown → events AND users) when consent required; else held (max 500, FIFO).
- Buffer cap 500 (oldest dropped, counted). Flush when ≥ batchSize (decided & not standing-in), on heartbeat every 60 s if non-empty (9486-9488), and once on stop.
- Wire: request queue entry `sdk_logs = JSON.stringify({i: gatherId, d: droppedCount, l: [{t,l,m}...]})` (10423-10429). Lines produced while queuing/sending a log batch are never captured (10146, 10193-10213).

#### D1.15 Heatmap overlay / hand-off (init 3017-3065)
- Source: `window.name` starting `"cly:"` → `JSON.parse(rest)`; else `location.hash` starting **`"this.#cly:"`** (babel private-field rewrite artefact — the original `#cly:` hash hand-off is effectively dead) (3018-3030).
- Accepted if `passed_data.app_key === app_key`, or no app_key and this is the global instance (3039).
- If `token && purpose`: store `cly_token` (once per new token, tracked by `cly_old_token`) (3040-3044); whitelist = `heatmap_whitelist` + `this.url`, slashes stripped; if `passed_data.url` ∈ list and `purpose==="heatmap"` → `ignore_visitor=true`, `showLoader()` (green 4px bar `#cly-loader`), `loadJS(passed_data.url + "/views/heatmap.js", hideLoader)` (3045-3063). heatmap.js reads token via `_internals.getToken` (one-shot read+delete) (10959-10963, 11712).
- `loadJS/loadCSS` = append `<script type=text/javascript src>` / `<link rel=stylesheet href>` to `<head>`, `onload`/`onreadystatechange` (1288-1324).
- No `cly_load` URL param exists in this version (grep: none). Feedback preview has no hand-off path.

---


### 1.5 Health check
- Storage keys (`healthCheckCounterEnum` :495-502): `cly_hc_error_count`, `cly_hc_warning_count`, `cly_hc_status_code`, `cly_hc_error_message`, `cly_hc_backoff_count`, `cly_hc_consecutive_backoff_count` (namespaced like all keys).
- Counters: `hcErrorCount`/`hcWarningCount` incremented by EVERY internal `_log(ERROR|WARNING)` call regardless of `debug` (:10081-10085); persisted only after `_hcCountersLoaded` (:11821-11829). At init: stored + in-memory (pre-init logs) summed (:2986-2988); `hcStatusCode` (default -1), `hcErrorMessage` (""), backoff counters loaded (:2989-2992).
- `saveRequestCounters(status, text)` (:11857-11865): only for `0 < status < 1000`; called on invalid server response in XHR/fetch paths (:10612, :10798). Stores last failing status + raw body.
- `incrementBackoffCount` (:11831-11839): `bom++`; `cbom++` only if previous request was also a backoff; set `_lastRequestWasBackoff`.
- Request (`sendInstantHCRequest` :11771-11809):
  - skip if `disable_health_check`; if offline mode ⇒ set `_shouldSendHC=true` and skip (sent on `disable_offline_mode` :4490-4493).
  - `em = truncate(hcErrorMessage,1000)`; if non-empty ⇒ `JSON.stringify(em)` (double-encoded string), empty stays `""`.
  - params: `hc = JSON.stringify({el, wl, sc, em, bom, cbom})`, `metrics = JSON.stringify({_app_version: app_version})`, plus `_prepareRequest` common params; sent directly (not queued) to `url + "/i"` via `_makeNetworkRequest("[healthCheck]", …, callback=null, broadValidator=true)` — not forced, so `networking=false` blocks it; empty device_id blocks it (:10450).
  - counters reset to 0/-1/"" and persisted BEFORE the send, regardless of outcome (:11806).
- When: once per construction, after `_initialize` (:12020) — i.e. every page load; and after leaving offline mode. No consent check. Ignored visitor ⇒ no device id ⇒ not sent.
- `halt` deletes all six keys (:4112-4117).


### 1.6 Connection test
- Trigger: live SC response with truthy top-level `ct` (:2727-2740); flag stripped, never persisted; in-memory `_connectionTestRunning` prevents parallel runs (:2759-2765). No consent needed, nothing written.
- Context (:2766-2778): `url`, sdk name/version, `sc:{status:200, ms:<SC fetch latency>}`, `tier2: isBrowser ? "cors-first" : "unsupported"`, init `headers`, `probe: probeViaFetch`.
- Rows `CT_ROWS` (:1758-1808), sequential:
  | f | tier | paths | strict2xx |
  |---|---|---|---|
  | core | 1 | `/o/ping` | yes |
  | core-write | 1 | `/i` | |
  | sc | 1 | (none; graded from ctx.sc) | |
  | rc | 1 | `/o/sdk?method=rc` | |
  | ab | 1 | `/o/sdk?method=ab_fetch_variants` | |
  | feedback | 1 | `/o/sdk?method=feedback` | |
  | feedback-widget | 1 | `/o/surveys/nps/widget`, `/o/surveys/survey/widget`, `/o/feedback/widget` | |
  | feedback-submit | 1 | `/i/feedback/inputs` | |
  | content | 1 | `/o/sdk/content` | |
  | feedback-page | 2 | `/feedback/nps`, `/feedback/survey`, `/feedback/rating` | |
  | feedback-assets | 2 | `/surveys/images/ct-probe.png`, `/star-rating/images/ct-probe.png` | yes |
  | content-page | 2 | `/_external/content/` | |
- `probeViaFetch` (:2014-2083): bare `GET url + (?|&) + "ct=1&_=<ms>"`, `cache:no-store`, `credentials:omit`; CORS mode: `redirect:manual` + Tier-1 headers; no-cors fallback for Tier 2 when CORS rejected (:1865-1894); 10 s timeout via AbortController + race. Outcome `{status}|{opaque}|{redirected}|{rejected,timedOut}` + `ms`.
- `gradeProbe` (:1673-1715): rejected ⇒ `{ok:false,st:0,e:TIMEOUT|TRANSPORT}`; opaqueredirect ⇒ fail; opaque ⇒ `{ok:true,st:0,e:OPAQUE}`; 2xx ok; 4xx except 403 ok unless strict2xx; else fail with `detailForStatus` text (:1647-1661). Messages `CT_DETAIL` :1633-1639.
- Multi-path rows folded by `combineRow` (:1725-1751): ok iff all ok; `st` of first failure else first; `ms` summed; `n` = path count; `e` first failure's or OPAQUE.
- Deadline `attemptedRequests*10000 + 30000` ms (:1817-1837); rows after deadline ⇒ `{ok:false,st:0,e:NOT_RUN}`; Tier 2 unsupported ⇒ `{f, sk:"unsupported"}` (:1944-1960).
- Report `{ts, sdk:{name,version}, results:[{f,ok,st,ms,n,e,sk}]}` (:1967-1976), `capReport` ≤32 rows, `e` ≤256 chars, if JSON >8192 drop all `e` except OPAQUE (:1986-2001). Queued as `_toRequestQueue({ct_results: JSON.stringify(report)})` (:2782-2784) — so it goes through the normal queue (and its `tracking`/ignore gates).

#### Lines 300-610 (constants)
consent map for internal events (:295-313), `logLevelEnums` + wire chars e/w/i/d/v (:323-340), log gathering defaults (:345-354), `logLineConsent` method→feature map for gathered log lines (:360-439), `DeviceIdTypeInternalEnums` (:449-454), `configurationDefaultValues` (:458-472), `tabHandoverTimes` (:477-482), boomerang CDN (:487-490), HC storage keys (:495-502), push postMessage types / SW URL params / push storage keys / push constants (:510-563), SDK name/version (:564-565), `contentReservedSegmentationKeys` + prefix `answ` (:573-574), `urlParseRE` (:599), `isBrowser`, `Countly = globalThis.Countly || {}` (:601-602), `getMultiSelectValues` (:609).

#### Lines 2014-2444
`probeViaFetch` (:2014-2083), then ~354 `new WeakMap()` private-field declarations (:2084-2439, 356 total in file), then `CountlyClass` constructor start (:2440).


## 2. Wire protocol
### 2.0 Common request envelope (view from the API side)

Added to every queued request (via `_toRequestQueue` 9404) and to `method=rc`/`ab` reads:

| param | value | line |
|---|---|---|
| `app_key` | config | 9026 |
| `device_id` | current id | 9027 |
| `sdk_name`, `sdk_version` | config `sdk_name`/`sdk_version` overrides | 9028-9029 |
| `t` | internal device-id type 0/1/2/3 (see C2) | 9030 |
| `av` | `app_version` (default `"0.0"`, 2952) | 9031 |
| `metrics` | if absent: `{"_ua":ua}`; if present and lacks `_ua`, `_ua` injected (re-stringified) | 9033-9046 |
| `country_code`,`city`,`ip_address` | only if `location` consent AND SC `lt`; each only if truthy (`ip_address` if `!== null`) | 9047-9056 |
| `location=""` | sent on EVERY request when location consent missing or SC `lt` false | 9057-9058 |
| `timestamp` | ms, monotonic-unique (`getMsTimestamp` bumps +1 on collision, 680-688); `test_mode_time` override | 9060-9064 |
| `hour`,`dow` | local `getHours()` / `getDay()` | 9066-9067 |
| `tz` | `-getTimezoneOffset()` (minutes, east positive) | 9068 |

`_toRequestQueue` drops (returns false) when `ignore_visitor`, SC `tracking` false, or missing `app_key`/`device_id` (9405-9416). Queue cap: if length > `queue_size` (1000) shift oldest (9425-9427). While UA client hints pending, requests go to `_pendingRequestBuffer` (9421-9424; see C4).

Event object shape (`_add_cly_events` 5294-5357): `{key,count,sum,dur,segmentation,timestamp(ms),hour,dow,id, pvid|cvid}`; `count` defaults 1 (5307); `id = eventIdOverride || secureRandom()` (5332); `[CLY]_view` gets `pvid = previousViewId||""`, everything else gets `cvid = currentViewId||""` (or `""` if `outsideViews`) (5333-5337). Events flushed as `events=JSON.stringify([...])`, batches of `max_events` (100) per heartbeat (9470-9483).


#### Paths
| Field | Value | Set at |
|---|---|---|
| `apiPath` | `/i` | 11870 (reset 4054) |
| `readPath` | `/o/sdk` | 11871 |
| `contentEndPoint` | `/o/sdk/content` | 11919 |
| URL base | `url` config, trailing `/` stripped | 11980, `stripTrailingSlash` 779 |

#### Every endpoint hit
| Endpoint | Trigger | Params (beyond base) | Base params via `_prepareRequest`? | Validator | Through queue? | Ref |
|---|---|---|---|---|---|---|
| `/i` | request queue sender | whatever request carries + `rr` | yes (at enqueue) | strict (`result` key) | yes | 9719 |
| `/i` health check | once at construction (`sendInstantHCRequest`), and on `disable_offline_mode` if deferred | `hc`=JSON `{el,wl,sc,em,bom,cbom}`, `metrics`=`{"_app_version":av}` (+`_ua` added) | yes | broad | **no**, direct, no callback | 11771-11808, 12020, 4490 |
| `/o/sdk?method=sc` | init end, change_id, disable_offline_mode, timer every `SCInterval` h (default 4, min 4 via `scui`) | `app_key, device_id, sdk_version, sdk_name, t, timestamp, hour, dow, av, method=sc` (hand-built, **no** tz/metrics/location) | no | broad | no; `forced=true` bypasses `SCNetwork` | 2690-2750, 11933, 2860 |
| `/o/sdk?method=rc` (or `method=fetch_remote_config` legacy) | `fetch_remote_config` / init `remote_config` | `av`, `keys`/`omit_keys` (JSON arrays), `oi` 0/1, `metrics` (only if sessions consent) | yes | broad | no | 6294-6366, 6243-6284 |
| `/o/sdk?method=ab` | `enrollUserToAb(keys)` | `keys` JSON, `av` | yes | broad | no | 6378-6402 |
| `/o/sdk?method=feedback` | `get_available_feedback_widgets` | `method, device_id, app_key, av` (hand-built) | no | strict | no | 7685-7713 |
| `/o/surveys/{nps,survey,rating}/widget` | `getFeedbackWidgetData` | `widget_id, shown=1, sdk_version, sdk_name, platform, app_version` — **no app_key/device_id** | no | broad | no | 7736-7783 |
| `/o/feedback/widget` | `presentRatingWidgetWithID` (deprecated) | `widget_id, av` only | no | broad | no | 7458-7474 |
| `/o/feedback/multiple-widgets-by-id` | `initializeRatingWidgets` (deprecated) | `widgets` JSON, `av` | no | broad | no | 7514-7517 |
| `/o/sdk/content` | content zone polling | `method=queue, la, resolution`=JSON `{l:{w,h},p:{w,h}}`, `cly_ws=1, cly_origin, dt` | yes | strict (default arg) | no | 8569-8612 |
| `/feedback?widget_id&app_key&device_id&sdk_version` | iframe `src` (page load, not XHR) | — | — | — | — | 8897 |
| `/feedback/{nps,survey,rating}?widget_id&app_key&device_id&sdk_name&platform&app_version&sdk_version&custom&origin…` | `present_feedback_widget` iframe | — | — | — | — | 7815-7864 |
| CT probes: `/o/ping`, `/i`, `/o/sdk?method=rc|ab_fetch_variants|feedback`, `/o/surveys/*/widget`, `/o/feedback/widget`, `/i/feedback/inputs`, `/o/sdk/content`, tier2 `/feedback/*`, `/surveys/images/ct-probe.png`, `/star-rating/images/ct-probe.png` | only when server `sc` response has `ct` truthy | bare GET `?ct=1&_=<ms>`, `cache:no-store`, `credentials:omit`, 10s timeout | no | — | no (fetch) | 1758-1804, 2014-2049, 1609, 2727-2739 |
| `/i` multipart (profile picture) | `uploadUserProfilePicture` → queued, sent by queue sender | `user_details="{}"`, file part `user_details[picture]` | yes | strict | yes | 6826-6832, 10673-10686 |

- Bulk endpoint `/i/bulk`: **not used anywhere** (grep).
- `ab_fetch_variants` appears only in CT probe list (1778); no SDK method calls it.

#### Request payload kinds queued to `/i` (`_toRequestQueue` callers)
| Key(s) | Source | Ref |
|---|---|---|
| `events`=JSON array | heartbeat batch / `_sendEventsForced` / per-owner single event | 9472-9480, 8859, 5346 |
| `begin_session=1`, `metrics`=JSON | `begin_session` | 4543-4547 |
| `session_duration=<sec>` | `session_duration` / heartbeat extend | 4575, 9464 |
| `end_session=1, session_duration` | `end_session` (cookie off or force) | 4598 |
| `old_device_id` | `change_id(merge=true)` | 4687 |
| `consent`=JSON `{feature:bool,…}` all features | `_updateConsent` debounced 1000ms | 4014-4033 |
| `user_details`=JSON | `user_details`, `userData.save` (`{custom:…}`) | 5882, 6112 |
| `campaign_id`[, `campaign_user`] | `recordDirectAttribution` (default `cly_organic`) | 5826-5836 |
| `apm`=JSON `{type,name,stz,etz,apm_metrics,apm_attr,timestamp=stz,hour,dow}` | `report_trace` | 6133-6150 |
| `crash`=JSON | `recordError` | 8296 |
| `token_session=1, web_token, token_provider="WEB"`, `locale` | push token (`"BLACKLISTED"` to unregister) | 9307-9313, 560-561 |
| `sdk_logs`=JSON `{i,d,l}` | log gathering flush | 10423-10428 |
| `ct_results`=JSON | connection test report | 2782 |

#### Base params (`_prepareRequest`, 9025-9069), stamped at **enqueue** time
| Param | Value / format | Condition |
|---|---|---|
| `app_key` | config | always |
| `device_id` | current id string | always |
| `sdk_name`, `sdk_version` | overridable via config `sdk_name`/`sdk_version` (2927-2928) | always |
| `t` | device id type int: 0 dev-supplied, 1 sdk-generated, 2 temp, 3 URL (449-454) | always |
| `av` | `app_version`, default `"0.0"` (2952) | always |
| `metrics` | if absent: `{"_ua":ua}`; if present but no `_ua`: `_ua` injected | **every** request (9033-9046) |
| `country_code`, `city` | if truthy | only if location consent AND `SCTrackingLocation` |
| `ip_address` | if `!== null` | same |
| `location=""` | | when location consent missing OR `lt=false` (9057-9058) |
| `timestamp` | ms, monotonic-unique (`getMsTimestamp` +1 on collision, 676-684); `test_mode_time` overrides | always |
| `hour` | local `getHours()` | always |
| `dow` | local `getDay()` (0=Sun) | always |
| `tz` | `-getTimezoneOffset()` minutes | always |
| `rr` | request-queue length at send time, written onto the head request (persisted) | queue sender only (9716) |
| `checksum256` | see below | if `salt` |

- No `old_device_id`/`dow`-style extras; no `rr` on non-queue requests.
- `_ua` from `metrics._ua` config override else UA string (9854-9859).

#### Encoding / HTTP method
- `prepareParams` (729-745): keys **sorted**, `key=encodeURIComponent(value)` (key not encoded), joined `&`. Values stringified by `encodeURIComponent` (`undefined`→`"undefined"`, objects→`"[object Object]"`).
- Checksum (925-935): `SHA-256(utf8(data + salt))`, hex uppercased; appended `&checksum256=HEX`. `data` = the encoded, sorted string.
- Multipart (754-771): fields sorted, **plain** values; checksum over `k=v` (unencoded) joined `&`; `checksum256` appended as last field. Filter drops `__imageUpload, imageData, imageName, imageType, type` (10549). File appended first as `user_details[picture]` (10682).
- **XHR path (browser): always POST.** `var method="POST"`, then `if (force_post || len>=2000) method="POST"` → GET branch unreachable (10557-10566). Header `Content-type: application/x-www-form-urlencoded`, body = param string. URL has no query.
- **fetch path (non-browser, `!isBrowser`): GET** with `?params` when `!force_post && len<2000`, else POST body (10725-10733). `force_post` default **true** (2957), so effectively POST.
- Image upload: POST multipart, Content-Type header skipped so boundary is set (10581-10583, 10760-10765).
- Custom `headers` config added to every request (10577-10585, 10736-10738).
- Timeout 30000ms (`requestTimeoutDuration` 11967): XHR `timeout`, fetch `AbortController` → error `'timeout'`.
- `_lastRequestDuration` = whole seconds (`getTimestamp` diff) for backoff (10595-10597).

#### Response interpretation
| Validator | Pass condition | Ref |
|---|---|---|
| `_isResponseValid` (strict) | 2xx AND JSON object AND truthy `.result` | 10838-10859 |
| `_isResponseValidBroad` | 2xx AND JSON object or array or literal string `"No content block found!"` | 10869-10891 |
- Failure → `callback(true, params, status, text)`; `HealthCheck.saveRequestCounters(status,text)` persists last status/text if `0<status<1000` (11857-11865).
- **Any non-2xx (incl. 4xx) or missing `result` = failure = retry later; nothing is ever dropped on a server rejection.** Queue head stays; `failTimeout = now + fail_timeout(60s)` (9721-9722).
- Requests with `device_id` key present but empty/null/undefined: callback(true) without sending (10450-10455) → also treated as failure.
- `SCNetwork=false` & not forced: returns silently, callback never called (10457-10460) — but queue sender checks `SCNetwork` first (9696).

#### `_fakeRequestHandler` (config `fake_request_handler`, 11973; used 10473-10503)
- Called with `{functionName,url,params}` after deferral check; request still logged into `_generatedRequests` (10466).
- Return `undefined` → `{status:200,responseText:'{"result":"Success"}'}`; `false` → no callback at all; else `{status,responseText}`, error iff status ∉[200,300). **No validator applied.** Throw → `callback(true, params, "fake_handler_error")`.

#### Client hints buffer (2611-2684)
- Browser only. At construction `_pendingRequestBuffer=[]`; `_toRequestQueue` runs `_prepareRequest` then pushes into buffer instead of queue (9421-9424), returns true.
- Flushed when `getUserAgentClientHints()` settles (finally) or 1000ms safety timeout (2629-2634), or on `_handOver`/`_leaveForChangingTab`.
- Flush: `begin_session` requests get `metrics` recomputed via `_getMetrics` (2675-2677); then pushed with overflow-shift; buffer set `null` permanently.
- Non-browser: buffer `null` from the start (2614).

#### Event JSON shape (`_add_cly_events` 5294-5357)
| Field | Rule |
|---|---|
| `key` | required; truncated to `lkl` (128) unless in `internalEventKeyEnumsArray` |
| `count` | default 1 if falsy |
| `sum`, `dur` | copied if defined |
| `segmentation` | behavior-settings filtered (non-`[CLY]_` keys only), then `truncateObject` (keys lkl, values lvs=256, max lsv=100 pairs; BigInt→string; non-JSONable dropped) |
| `timestamp` | override or `getMsTimestamp()` (ms) |
| `hour`, `dow` | from that timestamp, local |
| `id` | override or `secureRandom()` = 8 hex chars + `Date.now()` string (626-633) |
| `pvid` | only on `[CLY]_view`: previous view id or `""` |
| `cvid` | all others: current view id, `""` if `outsideViews` |
| `peid` | **not implemented** (0 hits) |
- Dropped if `ignore_visitor` or `tracking=false` (5296); event blacklist/whitelist for non-internal keys (5313, 5363-5371): blacklist wins if non-empty.
- `owner` param → event sent immediately as own `events=[e]` request under that device id via `_asDeviceId` (location fields nulled) (5344-5351, 3721-3745).

---


## 3. Request queue & event queue
#### Heartbeat (`_heartBeat` 9441-9528), `setTimeout` chain every `interval` (default 500ms; first call 1ms after construction 12005-12014; disabled by `Countly.noHeartBeat`)
Order per beat:
1. halted → stop chain. `_notifyLoaders`.
2. `ignore_visitor` → `hasPulse=false`, **stop chain** (restarted by `opt_in` 7241).
3. Process `Countly.q` (main instance only).
4. Session extend: if started && autoExtend && trackTime && `now-lastBeat > sui(60s)` → `session_duration(delta)`.
5. Event queue → request queue unless `test_mode_eq`: if `len<=eqs(100)` all in one `events` request; else splice first `eqs`. **One batch per beat.**
6. Log buffer flush if gathering and ≥ FLUSH_INTERVAL.
7. Tab store: `_takeBackWhenSendable(true)`; if cannot send and queue non-empty → `_leaveUnsentRequests`.
8. `_flushDeferredRequests`.
9. Backoff window check/expiry (9500-9514).
10. If not backoff, not offline, queue non-empty, `readyToProcess`, `now > failTimeout` (seconds), not `test_mode` → `_sendRequestFromQueue` (sends head only).

#### `_sendRequestFromQueue` (9680-9750) — single in-flight
- Bails (resolve false) on: offline, empty, `!readyToProcess`, backoff, `now<=failTimeout`, `!SCNetwork`, `_holding()` (tab collect/pause), `waitingToRetry`.
- `_dropOldRequests` first; then head = `queue[0]`, set `rr`, mark `requestOnItsWay`, save, POST to `/i`.
- Success: `_removeSentRequest` (shift; or `indexOf`/splice when tab store), `_checkBackoffConditions`, maybe `_fetchAfterMerge`, `_flushDeferredRequests`, `onSuccess`, then **microtask** `_sendNextRightAway` (continues only while `sendingUpTo` is still queued).
- Error: `failTimeout = now + 60s`; if tab store && `document.hidden` → `_handOver`.
- No retry counter, no max attempts.

#### Limits / drops
| Mechanism | Rule | Ref |
|---|---|---|
| Queue cap | on enqueue: `if (len > rqs) shift()` then push → can hold **rqs+1**; drops **oldest** | 9425-9428, 2678-2681 |
| Hand-over/take-over cap | `slice(-rqs)` (keeps newest rqs) | 11306-11308, 11522-11524 |
| `dort` (server `c.dort`, hours, default 0=off) | drops head requests with `timestamp < now - dort h`, only when about to send | 9665-9679, 2865 |
| Event queue | **no cap** | — |
| `_sendEventsForced` | flushes **all** events in one `events` request, ignoring `eqs` | 8856-8865 |

#### Backoff (`_checkBackoffConditions` 9534-9562), after each **successful** queue send
- Enabled unless `disable_backoff_mechanism` / `c.bom=false` (11949, 2871).
- Activate iff `lastRequestDuration(s) > bom_at(10)` AND `queueLen < rqs*bom_rqp(0.5)` AND request age `< bom_ra(24)h`.
- Then `isInBackoff=true`, `backoffEndTime = now + bom_d(60)s`, HC backoff counters++ (persisted).

#### Order sensitivity (9602-9645)
- Order-sensitive = request has `user_details` || `old_device_id` || `consent`.
- On enqueue: `_noteOrderSensitive([req], true)` → `sendingUpTo = req` (furthest back wins) and `_sendNextRightAway` immediately (bypasses heartbeat cadence; still gated by sender checks). Non-merge order-sensitive requests also `_announceChange()` to other tabs (9430-9432).
- `_mustWaitForQueue` (11481-11493): non-queue requests (sc, rc, ab, feedback, content…) are **deferred** while a merge request (`old_device_id` with `device_id === params.device_id`) is unsent here/in buffer/in shared storage, or while paused for another tab. Exempt: `send_request_queue`, `journey_trigger_send_request`, test_mode. Deferred list replayed by `_flushDeferredRequests`.
- After merge: server-config and remote-config refetch held (`serverConfigAfterMerge`/`remoteConfigAfterMerge`) until merge request sent (4697-4710, 9584-9595, 9726).

#### Unload / visibility
- **No `sendBeacon`, no `keepalive`** (0 hits). Unload work only moves data into storage.
- `track_sessions`: `beforeunload` → process async queue, `_sendEventsForced`, `end_session()` (6454-6460); focus/blur/pageshow/pagehide/visibilitychange toggle `_stop_time`/`_start_time` (6468-6502).
- Tab store listeners (11544-11560): `pagehide` (else `unload`) → `_handOver`; `pageshow` persisted & visible → `_takeHandedOver(true)`; `visibilitychange` hidden → `_sendWhenLeft`, visible → `_takeHandedOver(true)`.
- `_sendWhenLeft` (11328-11346): process `Countly.q`, `_sendEventsForced`, if cannot send → `_handOver`, else `_sendUpTo(last, true)` (drain whole queue now).

#### Offline mode / temp id
- Init `offline_mode:true` or stored `cly_id === "[CLY]_temp_id"` (with no stored real id/URL id/dev id) → `device_id="[CLY]_temp_id"`, `t=2`, persisted to `cly_id` (3340-3363).
- Runtime `enable_offline_mode` (4435-4453): removes all consents (no request), exits content, remembers `idBeforeOfflineMode`, sets temp id **in memory only** (not stored).
- Offline: requests still enqueued (stamped temp id); heartbeat & sender skip sending (9517, 9682); events still batched to RQ; no server config (2691); HC deferred (11776-11779); feedback/rating widgets refused.
- `disable_offline_mode(id?)` (4454-4499): id given & differs → dev-supplied, stored; else stored-or-generated UUID, stored as type 1. Then `_announceChange(id,t)`, `_takeBackWhenSendable(false)`, `_giveTemporaryIdRequestsToCurrentId` (rewrites `device_id` and `t` of every queued temp-id request, 4422-4434), deferred HC, server config, content.
- `change_id` while offline → `disable_offline_mode(newId)` (4638-4642).

#### Device-id change effects on queues (`change_id` 4632-4712)
- Queued requests keep the **old** device_id (stamped at enqueue). `_announceChange(newId, 0)` first.
- `merge=false`: process `Countly.q`, report view duration, `_sendEventsForced` (under old id), `userData.save(true)`, end_session(force), remove `cly_session`, clear timed events, remove all consents (no request), exit content zone; then switch id; if autoSessionTracking → `begin_session(…, force)`.
- `merge=true`: queue `{old_device_id}` (no consent check), order-sensitive.
- `clear_stored_id` at init: flush events under stored id, then remove `cly_id`, `cly_id_type`, `cly_session` (3104-3130).

#### Consent changes
- Never clear queues. `add_consent` → `_updateConsent` debounce 1000ms → `consent` request with every feature true/false (4014-4033, 4331-4370). `remove_consent` sends only if was opted in; `remove_consent_internal(…, false)` (offline/change_id) sends nothing (4384-4401).
- `opt_out` sets `ignore_visitor`+`cly_ignore=true`; queue kept but `_toRequestQueue` refuses new requests (9405-9408) and heartbeat stops.

#### Async queue `_processAsyncQueue` (9755-9818)
- Splices all of `Countly.q`. Items: function → call; array → optional leading app_key selects instance, then method name on instance, or `userData.*`, `content.*`, `feedback.*`, or `Countly.*`. Errors logged, skipped.
- Non-main instance leaves items not addressed to it and unshifts them back for the main instance.

#### Multi-tab coordination (tab store = sessionStorage; 11224-11643)
- Enabled when browser, `storage` not `"none"`, not a custom object, and sessionStorage writable (11224-11235). Set at init (3077).
- Per-tab queues: `cly_queue`/`cly_event` in **sessionStorage** under prefixed key (11263-11279). Shared localStorage `cly_queue` is only a **hand-over mailbox**.
- Opener copy (script-opened tab, nav type `navigate`) → per-tab queues reset to `[]` (3079-3082, 11566-11580).
- `_leaveUnsentRequests(forChangingTab)` (11298-11323): moves all but in-flight request into localStorage `cly_queue` (append, cap newest rqs); sets `waitingToRetry=true` unless forChangingTab (this tab then sends nothing until it takes them back).
- `_takeHandedOver(sendNow)` (11512-11539): clears `waitingToRetry`; prepends shared requests before own; cap; rewrites temp-id requests if real id; notes order-sensitive; also absorbs legacy shared `cly_event`.
- `_takeBackWhenSendable` only when visible, online, past failTimeout (11359-11363).
- Leader rule: on `storage` event for `cly_queue`, only a tab that is visible **and** `document.hasFocus()` takes over (11597-11598). No explicit leader election.
- Device/profile change protocol: changing tab writes localStorage `cly_handover = {"at":ms[,"id","t"]}` (11370-11403), collects for `COLLECT=500ms` (`collectUntil`, sender holds); others on `cly_handover` → `_leaveForChangingTab` (flush buffer, force events, leave all requests) and, if new id, adopt it and `_pauseForOtherTab` `PAUSE=2000ms` (`pausedUntil`). After collect, changing tab takes handed-over (or, if hidden, leaves its own) and sends. (477-482, 11409-11472)
- Non-tab-store mode: `storage` events mirror `cly_queue`/`cly_event` wholesale into memory (11600-11610).
- Other mirrored keys: `cly_remote_configs`, `cly_ignore`, `cly_config` (re-populate; apply `lg` only if present), `cly_id` (if different: leave + pause, adopt), `cly_id_type` (11612-11640).
- Global `storage` listener parses `e.key` as `[namespace/]app_key/key`, ignores non-localStorage areas, dispatches to matching instance (12188-12207).

#### Misc timers
| Item | Value | Ref |
|---|---|---|
| failTimeout | seconds, `fail_timeout` default 60 | 2922, 9722 |
| server config refresh | `SCInterval`h (4, `scui` min 4) | 2747-2749 |
| session cookie | `cly_session = now + 30*60` s | 4550, 9019 |
| consent debounce | 1000ms | 4020 |
| client hints buffer | 1000ms | 2634 |

---


## 4. Storage
#### Backend selection (`_getValueFromStorage` 11039-11080, `_setValueInStorage` 11089-11128, `_removeValueFromStorage` 11136-11171)
| `storage` config | Behaviour |
|---|---|
| `"default"` (default, 2961) | localStorage if `lsSupport` (probe `cly_testLocal` 11986-11993), else cookie |
| `"localstorage"` | localStorage; if unsupported → **nothing** (cookie fallback suppressed by `storage !== "localstorage"`) |
| `"cookie"` | `lsSupport=false` (2962-2964) → cookies, **except** request queue: non-tab-store save forces `useLocalStorage=true` (11267, 3094), and tab-store/hand-over use sessionStorage/localStorage directly |
| `"none"` | all get/set/remove no-op; push records in memory (9143-9171); no tab store |
| object with `getItem/setItem/removeItem` | used directly; **`setItem` receives raw value (not serialized)** (11106-11108) but `getItem` result is `deserialize`d except keys ending `cly_id` (11055-11057) |
| non-browser without object | storage disabled (11041) |

- Cookies: `key=value; expires=<+30 days>; path=/`; remove = expires −1 day (11018-11030, 11122, 11166). Value written raw unless it contains `;`, control chars, leading/trailing whitespace or starts with prefix → `"~cly~" + encodeURIComponent(value)` (2606, 11026-11027). Reader decodes only prefixed values (10985-11011).
- Serialization: `Countly.serialize` = `JSON.stringify` for objects, else value as-is; `deserialize` = `JSON.parse` with fallback to raw, `""` passthrough (12111-12140). Overridable per instance (`serialize`/`deserialize` config, 11981-11982). Keys ending `cly_id` are never deserialized (keeps numeric-looking ids as strings, 11075-11077).
- Errors swallowed silently (11079, 11125-11127, 11168-11170).

#### Namespacing (`_storageKey` 11215-11218, same logic inline 11047-11052)
- Key = `[stripTrailingSlash(namespace) + "/"] + app_key + "/" + key`. `useRawKey=true` skips prefix (only `_migrate`).

#### Keys
| Key | Holds | Written | Read |
|---|---|---|---|
| `cly_id` | device id string (or `"[CLY]_temp_id"`) | 3362, 4469, 4478, 4681 | 3102-3109, 3308, 9833 |
| `cly_id_type` | int 0-3 | 3363, 4470, 4479, 4682 | 3109, 3311, 9835 |
| `cly_queue` | request array (JSON). Tab store: per-tab in sessionStorage; localStorage copy = hand-over mailbox. Else localStorage (forced) | 11265/11267, 11310 | 3084, 3094, 11304, 11488, 11517 |
| `cly_event` | event array (JSON); sessionStorage when tab store, else per `storage` setting | 11275/11277 | 3086, 3096, 11533 (legacy shared) |
| `cly_session` | session expiry, unix seconds | 4550, 9019 | 4536, 9014 |
| `cly_handover` | `{"at":ms,"id"?,"t"?}` localStorage signal | 11382 | storage event 11635 |
| `cly_config` | server config JSON **string** (double-encoded: `JSON.stringify` then stored) `{c:{…},lg?}`; `ct` stripped; seeded from `behavior_settings` config if absent | 2998, 2735 | 2995 |
| `cly_remote_configs` | RC object | 4705, 6356 | 3099 |
| `cly_ignore` | opt-out bool | 7213, 7236 | 3012, 3066 |
| `cly_cmp_id` / `cly_cmp_uid` | `?cly_id=` / `?cly_uid=` URL params | 3290, 3292 | 5826-5827 |
| `cly_old_token`, `cly_token` | heatmap passed_data token; `cly_token` read-once (removed on read) | 3043, 10952 | 3041, 10960-10961 |
| `cly_fb_widgets` | rating widget ids | 7593 | 7506 |
| `cly_hc_error_count`, `cly_hc_warning_count`, `cly_hc_status_code`, `cly_hc_error_message`, `cly_hc_backoff_count`, `cly_hc_consecutive_backoff_count` | health check counters | 11812-11817, 11822, 11828, 11837-11838, 11863-11864 | 2986-2992 |
| `cly_push_endpoint`, `cly_push_vapid_key`, `cly_push_scope`, `cly_push_opt_out`, `cly_push_merged_ids`, `cly_push_session_token` (`{endpoint,deviceId}`) | push state | via `_setPushRecord` 9156-9162, 3594 | 9143-9148, 3416, 3606 |
| `cly_testLocal` (raw, unprefixed) | LS probe | 11987, 4102 | — |
| `cly_tab_check` (raw, sessionStorage) | tab-store probe | 11229 | — |

#### Migration (`_migrate` 11175-11209), run at init after ignore checks (3076)
- If raw key `namespace + "cly_id"` exists (note: namespace concatenated **without** `/`), copy `cly_id, cly_id_type, cly_event, cly_session`, `cly_queue` (filtered to `req.app_key === this.app_key`), `cly_cmp_id/uid` (if present), `cly_ignore` (if present) into prefixed keys; then remove raw **unnamespaced** keys `cly_id … cly_ignore`. Reads use `useLocalStorage=false` → cookie path (via `storage !== "localstorage"` branch).

#### Persistence across reloads
- Persisted: device id+type, queues (tab-scoped in sessionStorage → survive reload of the same tab; cross-tab via hand-over), session expiry (session continuity within 30 min across pages), server config, RC, opt-out, campaign ids, HC counters, push records.
- Not persisted: offline mode set at runtime, backoff state, `failTimeout`, consents (re-applied each load; `consent` request re-sent on add), timed events, deferred requests, client-hint buffer.
- `halt()` removes **unprefixed** legacy keys only (4101-4122) — prefixed live keys remain.

## 5. Device ID

Types (internal codes = wire `t`, stored `cly_id_type`) (442-454):

| name | code | public `DeviceIdType` | origin |
|---|---|---|---|
| DEVELOPER_SUPPLIED | 0 | yes | config `device_id`, `change_id`, `disable_offline_mode(id)` |
| SDK_GENERATED | 1 | yes | UUID generated |
| TEMPORARY_ID | 2 | yes | offline mode, id `"[CLY]_temp_id"` |
| URL_PROVIDED | 3 | no (reported as 0 by `get_device_id_type`) | `?cly_device_id=` |

`Countly.DeviceIdType` exposes only 0/1/2 (12179-12183). Constructor default type = SDK_GENERATED (11910).

Generation: `generateUUID()` pattern `xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx`, `y` ∈ {8,9,a,b} (640-644). Randomness is `Math.random()` (NOT crypto) via `replacePatternWithRandomValues`; `d` is constant per call so effectively `floor(Math.random()*16)` per nibble (654-661). `secureRandom()` (event/view ids) = 8 random hex + `Date.now()` decimal ms (626-633), also Math.random, despite the name. `_isUUID` regex (9846) is unused for resolution.

Init resolution (`_initialize`), in order:

0. `clear_stored_id: true` (3104-3130): if a stored non-temp `cly_id` exists, temporarily adopt it + stored type (default 0) and force-flush the event queue under it (3106-3119), then remove `cly_id`, `cly_id_type`, `cly_session`; `tempIdModeWasEnabled=false`.
1. Stored `cly_id` (not `[CLY]_temp_id`) → use it, type from `cly_id_type` (falsy → 0), offline mode OFF even if configured (3308-3318).
2. URL `cly_device_id=` → id, type 3 URL_PROVIDED, offline OFF (3320-3325).
3. Config `device_id` (numbers stringified, 3302-3305; empty/null ignored) → type 0, offline OFF (3327-3338).
4. `offline_mode` config OR stored id was `[CLY]_temp_id` → `"[CLY]_temp_id"`, type 2; offline forced ON if carried over (3340-3353).
5. Else `_getStoredIdOrGenerateId()` → generated UUID (type stays constructor default 1) (3355-3359, 9832-9839).

Then persists `cly_id` + `cly_id_type` (3362-3363); if not temp, rewrites queued temp-id requests (`device_id`, `t`) to the current id (3364-3366, 4422-4434). Stored id beats URL and config: a config `device_id` is ignored once anything is stored.

`change_id(newId, merge)` (4632-4712):
- Rejects non-string/empty (4634-4637). In offline mode → `disable_offline_mode(newId)` instead (4638-4642). Same id (`==`) → abort (4645-4648).
- Without merge, BEFORE switching: process async queue, `_reportViewDuration`, force-flush events, `userData.save(true)`, clear `_customData`, `end_session(null, true)` (forced → real `end_session=1`), remove `cly_session`, clear timed events, **remove ALL consents locally with NO consent request** (`remove_consent_internal(features,false)`), exit content zone, release push token (4650-4676).
- Switch: id stored, type → 0 DEVELOPER_SUPPLIED always (4677-4682).
- With merge: queue `{old_device_id: oldId}` (+ envelope with NEW `device_id`) (4685-4689). Server config + RC refetch deferred until that request is sent (4697-4711).
- Without merge: only if auto session tracking (`track_sessions` was called) → `begin_session(!autoExtend, true)` (forced) (4690-4693). But consents were just cleared, so under `require_consent` this begin_session is stashed, not sent, until consent re-given.
- `set_id` decides merge from current type (C1).

Offline / temp id:
- `enable_offline_mode()` (4435-4453): removes all consents (no request), offline ON, remembers previous id/type, id → `"[CLY]_temp_id"` type 2 in memory (storage NOT rewritten).
- While offline the heartbeat never sends the request queue (9517); requests still queue with `device_id="[CLY]_temp_id"`, `t=2`. Server config not fetched for temp id (2691-2695).
- `disable_offline_mode(id?)` (4454-4499): with a differing `id` → id, type 0, stored. Without → `_getStoredIdOrGenerateId()`; if that yields `[CLY]_temp_id` → fresh UUID; stored with type 1 if changed. Then queued temp requests rewritten to new id/`t` (4484), server config fetched. No `old_device_id` merge request is sent in either case.
- Quirk: when init started in offline mode (stored type 2) and `disable_offline_mode()` is called with no id, `_getStoredIdOrGenerateId` sets in-memory type from storage (= 2) before the UUID replacement; storage gets 1 but in-memory `t` stays 2 for the rest of the page (4473-4480, 9834-9836). Consents are not restored on disable.


## 6. Consent

Features (`featureEnums` 270-287), `Countly.features` = alphabetical (289-292, 12030): `apm, attribution, clicks, content, crashes, events, feedback, forms, location, push, remote-config, scrolls, sessions, star-rating, users, views` (16).

- `require_consent` config default false (11942). SC `cr` overrides it at any time (2825-2828) — server can turn consent requirement on/off after init; cached in `cly_config`.
- State: `_consents[feature] = {}` initially (11996-11999); `optin` true/false.
- `group_features({name: "f" | ["f",...]})`: creates `_consents[name]={features:[...]}`; existing names (incl. core) rejected as reserved (4234-4257). No built-in groups (the "activity"/"interaction" names are only a doc example, 4230-4231).
- `add_consent(f)`: array → recurse; group → `optin=true` + recurse into members; core → if not already opted in: set, `_updateConsent()`, then 1 ms later replay stashed `begin_session` / `track_pageview` (resetting `_lastView`), enter content zone, drain push (4331-4370). Unknown → error log.
- `remove_consent(f)` = `remove_consent_internal(f, true)`: core → `optin=false`; consent request only if it WAS opted in; content → exit zone; push → unsubscribe (4384-4418). **No session end, no queue purge, no view stop** — removing `sessions` leaves the session open (later session calls just no-op).
- `remove_consent_internal(features, false)` (silent, no request) is used by `change_id` w/o merge (4667) and `enable_offline_mode` (4442).
- `check_consent` / `check_any_consent` return true when consent not required (4263-4275, 4312-4326).

`consent=` request (`_updateConsent` 4014-4034): debounced — each call resets a 1000 ms `_consentTimer`; on fire queues `consent=JSON.stringify({<all 16 core features in alphabetical order>: true|false})` (full snapshot, not a diff; groups excluded). Sent regardless of `require_consent` value (add/remove always call it on a real change).

Gate map:

| feature | gates | line |
|---|---|---|
| sessions | begin/duration/end_session; `metrics` on rc fetch | 4517, 4566, 4591, 6324 |
| events | custom `add_event` keys (plus SC `cet`) | 4749 |
| views | `[CLY]_view` start + duration | 6647, 8985 |
| users | user_details, userData ops/save, orientation | 5855, 5901, 6091, 5798 |
| crashes | recordError, add_log | 8196, 6223 |
| attribution | recordDirectAttribution | 5825 |
| apm | report_trace | 6132 |
| location | location params vs `location=""` | 9047 |
| remote-config | rc fetch | 6327 |
| clicks/scrolls | `[CLY]_action`, linkClick | 4743, 6700, 6773 |
| feedback / star-rating / push | `[CLY]_nps`,`_survey` / `_star_rating` / `_push_action` | 4727-4747 |
| (none) | `enrollUserToAb`, `change_id` merge, `consent=` itself | 6378, 4686 |


## 7. Sessions

Config defaults (2919-2965, 458-471, 11929-11931): `use_session_cookie` true; `session_cookie_timeout` 30 min; `inactivity_time` 20 min; `session_update` 60 s; `interval` (heartbeat) 500 ms; `ignore_bots` true; `ignore_prefetch` true; `ignore_visitor` false; `enable_orientation_tracking` true; `track_domains` true; `force_post` true.

`begin_session(noHeartBeat, force)` (4505-4555), only if no session started in this page:
1. Orientation event (if enabled) (4519-4532).
2. `_lastBeat=now_s`, `_sessionStarted=true`, `_autoExtend=!noHeartBeat`.
3. Sends ONLY if `force || !use_session_cookie || cly_session missing || cly_session <= now_s` (4538): `_firstView=true` if null, `userData.save(true)`, queue `begin_session=1&metrics=JSON(_getMetrics())`. Otherwise (cookie alive, e.g. reload/new tab) the session silently continues — no request.
4. Always writes `cly_session = now_s + timeout*60` (4550).

Heartbeat (`_heartBeat` 9441-9528), every `interval` ms via `setTimeout` chain (9525-9527), started 1 ms after construct unless `Countly.noHeartBeat` (12005-12010); stops while `ignore_visitor` (9449-9453). If session started AND autoExtend AND trackTime and `now_s - lastBeat > session_update` (strict) → `session_duration(now_s - lastBeat)`, `lastBeat=now` (9461-9467). `session_duration` also calls `_extendSession` (4578): if `cly_session` expired → mark not started and `begin_session(!autoExtend)` (new session), then refresh cookie (9006-9020).

`end_session(sec, force)` (4585-4608): `sec = sec || (trackTime ? now_s - lastBeat : storedDuration)`; `_reportViewDuration()`; cookie on & not forced → `session_duration(sec)` only (session survives the unload for the cookie window); else `end_session=1&session_duration=sec`. `_sessionStarted=false`.

`track_sessions()` (4443-4526): `autoSessionTracking=true`, `begin_session()`, `_start_time()`; listeners:
- `beforeunload` → process async queue, flush events, `end_session()` (non-forced) (4454-4460).
- `focus`, `blur`, `pageshow`, `pagehide`, `focusin`/`focusout` (if supported), `visibilitychange` (+moz/webkit/ms prefixes) → `onchange`: `document[hidden] || !document.hasFocus()` ? `_stop_time` : `_start_time` (4463-4502).
- Inactivity: `mousemove`, `click`, `keydown`, `scroll` reset counter (and `_start_time` if counter had reached the limit); `setInterval` 60000 ms increments counter, `>= inactivity_time` → `_stop_time` (4507-4525).
- `_stop_time` (6419-6426): `trackTime=false`, `storedDuration = now - lastBeat`, `lastViewStoredDuration = now - lastViewTime`. `_start_time` (6430-6439): restores `lastBeat = now - storedDuration` (paused time excluded), same for view time, then `_extendSession` (may start a new session if cookie expired while hidden).

Manual sessions: `begin_session(true)` disables heartbeat extension; developer sends `session_duration`/`end_session`. change_id w/o merge only auto-restarts a session in auto mode (4690-4693).

`metrics` JSON (`_getMetrics` 9908-9986). Start from deep copy of config `metrics` (developer values win; each key only filled if absent):

| key | source | line |
|---|---|---|
| `_app_version` | `app_version` | 9912 |
| `_ua` | `navigator.userAgent`, fallback `brand:ver,... [mobi ]platform` from userAgentData | 9913, 1026-1061 |
| `_resolution` | `"WxH"` from `screen`, iOS (`navigator.platform` iPad/iPhone/iPod) ×DPR | 9916-9920, 9992-10026 |
| `_density` | `devicePixelRatio` | 9923-9925 |
| `_locale` | `navigator.language` (+ legacy fallbacks) | 9928-9931 |
| `_os` | `userAgentData.platform`; else hints platform; Windows hint → `"Windows"` | 9932-9934, 9941-9943, 9957-9958 |
| `_os_version` | hints `windowsVersion` ("11" if platformVersion major ≥13 else "10") or `platformVersion` | 9944-9947, 1070-1079 |
| `_device` | hints `model` | 9948-9950 |
| `_device_type` | `"mobile"` if `userAgentData.mobile` or phone regex; `"tablet"`; `"desktop"` | 9935-9939, 1172-1201 |
| `_browser`, `_browser_version` | hints: first non-GREASE, non-Chromium brand of `fullVersionList` (fallback brands, then allow Chromium); else UA regex order Edg/OPR/Chrome/Firefox/Version..Safari | 9951-9956, 1095-1127, 9866-9902, 9976-9980 |
| `_store` | usable `document.referrer` | 9981-9983 |

No `_os` / `_os_version` is derived from the UA string (only from UA-CH). No `_carrier`, no `_manufacturer`.

UA client hints: high-entropy request `["platform","platformVersion","architecture","bitness","model","uaFullVersion","fullVersionList"]`, prefetched at module load (1087-1091, 1148-1151). At construct, `_pendingRequestBuffer=[]` holds every queued request until hints resolve or 1000 ms safety timeout (2625-2634); on flush, buffered `begin_session` requests get `metrics` recomputed (2659-2684). Non-browser → no buffering (2612-2615).

Ignore rules:
- `_checkIgnore` (8303-8313): `ignore_prefetch` && `visibilityState==="prerender"` → ignore; `ignore_bots` && bot regex matches `navigator.userAgent` OR the userAgentData string (1209-1222; list includes `HeadlessChrome`, `Lighthouse`, `Googlebot`, `bingbot`, `Yandex`, ...).
- `ignore_visitor` also set by empty `url` (3008-3011), stored `cly_ignore` (3012-3015), heatmap mode (3058-3060). Effect: no heartbeat (9449), `_toRequestQueue` and `_add_cly_events` drop everything (9405, 5296), server config not fetched (3067-3075). Not a consent mechanism and sends nothing.
- `ignore_referrers`: array of substrings; only affects `referrer` view segment and `_store` (10056-10064); non-array → `[]` (3005-3007).

## 8. Browser APIs

| API | Used for | Line(s) | Fallback if absent |
|---|---|---|---|
| XMLHttpRequest | **all** browser requests (`isBrowser` ⇒ XHR); always POST (GET branch dead: `method` initialised "POST") form-urlencoded; `xhr.timeout`=30 s | 10504-10507, 10520-10641 | none |
| fetch + AbortController | non-browser (worker/Node) requests; connection-test probes (`cache:no-store`, `credentials:omit`, cors/no-cors, redirect manual); SW reporting | 10697-10828, 2014-2070, sw:711-772 | probe w/o AbortController uses own deadline (2020-2034); SW rejects if no fetch |
| navigator.sendBeacon / keepalive | **not used** | — | unload sends via XHR on `beforeunload`/visibility hidden |
| localStorage | default store, keys `[namespace/]app_key/cly_*`; also cross-tab queue (`cly_queue` handover, `cly_handover`) | 11040-11170, 11310, 11382 | cookie store (`storage:"cookie"` or LS test fails, 2962, 4125) |
| document.cookie | fallback store; 30-day expiry, `path=/`, encoded prefix for unsafe values | 10985-11030, 11122 | none |
| sessionStorage | per-tab request/event queues (`_tabStore`) | 11220-11260 | queues in localStorage |
| `storage` event | cross-tab sync of cly_id, cly_ignore, cly_config, etc.; key parsed `ns/app_key/key` | 12189-12207, 11615+ | — |
| custom storage object | `storage: {getItem,setItem,removeItem}` dev-provided | 11053-11056 | — |
| indexedDB | SW only: pending clicks + config | sw:107-163 | in-memory |
| MutationObserver | password field `type` changes | 6850-6863 | skipped (still type check) |
| IntersectionObserver / ResizeObserver | not used | — | — |
| history.pushState/replaceState, popstate, hashchange | **not used** — SPA views must call `track_pageview` | — | — |
| postMessage / `message` | feedback iframe, content iframe, SW (`navigator.serviceWorker` message) | 7957, 8670, 3446 | — |
| iframe creation | feedback (3 variants), content | 7876, 8712, 8894 | — |
| beforeunload | end_session, scroll flush | 6454, 6745 | — |
| pagehide/pageshow/unload | tab handover (`pagehide` else `unload`), time tracking | 11545-11552, 6481-6482 | unload |
| visibilitychange (+moz/webkit/ms) | session timing; send-when-left / take handover | 6488-6502, 11553 | focus/blur |
| focus/blur/focusin/focusout, mousemove/keydown/click/scroll | inactivity reset / time tracking | 6477-6516 | — |
| resize | orientation re-report (200 ms debounce), iframe resize | 4525, 7961, 8688 | — |
| error / unhandledrejection | crash capture | 6174, 6201 | — |
| navigator.userAgentData (+getHighEntropyValues) | UA string fallback, client hints prefetch, mobile→phone, `_os` | 1026-1164, 1172-1180, 2618-2624, 9932 | navigator.userAgent |
| crypto.subtle.digest + TextEncoder | `checksum256` with salt | 925-935, sw:694-702 | **none** (throws/rejects) |
| crypto.getRandomValues | **not used** — ids from `Date + Math.random` despite "crypto-safe" comment | 626-659 | — |
| Notification, PushManager, ServiceWorker API | push | 9076-9092, 4893-4942 | `unsupported` |
| BroadcastChannel | not used | — | — |
| performance.getEntriesByType("navigation") | opener-copy detection | 11571-11576 | `performance.navigation.type` |
| Promise | everywhere (prepareParams always returns Promise) | 729-746 | **required** (no polyfill) |
| async/await | babel regenerator (`_regenerator`, `_asyncToGenerator`) | 5489+ | transpiled |
| Blob / File / FormData / FileReader / atob | profile picture | 6806-6835, 10642-10687, 945-958 | `Buffer` for atob; File for Blob |
| URL / URLSearchParams | push scopes; content filter params | 3976, 4952, 8641 | try/catch returns input (URL); URLSearchParams none |
| matchMedia, getComputedStyle | content theme | 8447-8462 | null theme |
| screen.width/height, devicePixelRatio, innerWidth/Height | resolution, density, content/widget geometry | 9992-10025, 9923 | — |
| window.open(…,"noopener") | content links | 8801 | — |
| attachEvent | old-IE listener fallback | 999-1001 | — |
| WeakMap / Set / Object.values / Array.prototype.includes / padStart / Array.from | private fields, journey ids, internals | 2604, 11972, 313, 3057, 931 | none |
| navigator.battery / onLine, document.hasFocus, canvas WebGL | crash metadata | 8251-8278 | skipped |

Implied floor: ES5 syntax output with babel helpers (private fields → WeakMap, async → regenerator), but runtime **requires** Promise, WeakMap, Set, Object.values, Array.prototype.includes/find, String.padStart (salt only), TextEncoder+SubtleCrypto (salt only), AbortController (non-browser fetch path). Comments still claim IE11 (`parseUrlParts` 1397-1398, xhr.timeout IE11 10574) — IE11 lacks Promise/Object.values/includes, so it is not actually supported without polyfills. Transport: XHR in pages, fetch in workers — not a fetch-with-XHR-fallback.

---


## 9. Internal limits & truncation

#### Defaults (`configurationDefaultValues` :458-472)
BEAT_INTERVAL 500 ms · QUEUE_SIZE 1000 · FAIL_TIMEOUT_AMOUNT 60 s · INACTIVITY_TIME 20 min · SESSION_UPDATE 60 s · MAX_EVENT_BATCH 100 · SESSION_COOKIE_TIMEOUT 30 min · MAX_KEY_LENGTH 128 · MAX_VALUE_SIZE 256 · MAX_SEGMENTATION_VALUES 100 · MAX_BREADCRUMB_COUNT 100 · MAX_STACKTRACE_LINES_PER_THREAD 30 · MAX_STACKTRACE_LINE_LENGTH 200.
Other fixed caps: user `picture` 4096 (:5875); HC `em` 1000 (:11782); log gathering batch 100/min 10/max buffer 500/flush 60 s/msg 4096 (:345-354); CT 32 rows/8192 B/256 char detail/10 s probe (:1609-1614); push seen-ids 20, merged-ids 20 (:555-556); tab handover COLLECT 500 ms/PAUSE 2000 ms (:477-482); request timeout 30 s (:11967); client-hints buffer 1 s (:2629-2634); probe `GET` length ≥2000 ⇒ POST (:10558).

#### Helpers
- `makeJsonSafe(v)` (:839-855): bigint → string; non-objects as-is; objects deep-copied via `JSON.parse(JSON.stringify(v, bigint→string))`; unencodable (cycles) ⇒ ERROR log + `undefined`. Functions/undefined members silently dropped by JSON; Date → ISO string.
- `truncateObject(obj, keyLim, valLim, segLim)` (:867-892): if >segLim own+inherited enumerable keys, keep the FIRST segLim in `for…in` order (rest silently dropped, no log); per key: `makeJsonSafe` (unencodable ⇒ key skipped), key `truncateSingleValue(keyLim)`, value `truncateSingleValue(valLim)`. Nested objects/arrays are NOT truncated internally. Falsy obj ⇒ `{}` (so `undefined` segmentation becomes `{}`). Key collisions after truncation: later wins.
- `truncateSingleValue(v, lim)` (:902-914): number → stringified for length test; if `len > lim` returns `substring(0,lim)` (**a long number becomes a string**), else returns original value unchanged (number stays number). Non-string/number returned as-is. Truncation by UTF-16 code units (can split surrogate pairs). DEBUG log only.

#### Where applied
| API | key limit | value limit | seg-count | line |
|---|---|---|---|---|
| `_add_cly_events` (all events) | key → lkl unless key ∈ internal enum list (:304-313) | seg values lvs | lsv | :5319-5325 |
| `start_event` / `cancel_event` / `end_event` key | lkl | — | — | :5735, :5754, :5775 |
| `user_details` name/username/email/organization/phone/gender/byear | — | lvs | — | :5870-5877 |
| `user_details.picture` | — | 4096 | — | :5875 |
| `user_details.custom` | lkl | lvs | lsv | :5879 |
| `userData.set/set_once/increment/increment_by/multiply/max/min/push/push_unique` (`increment` key only) | lkl | lvs | — | :5952-6072 |
| `report_trace` name | lkl | — | — | :6141 |
| `report_trace` `app_metrics` | lkl | lvs | lsv | :6142 — **bug: payload field is `apm_metrics` (:6133), so metrics are never truncated** |
| `add_log` breadcrumb | — | lvs; ring buffer of lbc (≤0 ⇒ not kept) | — | :6225-6233 |
| `track_pageview` page name | lkl | — | — | :6554 |
| `track_pageview` segments / viewSegments | lkl | lvs | lsv | :6591, :6638 |
| click segments (`track_clicks`) | lkl | lvs | lsv | :6710 |
| scroll segments | lkl | lvs | lsv | :10927 |
| `recordError` stack | if `len > ltl*ltlpt`: keep first ltlpt lines, each ≤ ltl chars | — | — | :8224-8238 |
| `recordError` custom segments | lkl | lvs | lsv | :8269 |
| global content segmentation | reserved-key check on raw & lkl-sliced key; array items lvs | lvs | lsv | :8364-8386 |
| health check error message | — | 1000 | — | :11782 |
Note: `makeJsonSafe` also applied in `userData.set` and `_change_custom_property` (:5947, :5906). Internal-key exemption from key truncation uses exact enum match (:5319).


## 10. Test setup

- `package.json`: `test` = `cypress run`; `test:consumers` = `npm --prefix test/consumers test`; devDeps cypress 15.21.0, cypress-localstorage-commands, jsdoc.
- `cypress.config.js`: `userAgent: "abcd"`; `setupNodeEvents` tasks: `startServer` (Node http on :9000, CORS *, records `{method,url,headers,body}`, answers `{"result":"Success"}`, or for `/o/sdk/content` a canned `{html:"http://test/_external/content?id=111&uid=tester&app_id=222", geo:{l:{x:282,y:56,w:303,h:300}, p:{x:62,y:325.5,w:288,h:216}}}`), `stopServer`, `setResponseDelay`, `getRequests`, `clearRequests`, `sha256`.
- `cypress/support/e2e.js` → `commands.js`; `index.js` also imports `lib/countly.js`. `plugins/index.js` empty stub.
- `support/helper.js`: `haltAndClearStorage`, `waitingQueues` (reads `localStorage[app_key/cly_queue]`), `interceptAndCheckRequests` (`cy.intercept(type, url+endpoint+"*")`), `testNormalFlow(Int)`, event fixtures, waits (100/550/4000/10000 ms).
- `support/commands.js`: assertion commands `check_commons`, `check_request_commons`, `check_crash`, `check_session`, `check_event`, `check_view_event`, `check_scroll_event`, `check_user_details`, limit checks; `fetch_local_request_queue` / `fetch_local_event_queue` read `localStorage[key]` (handed-over) **concatenated with** `sessionStorage[key]` (tab store) (commands.js:341-367).
- `support/push_worker.js`: fake SW global (`fakeClient` with structuredClone'd messages, manual timers) to evaluate `countly_sw.js` source and drive handlers.
- `support/sdk-modules/{ConnectionTest,Constants,Platform,Utils}.js`: ES-module source copies used by `bridged_utils` tests.
- `support/integration_helper.js`: `queryExtractor`, `triggerStorageChange` (dispatches synthetic StorageEvent).
- Fixtures: HTML pages (base, click_test, scroll_test{,_2,_3}, session_test_*, crash_handlers, multi_instance, async_queue_*, referrer, user_agent), `countly_sw-26.8.0.js` (previous-version worker for compat), `released_workers.json`, `variables.json`.
- `test_workers/worker.js`, `worker_for_test.js`: `importScripts("../lib/countly.js")`, init, `onmessage` → add_event / track_pageview / begin/end_session (web worker tests).
- `test/consumers/*.test.mjs` (node:test, serial): packaging only — browser (classic script, async snippet stub, Boomerang plugin, ESM side-effect import, import maps, classic/module workers via playwright-core+Chrome), bundlers (webpack/rspack/rollup/parcel/vite/esbuild: default/namespace/require/deep imports, single copy), compiled (TS esModuleInterop on/off, Babel; .d.ts with node10/bundler/node16; typo detection), frameworks (Next 16 App/Pages router SSR+browser, Vite SSR), runtimes (Node ESM/CJS, JSON.stringify of SDK, Deno, Bun per CI), test-runners (Jest+jsdom, Vitest+happy-dom).
- CI (`.github/workflows/node.js.yml`): `npm test` (Cypress) on Node 20/22/24; consumers on Node 22/24/26 + Deno 2 + Bun. Others: codeql, documentation, ci-report, release_notice.
- `examples/`: example_apm(.html,_async), example_async, example_quick_async (+quick_loader), example_sync, example_gdpr, example_helpers, example_fb, example_formdata, example_ga_adapter, example_multiple_instances, example_remote_config, example_web_push + example_custom_sw.js, example_web_worker + worker.js, examples_feedback_widgets, mpa/ (multi-page + worker), Angular/main.ts, react/, Symbolication/, create_examples.py.

Spec list (`cypress/e2e`, 49):
| spec | purpose |
|---|---|
| async_queue | `Countly.q` processing |
| behavior_settings | server-config (SC) filters (event/segment/user-prop black/whitelists) |
| bridged_utils | ES-module util copies vs bundle |
| connection_test | connection-test probe URL building |
| consents | consent gating & consent requests |
| content_filter | content filter callback (local :9000 server) |
| content_proxy_path | content URL rebasing + `provided_url` |
| content_segmentation | global content segmentation |
| content_theme | `th` param for content/feedback |
| content_zone | exiting content zone |
| crashes | error capture |
| device_id / device_id_change / device_id_init_scenarios | id init with cookies, change/merge, first-init matrix |
| events | custom events |
| fake_request_handler | `fake_request_handler` test hook |
| feedback_widget_provided_url | feedback widget URL params |
| forms | track_forms / collect_from_forms sensitive-field rules |
| health_check | HC request & counters |
| heatmaps | scrolls (MPA/SPA), clicks, DOM-restricted clicks via fixture pages |
| integration | full flow in `test_mode` reading queue |
| internal_limits | key/value/segment truncation |
| log_gathering | `lg` directive |
| manual_widget_reporting | recordRatingWidgetWithID / reportFeedbackWidgetManually |
| multi_instance / multi_tab / storage_change | instances; tab handover; storage event sync |
| namespace | storage namespace |
| paused_time | background time |
| remaining_requests | queue remaining |
| remote_config | RC callback |
| reponse_validation | response validators |
| request_backoff | backoff (local server, 53 tasks) |
| salt | checksum256 (cy.intercept + sha256 task) |
| sdk_behavior, sdk_info | misc behaviour; name/version API |
| sessions | session lifecycle via fixture pages |
| storage | storage modes |
| up_order | user-property op order |
| upload_user_profile_picture | multipart upload (cy.intercept) |
| user_agent, user_details, utm, view_utm_referrer, views | UA, user details, UTM, view+referrer, view ids |
| web_push / web_push_sw | page push API; SW via fake global + version compat |
| web_worker_queues / web_worker_requests | worker queues; worker fetch intercept |

Mocking verdict: **no test hits a real Countly server.** Mechanisms: (1) `test_mode` (request queue never processed) + assert on stored queue in local/sessionStorage (majority); (2) `fake_request_handler` init option short-circuits `_makeNetworkRequest` returning `{status,responseText}` (10473-10503) — 36 usages; (3) `cy.intercept` on dummy hosts (`your.domain.count.ly`, `test.count.ly`) for salt, upload, web-worker, HC; (4) local Node echo server on :9000 via `cy.task` for backoff/content/HC (requests read back with `getRequests`). URLs are placeholder hosts (`your.domain.count.ly` ×110).

## 11. Size by feature area
| area | lines | ~LOC |
|---|---|---|
| UMD header | 1-48 | 50 |
| babel helpers | 50-267 | 220 |
| constants/enums | 268-602 | 335 |
| utilities (ids, timestamps, getConfig, params/checksum, truncation, base64) | 603-958 | 355 |
| DOM helpers + UA / client hints / bot detection / coords / loadFile | 960-1290 | 330 (UA ≈ 1026-1229, 205) |
| loader UI, URL parsing, safe-URL, form-sensitivity heuristics | 1290-1607 | 320 |
| connection test | 1608-2083 | 475 |
| WeakMap decls | 2084-2439 | 355 |
| constructor field init + client hints | 2440-2689 | 250 |
| server config (fetch, CT runner, populate) | 2690-2918 | 230 |
| `_initialize` | 2919-3396 | 480 |
| push (3 blocks: 3410-4013, 4772-5270, 9076-9403) | — | ~1,430 |
| consent, halt, device id, offline mode, sessions | 4014-4721 | 710 |
| events, filters, journeys, timed events, orientation, attribution | 4722-4771, 5271-5852 | 630 |
| user details / userData | 5853-6129 | 275 |
| APM + crashes (6130-6242, 8175-8302) | — | 240 |
| remote config | 6243-6418 | 175 |
| time/track_sessions | 6419-6532 | 115 |
| views, clicks, scrolls, links (+ scroll procs 10897-10942) | 6533-6793 | 305 |
| profile picture, forms, collect_from_forms/facebook, opt-out/in | 6794-7257 | 465 |
| feedback / ratings / widgets (+ processWidget 8871-8953) | 7258-8174 | 1,000 |
| content zone | 8303-8870 | 570 |
| view duration, extend session, prepareRequest | 8954-9075 | 120 |
| request queue, heartbeat, backoff, send loop, async queue | 9404-9831 | 430 |
| device id gen, UA, metrics, resolution, referrer | 9832-10079 | 250 |
| logs (internal + gathering) | 10080-10446 | 365 |
| network (XHR/fetch, image upload, validators) | 10447-10896 | 450 |
| token/cookie/storage + migrate | 10943-11262 | 320 |
| queue persistence + multi-tab handover | 11263-11672 | 410 |
| `_internals` | 11673-11769 | 95 |
| health check | 11770-11866 | 97 |
| constructor defaults + start | 11867-12026 | 160 |
| statics / module surface | 12028-12227 | 200 |

Other files: `lib/countly_sw.js` 1,197 lines; `lib/countly.d.ts` 751 lines.


## Appendix: quirks and shipped bugs
- `getConfig` ignores globals whenever a non-empty config object is passed (:694-703).
- `behavior_settings` only seeds storage once; stored `cly_config` always wins afterwards (:2995-2999).
- Server config keys are sticky: missing key ≠ reset (:2796-2913); halt does not clear `cly_config`.
- SC fetch is `forced` (survives `networking:false`); health check is not (:2745, :11808).
- Blacklist presence disables whitelist for events, segments and user props (:5364-5369, :5391-5401, :5427-5432).
- `truncateSingleValue` turns over-long numbers into strings (:904-910); `truncateObject` drops extra seg keys silently and doesn't recurse (:870-889).
- `report_trace` truncates the wrong field (`app_metrics` vs `apm_metrics`) (:6133, :6142).
- Hash-based `passed_data` prefix is the mangled literal `"this.#cly:"` (:3024).
- Queue cap check is `length > cap` before push ⇒ effective max cap+1 (:9425-9428).
- HC counters count the SDK's own WARNING/ERROR log calls and reset before the HC send succeeds (:10081-10085, :11806).
- `test_mode_time` is a live test hook stamping every request timestamp (:9061).

