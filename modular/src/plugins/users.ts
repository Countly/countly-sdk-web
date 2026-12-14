/**
 * User details and custom properties (`@countly/web/users`). Consent feature:
 * `users`.
 *
 * `details` sends the standard fields at once (`user_details`, `:5853`).
 * The custom-property operators accumulate per key, as the reference's
 * `userData` (`:5906`), and `save()` sends them in one `user_details` request.
 * Pending operators are also saved when the page is hidden and before the
 * device id changes, so they are recorded on the right user.
 */

import type { Plugin } from '../types.js';

const MAX_KEY = 128;
const MAX_VALUE = 256;
const MAX_PICTURE = 4096;
const MAX_SEGMENTS = 100;

type Value = string | number | boolean;

export interface UserDetails {
  name?: string;
  username?: string;
  email?: string;
  organization?: string;
  phone?: string;
  /** URL of the profile picture. */
  picture?: string;
  gender?: string;
  /** Birth year. */
  byear?: number;
  custom?: Record<string, Value | Value[]>;
}

export interface UsersApi {
  /** Sends the standard fields and any `custom` properties now. */
  details(user: UserDetails): void;
  set(key: string, value: Value): void;
  /** Sets the property only if it has no value yet. */
  setOnce(key: string, value: Value): void;
  /** Clears the property. */
  unset(key: string): void;
  increment(key: string): void;
  incrementBy(key: string, by: number): void;
  multiply(key: string, by: number): void;
  /** Keeps the larger of the stored value and `value`. */
  max(key: string, value: number): void;
  min(key: string, value: number): void;
  /** Appends to an array property. */
  push(key: string, value: Value): void;
  /** Appends unless already present. */
  pushUnique(key: string, value: Value): void;
  /** Removes a value from an array property. */
  pull(key: string, value: Value): void;
  /** Sends the pending operators. */
  save(): void;
}

const STRINGS = ['name', 'username', 'email', 'organization', 'phone', 'gender'] as const;

const cut = (v: unknown, max = MAX_VALUE): Value | undefined =>
  typeof v === 'string' ? v.slice(0, max) : typeof v === 'number' && Number.isFinite(v) ? v : typeof v === 'boolean' ? v : undefined;

type Op = '$setOnce' | '$inc' | '$mul' | '$max' | '$min' | '$push' | '$addToSet' | '$pull';
type Pending = Value | Partial<Record<Op, Value | Value[]>>;

export function users(): Plugin<'users', UsersApi> {
  return {
    name: 'users',
    setup(host) {
      let pending: Record<string, Pending> = {};

      const key = (k: unknown) => (typeof k === 'string' ? k.slice(0, MAX_KEY) : '');

      /** A scalar operator replaces the same one on the key; array operators accumulate (`:5911`). */
      const op = (k: string, mod: Op, raw: unknown, truncate = true) => {
        const name = key(k);
        const v = truncate ? cut(raw) : cut(raw, Infinity);
        if (!name || v === undefined) return host.log.warn(`users: ignored ${mod} on "${String(k)}"`);
        const current = pending[name];
        const ops = (current && typeof current === 'object' ? current : {}) as Partial<Record<Op, Value | Value[]>>;
        if (mod === '$push' || mod === '$addToSet' || mod === '$pull') {
          const list = ops[mod];
          ops[mod] = [...(Array.isArray(list) ? list : []), v];
        } else ops[mod] = v;
        pending[name] = ops;
      };

      const send = (user: Record<string, unknown>) => {
        // Events recorded before the change go out first (`:5857`).
        host.flush();
        host.enqueue({ user_details: JSON.stringify(user) }, 'users');
      };

      const save = () => {
        if (!Object.keys(pending).length) return;
        const custom = pending;
        pending = {};
        send({ custom });
      };

      host.on('pageHidden', save);
      host.on('deviceIdChanging', save);

      return {
        details(user) {
          if (!user || typeof user !== 'object') return host.log.warn('users.details: expected an object');
          const out: Record<string, unknown> = {};
          for (const f of STRINGS) {
            const v = cut(user[f]);
            if (v !== undefined) out[f] = v;
          }
          const picture = cut(user.picture, MAX_PICTURE);
          if (picture !== undefined) out.picture = picture;
          const byear = cut(user.byear);
          if (byear !== undefined) out.byear = byear;
          if (user.custom && typeof user.custom === 'object') {
            const custom: Record<string, Value | Value[]> = {};
            let n = 0;
            for (const [k, v] of Object.entries(user.custom)) {
              if (n >= MAX_SEGMENTS) break;
              const value = Array.isArray(v)
                ? (v.map((x) => cut(x)).filter((x) => x !== undefined) as Value[])
                : cut(v);
              if (value === undefined) continue;
              custom[key(k)] = value;
              n++;
            }
            if (n) out.custom = custom;
          }
          send(out);
        },
        set(k, v) {
          const name = key(k);
          const value = cut(v);
          if (!name || value === undefined) return host.log.warn(`users.set: ignored "${String(k)}"`);
          pending[name] = value;
        },
        setOnce: (k, v) => op(k, '$setOnce', v),
        // An empty string clears the property (`:5965`); not `$unset`.
        unset(k) {
          const name = key(k);
          if (name) pending[name] = '';
        },
        increment: (k) => op(k, '$inc', 1),
        incrementBy: (k, by) => op(k, '$inc', by),
        multiply: (k, by) => op(k, '$mul', by),
        max: (k, v) => op(k, '$max', v),
        min: (k, v) => op(k, '$min', v),
        push: (k, v) => op(k, '$push', v),
        pushUnique: (k, v) => op(k, '$addToSet', v),
        // The reference does not truncate pulled values (`:6081`): they must match what is stored.
        pull: (k, v) => op(k, '$pull', v, false),
        save,
      };
    },
  };
}
