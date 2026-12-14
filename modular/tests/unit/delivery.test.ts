import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { DEAD_TAB_GRACE_MS, Delivery, keys, type Env } from '../../src/core/delivery.js';

const T0 = 1_796_949_000_000;
const OK = { status: 200, hasResult: true };

interface Pending {
  tab: string;
  params: Record<string, string>;
  body: string;
  answer(r: { status: number; hasResult: boolean }): void;
}

/** Tabs of one origin: shared storage, storage events, a manual clock. */
class World {
  now = T0;
  store = new Map<string, string>();
  pending: Pending[] = [];
  warnings: string[] = [];
  tabs = new Map<string, Delivery>();
  private notes: Array<[string, string, string | null]> = [];

  open(tab: string, cfg: Partial<{ salt: string; queueSize: number; maxEvents: number }> = {}) {
    const env: Env = {
      now: () => this.now,
      get: (k) => this.store.get(k) ?? null,
      set: (k, v) => {
        this.store.set(k, v);
        this.notes.push([tab, k, v]);
      },
      remove: (k) => {
        this.store.delete(k);
        this.notes.push([tab, k, null]);
      },
      send: (body) =>
        new Promise((answer) =>
          this.pending.push({ tab, body, params: Object.fromEntries(new URLSearchParams(body)), answer }),
        ),
      wake: () => {},
      random: () => 0.5,
      log: { debug: () => {}, warn: (m) => this.warnings.push(String(m)), error: () => {} },
    };
    const d = new Delivery(
      env,
      { queueSize: 1000, maxEvents: 100, eventFlushMs: 500, ...cfg },
      () => ({ app_key: 'APP', device_id: 'dev', t: '1', metrics: '{"_ua":"UA"}' }),
    );
    d.setTab(tab);
    this.tabs.set(tab, d);
    return d;
  }

  close(tab: string) {
    this.tabs.delete(tab);
  }

  /** Lets async sends start and delivers storage events to the other tabs. */
  async settle() {
    for (let i = 0; i < 5; i++) {
      await new Promise((r) => setTimeout(r, 0));
      const notes = this.notes.splice(0);
      for (const [from, k, v] of notes) {
        for (const [tab, d] of this.tabs) if (tab !== from) d.storageChanged(k, v);
      }
    }
  }

  async respond(r = OK) {
    const p = this.pending.shift();
    if (!p) throw new Error('nothing in flight');
    p.answer(r);
    await this.settle();
    return p;
  }

  snapshot(): Array<[string, string]> {
    return [...this.store];
  }

  advance(ms: number) {
    this.now += ms;
    for (const d of this.tabs.values()) d.tick();
  }
}

describe('requests', () => {
  it('stamp base params, time and timezone at enqueue', async () => {
    const w = new World();
    const a = w.open('a');
    a.setLeader(true, w.snapshot());
    a.enqueue({ begin_session: '1' });
    await w.settle();
    const { params } = w.pending[0];
    expect(params).toMatchObject({ app_key: 'APP', device_id: 'dev', t: '1', begin_session: '1', rr: '1' });
    expect(Number(params.timestamp)).toBe(T0);
    expect(params.hour).toBe(String(new Date(T0).getHours()));
    expect(params.dow).toBe(String(new Date(T0).getDay()));
    expect(params.tz).toBe(String(-new Date(T0).getTimezoneOffset()));
  });

  it('sign with checksum256 over the sorted body plus the salt', async () => {
    const w = new World();
    const a = w.open('a', { salt: 's3cret' });
    a.setLeader(true, w.snapshot());
    a.enqueue({ x: 'a b' });
    await w.settle();
    const [data, sum] = w.pending[0].body.split('&checksum256=');
    const keysInOrder = data.split('&').map((p) => p.split('=')[0]);
    expect(keysInOrder).toEqual([...keysInOrder].sort());
    expect(sum).toBe(createHash('sha256').update(data + 's3cret').digest('hex').toUpperCase());
  });

  it('retry a server error with backoff, never reordering', async () => {
    const w = new World();
    const a = w.open('a');
    a.setLeader(true, w.snapshot());
    a.enqueue({ n: '1' });
    a.enqueue({ n: '2' });
    await w.settle();
    await w.respond({ status: 503, hasResult: false });
    expect(w.pending).toHaveLength(0);
    w.advance(499);
    await w.settle();
    expect(w.pending).toHaveLength(0);
    w.advance(1000);
    await w.settle();
    expect(w.pending[0].params.n).toBe('1');
    await w.respond();
    expect(w.pending[0].params.n).toBe('2');
  });

  it('drop a 4xx and move on, with a warning', async () => {
    const w = new World();
    const a = w.open('a');
    a.setLeader(true, w.snapshot());
    a.enqueue({ n: '1' });
    a.enqueue({ n: '2' });
    await w.settle();
    await w.respond({ status: 400, hasResult: true });
    expect(w.pending[0].params.n).toBe('2');
    expect(w.warnings).toContain('request dropped, server answered 400');
  });

  it('retry a 2xx without a truthy result', async () => {
    const w = new World();
    const a = w.open('a');
    a.setLeader(true, w.snapshot());
    a.enqueue({ n: '1' });
    await w.settle();
    await w.respond({ status: 200, hasResult: false });
    w.advance(1000);
    await w.settle();
    expect(w.pending[0].params.n).toBe('1');
  });

  it('cap the queue at exactly queue_size, dropping the oldest', () => {
    const w = new World();
    const a = w.open('a', { queueSize: 3 });
    for (let i = 1; i <= 5; i++) a.enqueue({ n: String(i) });
    const stored = JSON.parse(w.store.get(keys.queue('a'))!) as Array<{ b: string }>;
    expect(stored.map((r) => new URLSearchParams(r.b).get('n'))).toEqual(['3', '4', '5']);
  });

  it('survive a reload and are sent once', async () => {
    const w = new World();
    w.open('a').enqueue({ n: '1' });
    w.close('a');
    const again = w.open('a');
    again.enqueue({ n: '2' });
    again.setLeader(true, w.snapshot());
    await w.settle();
    await w.respond();
    await w.respond();
    expect(w.pending).toHaveLength(0);
    expect(w.store.has(keys.queue('a'))).toBe(false);
  });

  it('ignore a stale result', async () => {
    const w = new World();
    const a = w.open('a');
    a.setLeader(true, w.snapshot());
    a.enqueue({ n: '1' });
    await w.settle();
    a.onResult(999, 200, true);
    expect(JSON.parse(w.store.get(keys.queue('a'))!)).toHaveLength(1);
  });
});

describe('events', () => {
  it('batch after event_flush_ms, each with its own timestamp', async () => {
    const w = new World();
    const a = w.open('a');
    a.setLeader(true, w.snapshot());
    a.addEvent({ key: 'one', count: 1 });
    w.now += 100;
    a.addEvent({ key: 'two', count: 1 });
    await w.settle();
    expect(w.pending).toHaveLength(0);
    w.advance(400);
    await w.settle();
    const events = JSON.parse(w.pending[0].params.events);
    expect(events.map((e: { key: string }) => e.key)).toEqual(['one', 'two']);
    expect(events[1].timestamp - events[0].timestamp).toBe(100);
    expect(events[0].id).toMatch(/^[0-9a-f]{8}\d+$/);
  });

  it('split into requests of max_events', async () => {
    const w = new World();
    const a = w.open('a', { maxEvents: 2 });
    a.setLeader(true, w.snapshot());
    for (let i = 0; i < 5; i++) a.addEvent({ key: `e${i}`, count: 1 });
    a.flush();
    await w.settle();
    const sizes: number[] = [];
    while (w.pending.length) sizes.push(JSON.parse((await w.respond()).params.events).length);
    expect(sizes).toEqual([2, 2, 1]);
  });

  it('go out before a request when flushed first', async () => {
    const w = new World();
    const a = w.open('a');
    a.setLeader(true, w.snapshot());
    a.addEvent({ key: 'before_end', count: 1 });
    a.flush();
    a.enqueue({ end_session: '1' });
    await w.settle();
    expect((await w.respond()).params.events).toContain('before_end');
    expect((await w.respond()).params.end_session).toBe('1');
  });
});

describe('tabs', () => {
  it('only the leader sends; the owner trims on ack', async () => {
    const w = new World();
    const a = w.open('a');
    const b = w.open('b');
    a.setLeader(true, w.snapshot());
    b.enqueue({ from: 'b' });
    await w.settle();
    expect(w.pending.map((p) => [p.tab, p.params.from])).toEqual([['a', 'b']]);
    await w.respond();
    expect(w.store.get(keys.ack('b'))).toBeDefined();
    expect(w.store.has(keys.queue('b'))).toBe(false);
  });

  it('the leader sends across tabs in enqueue-time order', async () => {
    const w = new World();
    const a = w.open('a');
    const b = w.open('b');
    b.enqueue({ n: '1' });
    w.now += 1;
    a.enqueue({ n: '2' });
    w.now += 1;
    b.enqueue({ n: '3' });
    a.setLeader(true, w.snapshot());
    await w.settle();
    const order: string[] = [];
    while (w.pending.length) order.push((await w.respond()).params.n);
    expect(order).toEqual(['1', '2', '3']);
  });

  it('a new leader resends what was in flight and loses nothing', async () => {
    const w = new World();
    const a = w.open('a');
    const b = w.open('b');
    a.setLeader(true, w.snapshot());
    b.enqueue({ n: '1' });
    b.enqueue({ n: '2' });
    await w.settle();
    expect(w.pending[0].params.n).toBe('1');
    // a dies with n=1 in flight.
    w.close('a');
    w.pending = [];
    b.setLeader(true, w.snapshot());
    await w.settle();
    const order: string[] = [];
    while (w.pending.length) order.push((await w.respond()).params.n);
    expect(order).toEqual(['1', '2']);
  });

  it('a closed tab’s unbatched events are adopted after the grace period', async () => {
    const w = new World();
    const a = w.open('a');
    const b = w.open('b');
    b.addEvent({ key: 'left_behind', count: 1 });
    w.close('b');
    a.setLeader(true, w.snapshot());
    a.tabsAlive(['a']);
    await w.settle();
    expect(w.pending).toHaveLength(0);
    w.advance(DEAD_TAB_GRACE_MS);
    await w.settle();
    expect(w.pending[0].params.events).toContain('left_behind');
    await w.respond();
    w.advance(1);
    expect([...w.store.keys()].filter((k) => k.endsWith('/b'))).toEqual([]);
  });
});
