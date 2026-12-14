/**
 * Form submissions (`@countly/web/forms`). Consent feature: `forms`.
 *
 * A submit sends a `formSubmit` event with the form's `id`, `name`, `action`
 * and `method` (`track_forms`, `:6924`). Field values are sent only with
 * `values: true` (D37), and then only through the reference's filters
 * (`:6957`), none of which can be turned off:
 *
 * - never read: password fields (also ones that ever were, since a "show
 *   password" toggle turns them into text), and autocomplete
 *   `current-password`, `new-password`, `one-time-code`, `cc-*`;
 * - skipped: a field inside an element whose class contains `cly_user_ignore`;
 * - skipped unless the field has the class `cly_form_allow`: a name, id or
 *   label that reads as a secret, payment, bank or identity field, and a value
 *   shaped like a US social security number;
 * - always dropped: a value holding a card number (Luhn).
 */

import type { Plugin, SegmentValue } from '../types.js';

const MAX_KEY = 128;
const MAX_VALUE = 256;

export interface FormsOptions {
  /** Where to listen (default `document`). */
  root?: Node;
  /** Send field values, filtered as above (default false, D37). */
  values?: boolean;
  /** With `values`, also send hidden inputs (default false). */
  hidden?: boolean;
}

/** Found anywhere in the lowercased name with separators removed (`:1478`). */
const SENSITIVE_PARTS = [
  'password', 'passwd', 'passwort', 'passcode', 'passphrase', 'cardnum', 'ccnum', 'ccexp', 'cardexp', 'creditcard',
  'debitcard', 'cardholder', 'nameoncard', 'securitycode', 'securitynum', 'seccode', 'verificationcode', 'onetimecode',
  'authcode', 'iban', 'routingnum', 'sortcode', 'accountnum', 'bankaccount', 'socialsec', 'socsec', 'nationalid',
  'taxid', 'taxnum', 'passport', 'driverlicen', 'driverslicen', 'apikey', 'privatekey', 'clientsecret', 'accesstoken',
  'authtoken', 'csrf', 'xsrf',
];
/** Only as a whole word, so "pin_code" matches and "shipping" does not (`:1483`). */
const SENSITIVE_WORDS = [
  'pass', 'pwd', 'pw', 'pin', 'otp', 'cc', 'cvv', 'cvc', 'csc', 'cvn', 'exp', 'expiry', 'pan', 'ssn', 'bic', 'swift',
  'token', 'secret', 'auth',
];

/** Whether a field's name, id or label marks it as sensitive (`:1499`). */
export function isSensitiveFieldName(text: unknown): boolean {
  if (typeof text !== 'string' || !text) return false;
  const joined = text.toLowerCase().replace(/[^a-z0-9]/g, '');
  if (SENSITIVE_PARTS.some((p) => joined.includes(p))) return true;
  return text
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
    .toLowerCase()
    .split(/[^a-z]+/)
    .some((w) => SENSITIVE_WORDS.includes(w));
}

/** A run of 13–19 digits (single spaces or dashes between) passing Luhn, not after `+` (`:1542`). */
export function looksLikeCardNumber(value: unknown): boolean {
  if (typeof value !== 'string') return false;
  for (const run of value.matchAll(/\d(?:[ -]?\d)*/g)) {
    if (run.index > 0 && value[run.index - 1] === '+') continue;
    const digits = run[0].replace(/\D/g, '');
    if (digits.length < 13 || digits.length > 19) continue;
    let sum = 0;
    for (let i = 0; i < digits.length; i++) {
      let d = Number(digits[digits.length - 1 - i]);
      if (i % 2 === 1) {
        d *= 2;
        if (d > 9) d -= 9;
      }
      sum += d;
    }
    if (sum % 10 === 0) return true;
  }
  return false;
}

/** 123-45-6789 or 123456789; the separators must match, so ZIP+4 is not one (`:1580`). */
export function looksLikeSsn(value: unknown): boolean {
  return typeof value === 'string' && /^\d{3}([ -]?)\d{2}\1\d{4}$/.test(value.trim());
}

type Field = HTMLInputElement;

export function forms(options: FormsOptions = {}): Plugin<'forms', Record<string, never>> {
  return {
    name: 'forms',
    setup(host) {
      /** Fields that are or ever were `type=password`. */
      const passwords = new WeakSet<Element>();

      const neverRead = (f: Field) =>
        f.type === 'password' ||
        passwords.has(f) ||
        (f.getAttribute('autocomplete') ?? '')
          .toLowerCase()
          .split(/\s+/)
          .some((t) => t === 'current-password' || t === 'new-password' || t === 'one-time-code' || t.startsWith('cc-'));

      const ignored = (f: Element) => {
        for (let n: Node | null = f; n && n.nodeType === 1; n = n.parentNode) {
          if (((n as Element).getAttribute('class') ?? '').includes('cly_user_ignore')) return true;
        }
        return false;
      };

      const sensitiveName = (f: Field) =>
        isSensitiveFieldName(f.name) ||
        isSensitiveFieldName(f.id) ||
        [...(f.labels ?? [])].some((l) => isSensitiveFieldName(l.textContent));

      const fieldValues = (f: Field): string[] => {
        const tag = f.nodeName.toLowerCase();
        if (tag === 'select') return [[...(f as unknown as HTMLSelectElement).options].filter((o) => o.selected).map((o) => o.value).join(', ')];
        if (tag === 'input') {
          const type = (f.type ?? '').toLowerCase();
          if (type === 'checkbox' || type === 'radio') return f.checked ? [f.value] : [];
          return type !== 'hidden' || options.hidden ? [f.value] : [];
        }
        return typeof f.value === 'string' ? [f.value] : [];
      };

      const submitted = (e: Event) => {
        const form = e.target as HTMLFormElement | null;
        if (!form || form.nodeName?.toLowerCase() !== 'form') return;
        const seg: Record<string, SegmentValue> = {};
        for (const attr of ['id', 'name', 'action', 'method']) {
          const v = form.getAttribute(attr);
          if (v !== null) seg[attr] = v.slice(0, MAX_VALUE);
        }
        seg.view = location.pathname;
        if (options.values) {
          const collected: Record<string, string[]> = {};
          for (const el of [...form.elements] as Field[]) {
            if (neverRead(el) || ignored(el)) continue;
            const allowed = ` ${el.getAttribute('class') ?? ''} `.includes(' cly_form_allow ');
            if (!allowed && sensitiveName(el)) continue;
            const values = fieldValues(el);
            if (values.some((v) => looksLikeCardNumber(v) || (!allowed && looksLikeSsn(v)))) continue;
            const key = `input:${el.name || el.id || el.type || el.nodeName}`.slice(0, MAX_KEY);
            (collected[key] ??= []).push(...values);
          }
          for (const [k, v] of Object.entries(collected)) seg[k] = v.join(', ').slice(0, MAX_VALUE);
        }
        host.addEvent({ key: 'formSubmit', segmentation: seg }, 'forms');
      };

      host.on('start', () => {
        const root = options.root ?? document;
        if (options.values) {
          for (const f of (root as ParentNode).querySelectorAll?.('input[type=password]') ?? []) passwords.add(f);
          // A "show password" toggle turns the field into text; it stays a password field.
          new MutationObserver((records) => {
            for (const r of records) if (r.oldValue?.toLowerCase() === 'password') passwords.add(r.target as Element);
          }).observe(root, { attributes: true, attributeFilter: ['type'], attributeOldValue: true, subtree: true });
        }
        root.addEventListener('submit', submitted);
      });
      return {};
    },
  };
}
