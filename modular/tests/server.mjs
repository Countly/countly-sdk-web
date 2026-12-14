// Test server for the facade suite: serves the repo's static files and fakes
// Countly's `/i`. Each POST to /i is recorded with its decoded params; the
// answers it gives can be scripted through /__script.
//
//   POST /__script  [{status, body}, ...]   answers for the next /i requests
//   POST /__sdk     {...}                    `c` that GET /o/sdk?method=sc answers with
//   POST /__rc      {...}                    values GET /o/sdk?method=rc answers with
//   GET  /__sdk_fetches                      recorded /o/sdk fetches (every method)
//   POST /__reset                            forget requests, script and sdk config
//   GET  /__requests                         recorded requests, oldest first

import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';

const PORT = Number(process.env.PORT ?? 4517);
const root = new URL('..', import.meta.url).pathname;
const OK = { status: 200, body: '{"result":"Success"}' };

let requests = [];
let script = [];
let sdkConfig = {};
let sdkFetches = [];
let rcValues = {};

const types = {
  '.html': 'text/html',
  '.js': 'text/javascript',
  '.wasm': 'application/wasm',
  '.json': 'application/json',
};

const readBody = (req) =>
  new Promise((resolve) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
  });

createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host}`);

  if (url.pathname === '/i' && req.method === 'POST') {
    const body = await readBody(req);
    const answer = script.shift() ?? OK;
    requests.push({ at: Date.now(), params: Object.fromEntries(new URLSearchParams(body)), status: answer.status });
    res.writeHead(answer.status, { 'Content-Type': 'application/json' });
    res.end(answer.body);
    return;
  }
  if (url.pathname === '/o/sdk' && req.method === 'GET') {
    sdkFetches.push({ at: Date.now(), params: Object.fromEntries(url.searchParams) });
    const method = url.searchParams.get('method');
    const answer = method === 'rc' ? rcValues : method === 'ab' ? { result: 'ok' } : { v: 2, t: Date.now(), c: sdkConfig };
    res.writeHead(200, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
    res.end(JSON.stringify(answer));
    return;
  }
  if (url.pathname === '/__sdk' && req.method === 'POST') {
    sdkConfig = JSON.parse(await readBody(req));
    res.end('ok');
    return;
  }
  if (url.pathname === '/__rc' && req.method === 'POST') {
    rcValues = JSON.parse(await readBody(req));
    res.end('ok');
    return;
  }
  if (url.pathname === '/__sdk_fetches') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(sdkFetches));
    return;
  }
  if (url.pathname === '/__script' && req.method === 'POST') {
    script = JSON.parse(await readBody(req));
    res.end('ok');
    return;
  }
  if (url.pathname === '/__reset' && req.method === 'POST') {
    requests = [];
    script = [];
    sdkConfig = {};
    sdkFetches = [];
    rcValues = {};
    res.end('ok');
    return;
  }
  if (url.pathname === '/__requests') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(requests));
    return;
  }

  const path = normalize(join(root, url.pathname));
  if (!path.startsWith(root)) {
    res.writeHead(403).end();
    return;
  }
  try {
    const data = await readFile(path);
    const headers = { 'Content-Type': types[extname(path)] ?? 'application/octet-stream', 'Cache-Control': 'no-store' };
    // A strict page: scripts from self only, no 'wasm-unsafe-eval'.
    if (url.pathname.endsWith('/csp.html')) headers['Content-Security-Policy'] = "script-src 'self'";
    res.writeHead(200, headers);
    res.end(data);
  } catch {
    res.writeHead(404).end();
  }
}).listen(PORT, '127.0.0.1', () => console.log(`test server on http://127.0.0.1:${PORT}`));
