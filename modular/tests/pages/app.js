// Test page script. Query params:
//   app       app key (default TESTAPP)
//   url       server URL (default this origin)
//   features  comma-separated plugins (default sessions,events)
//   early     an event key to record right after createCountly
//   update    sessions' session_update, seconds
//   nolocks   1 = remove Web Locks first (below the browser floor)
//   device_id the device id to start with (a stored one wins)
//   opts      JSON of per-plugin options, e.g. {"forms":{"values":true}}
const params = new URLSearchParams(location.search);
if (params.get('nolocks') === '1') Object.defineProperty(navigator, 'locks', { value: undefined });

const { createCountly } = await import('/dist/index.js');
const wanted = (params.get('features') ?? 'sessions,events').split(',').filter(Boolean);
const options = { sessions: { session_update: Number(params.get('update') ?? 60) }, ...JSON.parse(params.get('opts') ?? '{}') };
const files = { serverConfig: 'server-config', remoteConfig: 'remote-config' };
const features = await Promise.all(
  wanted.map(async (name) => (await import(`/dist/${files[name] ?? name}.js`))[name](options[name])),
);

window.calledAt = Date.now();
const countly = createCountly({
  app_key: params.get('app') ?? 'TESTAPP',
  url: params.get('url') ?? location.origin,
  device_id: params.get('device_id') ?? undefined,
  event_flush_ms: 100,
  debug: true,
  features,
});
window.countly = countly;
const early = params.get('early');
if (early) countly.events.add({ key: early, segmentation: { phase: 'load' } });
window.ready = countly.ready.then((ok) => {
  window.readyAt = Date.now();
  return ok;
});
