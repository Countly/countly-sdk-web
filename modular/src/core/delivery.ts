/**
 * Request queue, event batching and multi-tab delivery (D5, D6), ported from
 * the slice-1 Rust core. All I/O goes through `Env`, so it runs and is tested
 * in Node.
 *
 * Each tab owns its queue under `q/<tab>` and is the only writer of that key.
 * One tab at a time is the leader (the host holds a Web Lock for it) and is
 * the only one that sends. It reads every tab's queue, sends in timestamp
 * order, and acknowledges by writing `ack/<tab>`; the owning tab trims its
 * queue when it sees the ack. A request in flight when the leader dies is sent
 * again by the next leader: delivery is at-least-once.
 */

import type { Logger, Params } from '../types.js';
import { finalize, form, hourDow } from './wire.js';

/** A tab whose lock is gone this long is closed, not reloading. */
export const DEAD_TAB_GRACE_MS = 10_000;
const MAX_BACKOFF_MS = 300_000;

export interface Env {
  now(): number;
  /** Storage, keys relative to the app's prefix. */
  get(key: string): string | null;
  set(key: string, value: string): void;
  remove(key: string): void;
  /** POSTs a form body to `/i`. Status 0 means no HTTP answer. */
  send(body: string): Promise<{ status: number; hasResult: boolean }>;
  /** Call `tick` at or after this instant; replaces any earlier wake. */
  wake(at: number): void;
  random(): number;
  log: Logger;
}

export interface DeliveryConfig {
  salt?: string;
  queueSize: number;
  maxEvents: number;
  eventFlushMs: number;
}

/** One queued request: params fixed at enqueue; `rr` and checksum at send. */
export interface Req {
  /** Per-tab sequence number: the unit the leader acks. */
  s: number;
  /** Enqueue time: the cross-tab send order. */
  t: number;
  /** Encoded, key-sorted params. */
  b: string;
}

/** A stamped event, as it goes into `events=[...]`. */
export type StampedEvent = Record<string, unknown>;

interface TabView {
  queue: Req[];
  ack: number;
  events: StampedEvent[];
  deadSince?: number;
}

export const keys = {
  queue: (tab: string) => `q/${tab}`,
  ack: (tab: string) => `ack/${tab}`,
  events: (tab: string) => `ev/${tab}`,
};

function readJson<T>(v: string | null, fallback: T): T {
  if (v === null) return fallback;
  try {
    return JSON.parse(v) as T;
  } catch {
    return fallback;
  }
}

/**
 * 2xx with a truthy `result` is delivered (`:10838`). 4xx other than 429 can
 * never succeed on retry, so it is dropped (D5). Anything else retries,
 * including a 2xx without `result` (captive portal, proxy page).
 */
export function classify(status: number, hasResult: boolean): 'delivered' | 'rejected' | 'retry' {
  if (status >= 200 && status < 300 && hasResult) return 'delivered';
  if (status === 429) return 'retry';
  if (status >= 400 && status < 500) return 'rejected';
  return 'retry';
}

export class Delivery {
  private tab: string | null = null;
  private own: Req[] = [];
  private nextSeq = 1;
  private events: StampedEvent[] = [];
  private firstEventAt: number | null = null;

  private leader = false;
  private tabs = new Map<string, TabView>();
  private inFlight: { id: number; tab: string; s: number } | null = null;
  private retryAt = 0;
  private failures = 0;
  private nextSendId = 1;
  private lastTs = 0;
  private lastWake: number | null = null;

  constructor(
    private env: Env,
    private cfg: DeliveryConfig,
    /** Base params stamped on every request at enqueue (`:9025`). */
    private base: () => Params,
  ) {}

  /** This tab's id is known: merge what it stored before a reload. */
  setTab(tab: string) {
    this.tab = tab;
    const ack = Number(this.env.get(keys.ack(tab)) ?? 0);
    const stored = readJson<Req[]>(this.env.get(keys.queue(tab)), []).filter((r) => r.s > ack);
    // Never reuse a sequence number the leader may already have acked.
    const seq = Math.max(ack, ...stored.map((r) => r.s));
    const fresh = this.own.map((r, i) => ({ ...r, s: seq + 1 + i }));
    this.own = [...stored, ...fresh];
    this.nextSeq = seq + 1 + fresh.length;
    const storedEvents = readJson<StampedEvent[]>(this.env.get(keys.events(tab)), []);
    if (storedEvents.length) {
      this.events = [...storedEvents, ...this.events];
      this.firstEventAt ??= this.env.now();
    }
    this.cap();
    this.persistQueue();
    this.persistEvents();
    this.finish();
  }

  /** Queues a request. Pending events stay batched; call `flush` first to send them ahead. */
  enqueue(params: Params) {
    this.enqueueRaw(params);
    this.finish();
  }

  /** Stamps time, and an id unless given (field order as `_add_cly_events`, `:5326`). */
  addEvent(e: Omit<StampedEvent, 'timestamp' | 'hour' | 'dow'>) {
    const ts = this.uniqueTs();
    const { hour, dow } = hourDow(ts);
    const { id, ...rest } = e;
    this.events.push({ ...rest, timestamp: ts, hour, dow, id: typeof id === 'string' && id ? id : this.newId(ts) });
    this.firstEventAt ??= this.env.now();
    if (this.events.length >= this.cfg.maxEvents) this.flushEvents();
    else this.persistEvents();
    this.finish();
  }

  /** Batches pending events now (pagehide, end of session). */
  flush() {
    this.flushEvents();
    this.finish();
  }

  tick() {
    if (this.firstEventAt !== null && this.env.now() >= this.firstEventAt + this.cfg.eventFlushMs) this.flushEvents();
    if (this.leader) this.adoptDeadTabs();
    this.finish();
  }

  /** This tab gained or lost the sender lock. */
  setLeader(leader: boolean, stored: Array<[string, string]>) {
    this.leader = leader;
    this.tabs.clear();
    this.inFlight = null;
    this.failures = 0;
    this.retryAt = this.env.now();
    if (leader) {
      for (const [k, v] of stored) this.applyForeign(k, v);
      this.env.log.debug('this tab is now the sender');
    }
    this.finish();
  }

  /** Another tab changed a stored key (the `storage` event). */
  storageChanged(key: string, value: string | null) {
    if (this.tab && key === keys.ack(this.tab)) {
      const acked = Number(value ?? 0);
      const before = this.own.length;
      this.own = this.own.filter((r) => r.s > acked);
      if (this.own.length !== before) this.persistQueue();
    } else if (this.leader) {
      this.applyForeign(key, value);
    }
    this.finish();
  }

  /** Tabs currently holding their per-tab lock. */
  tabsAlive(alive: string[]) {
    const now = this.env.now();
    for (const [tab, view] of this.tabs) {
      if (alive.includes(tab)) view.deadSince = undefined;
      else view.deadSince ??= now;
    }
    if (this.leader) this.adoptDeadTabs();
    this.finish();
  }

  // ---- sending ----------------------------------------------------------

  private pump() {
    const now = this.env.now();
    if (!this.leader || !this.tab || this.inFlight || now < this.retryAt) return;
    let pending = this.own.length;
    let next: { tab: string; req: Req } | null = this.own[0] ? { tab: this.tab, req: this.own[0] } : null;
    for (const [tab, view] of this.tabs) {
      let head: Req | null = null;
      for (const r of view.queue) {
        if (r.s <= view.ack) continue;
        pending++;
        if (!head || r.s < head.s) head = r;
      }
      if (head && (!next || before(head.t, tab, head.s, next.req.t, next.tab, next.req.s))) next = { tab, req: head };
    }
    if (!next) return;
    const id = this.nextSendId++;
    this.inFlight = { id, tab: next.tab, s: next.req.s };
    finalize(next.req.b, pending, this.cfg.salt)
      .then((body) => this.env.send(body))
      .catch(() => ({ status: 0, hasResult: false }))
      .then(({ status, hasResult }) => this.onResult(id, status, hasResult));
  }

  /** Outcome of a send. A result for a superseded send is ignored. */
  onResult(id: number, status: number, hasResult: boolean) {
    const flight = this.inFlight;
    if (!flight || flight.id !== id) return;
    this.inFlight = null;
    const now = this.env.now();
    const outcome = classify(status, hasResult);
    if (outcome === 'retry') {
      this.failures++;
      const base = Math.min(1000 * 2 ** Math.min(this.failures - 1, 16), MAX_BACKOFF_MS);
      this.retryAt = now + base / 2 + Math.floor(this.env.random() * (base / 2 + 1));
      this.env.log.debug(`request failed (${status}), retry in ${this.retryAt - now} ms`);
    } else {
      if (outcome === 'rejected') this.env.log.warn(`request dropped, server answered ${status}`);
      this.ack(flight.tab, flight.s);
      this.failures = 0;
      this.retryAt = now;
    }
    this.finish();
  }

  private ack(tab: string, s: number) {
    if (tab === this.tab) {
      this.own = this.own.filter((r) => r.s > s);
      this.persistQueue();
      return;
    }
    const view = this.tabs.get(tab);
    if (!view) return;
    view.ack = Math.max(view.ack, s);
    view.queue = view.queue.filter((r) => r.s > view.ack);
    this.env.set(keys.ack(tab), String(view.ack));
  }

  // ---- other tabs -------------------------------------------------------

  private view(tab: string): TabView {
    let v = this.tabs.get(tab);
    if (!v) this.tabs.set(tab, (v = { queue: [], ack: 0, events: [] }));
    return v;
  }

  private applyForeign(key: string, value: string | null) {
    const slash = key.indexOf('/');
    if (slash < 0) return;
    const kind = key.slice(0, slash);
    const tab = key.slice(slash + 1);
    if (tab === this.tab || !['q', 'ack', 'ev'].includes(kind)) return;
    const view = this.view(tab);
    if (kind === 'q') view.queue = readJson<Req[]>(value, []);
    else if (kind === 'ack') view.ack = Math.max(view.ack, Number(value ?? 0));
    else view.events = readJson<StampedEvent[]>(value, []);
    view.queue = view.queue.filter((r) => r.s > view.ack);
  }

  /** A closed tab's unbatched events move here; its keys go once fully acked. */
  private adoptDeadTabs() {
    const now = this.env.now();
    for (const [tab, view] of [...this.tabs]) {
      if (view.deadSince === undefined || now < view.deadSince + DEAD_TAB_GRACE_MS) continue;
      if (view.events.length) {
        this.events.push(...view.events);
        view.events = [];
        this.env.remove(keys.events(tab));
        this.flushEvents();
      }
      if (!view.queue.length && this.inFlight?.tab !== tab) {
        this.env.remove(keys.queue(tab));
        this.env.remove(keys.ack(tab));
        this.tabs.delete(tab);
      }
    }
  }

  // ---- plumbing ---------------------------------------------------------

  private flushEvents() {
    if (!this.events.length) return;
    const all = this.events;
    this.events = [];
    this.firstEventAt = null;
    for (let i = 0; i < all.length; i += this.cfg.maxEvents) {
      this.enqueueRaw({ events: JSON.stringify(all.slice(i, i + this.cfg.maxEvents)) });
    }
    this.persistEvents();
  }

  private enqueueRaw(params: Params) {
    const ts = this.uniqueTs();
    const { hour, dow } = hourDow(ts);
    const all: Params = {
      ...this.base(),
      ...params,
      timestamp: String(ts),
      hour: String(hour),
      dow: String(dow),
      tz: String(-new Date(ts).getTimezoneOffset()),
    };
    this.own.push({ s: this.nextSeq++, t: ts, b: form(all) });
    this.cap();
    this.persistQueue();
  }

  private cap() {
    const excess = this.own.length - this.cfg.queueSize;
    if (excess > 0) {
      this.own.splice(0, excess);
      this.env.log.warn('request queue full, dropped the oldest');
    }
  }

  /** 8 random hex digits + ms timestamp, as the reference's `secureRandom` (`:626`). */
  newId(ts = this.env.now()): string {
    const rand = Math.floor(this.env.random() * 0x1_0000_0000)
      .toString(16)
      .padStart(8, '0');
    return rand + ts;
  }

  /** Strictly increasing ms timestamps: same-ms records stay ordered. */
  private uniqueTs(): number {
    this.lastTs = Math.max(this.env.now(), this.lastTs + 1);
    return this.lastTs;
  }

  private persistQueue() {
    if (!this.tab) return;
    if (this.own.length) this.env.set(keys.queue(this.tab), JSON.stringify(this.own));
    else this.env.remove(keys.queue(this.tab));
  }

  private persistEvents() {
    if (!this.tab) return;
    if (this.events.length) this.env.set(keys.events(this.tab), JSON.stringify(this.events));
    else this.env.remove(keys.events(this.tab));
  }

  /** Sends what can be sent, then asks for the next tick. */
  private finish() {
    this.pump();
    const wake = this.nextWake();
    if (wake !== null && wake !== this.lastWake) this.env.wake(wake);
    this.lastWake = wake;
  }

  private nextWake(): number | null {
    let at: number | null = null;
    const consider = (t: number) => (at = at === null ? t : Math.min(at, t));
    if (this.firstEventAt !== null) consider(this.firstEventAt + this.cfg.eventFlushMs);
    if (this.leader) {
      const pending = this.own.length > 0 || [...this.tabs.values()].some((v) => v.queue.some((r) => r.s > v.ack));
      if (!this.inFlight && pending) consider(this.retryAt);
      for (const v of this.tabs.values()) if (v.deadSince !== undefined) consider(v.deadSince + DEAD_TAB_GRACE_MS);
    }
    return at === null ? null : Math.max(at, this.env.now());
  }
}

/** Cross-tab send order: enqueue time, then tab id, then sequence. */
function before(t1: number, tab1: string, s1: number, t2: number, tab2: string, s2: number): boolean {
  if (t1 !== t2) return t1 < t2;
  if (tab1 !== tab2) return tab1 < tab2;
  return s1 < s2;
}
