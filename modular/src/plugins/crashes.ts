/**
 * Error reporting (`@countly/web/crashes`). Consent feature: `crashes`.
 *
 * Installing the plugin installs the `error` and `unhandledrejection`
 * listeners (D39): an uncaught error is a fatal report, an unhandled rejection
 * a non-fatal one (`track_errors`, `:6158`). Every occurrence is sent (D38);
 * the server groups them.
 *
 * A report is a `crash=` request (`recordError`, `:8190`). The core stamps
 * `metrics._ua`, from which the server derives `_os`; without an OS, or
 * without `_app_version`, the server drops the report.
 */

import type { Plugin, SegmentValue } from '../types.js';

const MAX_LINES = 30;
const MAX_LINE = 200;
const MAX_BREADCRUMBS = 100;
const MAX_KEY = 128;
const MAX_VALUE = 256;
const MAX_SEGMENTS = 100;

/** The `crash` object sent to the server; `beforeSend` may change it. */
export interface CrashReport {
  _error: string;
  _nonfatal: boolean;
  _javascript: true;
  _not_os_specific: true;
  _app_version: string;
  _resolution: string;
  /** Seconds since `createCountly`. */
  _run: number;
  _online: boolean;
  _background: boolean;
  _view: string;
  _logs?: string;
  _custom?: Record<string, SegmentValue>;
}

export interface CrashesOptions {
  /** Segments added to every report that brings none of its own. */
  segments?: Record<string, SegmentValue>;
  /** Changes a report before it is sent; return null (or nothing) to drop it. */
  beforeSend?(report: CrashReport): CrashReport | null | undefined;
}

export interface CrashesApi {
  /** Reports an error you caught. Non-fatal unless `fatal: true`. */
  report(err: unknown, options?: { fatal?: boolean; segments?: Record<string, SegmentValue> }): void;
  /** Adds a breadcrumb, sent with the next report (at most 100 kept). */
  log(line: string): void;
}

/** The stack with name and message in front, as Chromium gives it (`:8175`). */
function stackWithMessage(err: { stack?: unknown; name?: unknown; message?: unknown }): string {
  const name = err.name ? String(err.name) : '';
  const message = err.message ? String(err.message) : '';
  const header = name && message ? `${name}: ${message}` : name || message;
  const stack = String(err.stack);
  return header && !stack.startsWith(header) ? `${header}\n${stack}` : stack;
}

/** The error as text, cut to 30 lines of 200 characters when long (`:8199`). */
export function errorText(err: unknown): string {
  let text = '';
  if (err && typeof err === 'object') {
    const e = err as Record<string, unknown>;
    if (e.stack !== undefined) text = stackWithMessage(e);
    else {
      if (e.name !== undefined) text += `${e.name}:`;
      if (e.message !== undefined) text += `${e.message}\n`;
      if (e.fileName !== undefined) text += `in ${e.fileName}\n`;
      if (e.lineNumber !== undefined) text += `on ${e.lineNumber}`;
      if (e.columnNumber !== undefined) text += `:${e.columnNumber}`;
    }
  } else text = String(err);
  if (text.length <= MAX_LINES * MAX_LINE) return text;
  return text
    .split('\n')
    .slice(0, MAX_LINES)
    .map((l) => l.slice(0, MAX_LINE))
    .join('\n');
}

function truncate(segments: Record<string, SegmentValue>): Record<string, SegmentValue> {
  const out: Record<string, SegmentValue> = {};
  let n = 0;
  for (const [k, v] of Object.entries(segments)) {
    if (n++ >= MAX_SEGMENTS) break;
    out[k.slice(0, MAX_KEY)] = typeof v === 'string' ? v.slice(0, MAX_VALUE) : v;
  }
  return out;
}

export function crashes(options: CrashesOptions = {}): Plugin<'crashes', CrashesApi> {
  return {
    name: 'crashes',
    setup(host) {
      const started = host.now();
      let breadcrumbs: string[] = [];
      // An error raised while a report is being built must not report itself.
      let building = false;

      const send = (err: unknown, nonfatal: boolean, segments?: Record<string, SegmentValue>) => {
        if (building || err === undefined || err === null || err === '') return;
        building = true;
        try {
          const seg = segments ?? options.segments;
          let report: CrashReport | null | undefined = {
            _error: errorText(err),
            _nonfatal: nonfatal,
            _javascript: true,
            _not_os_specific: true,
            _app_version: host.config.app_version ?? '0.0',
            _resolution: `${screen.width}x${screen.height}`,
            _run: Math.round((host.now() - started) / 1000),
            _online: navigator.onLine !== false,
            _background: !document.hasFocus(),
            _view: location.pathname,
            ...(breadcrumbs.length && { _logs: breadcrumbs.join('\n') }),
            ...(seg && typeof seg === 'object' && { _custom: truncate(seg) }),
          };
          if (options.beforeSend) report = options.beforeSend(report);
          if (!report) return;
          if (host.enqueue({ crash: JSON.stringify(report) }, 'crashes')) breadcrumbs = [];
        } catch (e) {
          host.log.error('crashes: could not build a report', e);
        } finally {
          building = false;
        }
      };

      host.on('start', () => {
        addEventListener('error', (event: ErrorEvent) => {
          if (event.error) return send(event.error, false);
          // No error object (cross-origin scripts, old browsers), `:6174`.
          let text = `${event.message || 'Unknown error'}\n`;
          if (event.filename) text += `at ${event.filename}`;
          if (event.lineno) text += `:${event.lineno}`;
          if (event.colno) text += `:${event.colno}`;
          send(`${text}\n`, false);
        });
        addEventListener('unhandledrejection', (event: PromiseRejectionEvent) => {
          const reason = event.reason as { stack?: unknown } | undefined;
          const text = reason && reason.stack ? stackWithMessage(reason) : String(reason);
          send(new Error(`Unhandled rejection (reason: ${text}).`), true);
        });
      });

      return {
        report(err, opts) {
          send(err, !opts?.fatal, opts?.segments);
        },
        log(line) {
          breadcrumbs.push(String(line).slice(0, MAX_VALUE));
          if (breadcrumbs.length > MAX_BREADCRUMBS) breadcrumbs.shift();
        },
      };
    },
  };
}
