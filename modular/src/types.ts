/**
 * The plugin contract (design/modular-sdk.md §3). Plugins import only these
 * types from the core, never a runtime value, so an unimported plugin can't be
 * pulled into a bundle through the core (D15, D21).
 */

export interface CoreConfig {
  /** App key from the Countly dashboard. */
  app_key: string;
  /** Server URL, e.g. `https://countly.example.com`. */
  url: string;
  /** Your own user id instead of a generated one. A stored id wins. */
  device_id?: string;
  app_version?: string;
  /** Enables `checksum256` request signing with the app's salt. */
  salt?: string;
  /** Max queued requests per tab before the oldest are dropped (default 1000). */
  queue_size?: number;
  /** Max events per request (default 100). */
  max_events?: number;
  /** How long events wait to be batched, in ms (default 500). */
  event_flush_ms?: number;
  debug?: boolean;
}

export type SegmentValue = string | number | boolean | Array<string | number | boolean>;

/** An event as a plugin hands it to the core; the core stamps the time. */
export interface CountlyEvent {
  key: string;
  count?: number;
  sum?: number;
  /** Duration in seconds. */
  dur?: number;
  segmentation?: Record<string, SegmentValue>;
  /** Event id; generated when absent. A view's duration reuses its view's id. */
  id?: string;
  /** Id of the previous view, on a view event. */
  pvid?: string;
}

export type Params = Record<string, string>;

/**
 * The consent feature a write belongs to (reference gate map, `:4517` ff.).
 * `''` means the write is not a feature (e.g. the `consent=` request itself).
 */
export type Feature = string;

/** A value passes (possibly modified); `null` drops it. */
export type Verdict<T> = T | null;

export interface Interceptor {
  event?(e: CountlyEvent, ctx: { feature: Feature }): Verdict<CountlyEvent>;
  request?(p: Params, ctx: { feature: Feature }): Verdict<Params>;
}

export interface PluginStorage {
  get(key: string): string | null;
  set(key: string, value: string): void;
  remove(key: string): void;
}

export interface Logger {
  debug(...args: unknown[]): void;
  warn(...args: unknown[]): void;
  error(...args: unknown[]): void;
}

export interface DeviceIdChange {
  /** True when the old id's profile is merged into the new one. */
  merge: boolean;
}

/** Core hooks and their arguments. Any other name is a plugin signal (`emit`). */
export interface Hooks {
  start: [];
  pageHidden: [];
  deviceIdChanging: [DeviceIdChange];
  deviceIdChanged: [DeviceIdChange];
}

export type HookName = keyof Hooks;

export type HookArgs<H extends string> = H extends HookName ? Hooks[H] : [];

export interface Host {
  readonly config: Readonly<CoreConfig>;
  /** The plugin's own storage, under `cly/<app_key>/<plugin>/`. */
  readonly storage: PluginStorage;
  /** Queues a request through the interceptor chain; false if it was dropped. */
  enqueue(params: Params, feature: Feature): boolean;
  /** Records an event through the interceptor chain; false if it was dropped. */
  addEvent(e: CountlyEvent, feature: Feature): boolean;
  /** Batches pending events into the queue now, ahead of the next request. */
  flush(): void;
  /** Lower `order` runs first. Consent is 0, server config 10 (D17). */
  intercept(i: Interceptor, order: number): void;
  /**
   * `start` runs once the SDK is live in a browser: touch the DOM there, not in
   * `setup`. `pageHidden` runs before the core flushes on pagehide.
   * `deviceIdChanging` runs in the tab changing the id, before the switch: what
   * a handler queues (or the promise it returns settles on) goes out under the
   * old id. `deviceIdChanged` runs in that tab after the switch.
   * Any other name is a signal another plugin may `emit`; it may never fire.
   */
  on<H extends string>(hook: H, fn: (...args: HookArgs<H>) => void | Promise<unknown>): void;
  /** Fires a plugin signal (not a core hook name) for whoever listens. */
  emit(signal: string): void;
  /** Runs `fn` while holding a cross-tab lock named for this app. */
  exclusive(name: string, fn: () => void | Promise<void>): Promise<void>;
  /** The current device id. */
  deviceId(): string;
  /**
   * Whether a write of `feature` would pass the interceptor chain now
   * (consent, server config). For plugins that talk to the server directly,
   * outside the queue. Nothing is written. False while inert.
   */
  allowed(feature: Feature): boolean;
  /** False when the instance is inert: `start` will never run. */
  readonly live: boolean;
  now(): number;
  readonly log: Logger;
}

export interface Plugin<Name extends string = string, Api = unknown> {
  /** Also the key of the plugin's API on the instance: `countly.<name>`. */
  readonly name: Name;
  /** Names of plugins that must be installed too (D18). */
  readonly requires?: readonly string[];
  /** Registers hooks and interceptors and returns the public API. No DOM here. */
  setup(host: Host): Api;
}

export type PluginApis<P extends readonly Plugin[]> = {
  [K in P[number] as K['name']]: K extends Plugin<string, infer A> ? A : never;
};
