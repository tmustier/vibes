import assert from 'node:assert/strict';
import http from 'node:http';
import https from 'node:https';
import { once } from 'node:events';
import test, { after } from 'node:test';

const nativeFetch = globalThis.fetch;
const request = https.request;
after(() => { globalThis.fetch = nativeFetch; https.request = request; });
globalThis.fetch = (...args) => args;
await import('../lib/granola-mcp-fetch.cjs');
const endpoint = 'https://mcp.granola.ai/mcp';
const notification = JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' });

async function withServer(handler, run) {
  const server = http.createServer(handler).listen(0, '127.0.0.1');
  await once(server, 'listening');
  https.request = (url, options, callback) => {
    assert.equal(url.href, endpoint);
    return http.request(`http://127.0.0.1:${server.address().port}/mcp`, options, callback);
  };
  try { await run(); }
  finally { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); }
}

test('accepts a real 202 at the headers and closes an unfinished chunked body', async () => {
  let closed;
  await withServer((request, response) => {
    assert.equal(request.method, 'POST');
    assert.equal(request.headers.authorization, 'Bearer test-token');
    assert.equal(request.headers['content-length'], String(Buffer.byteLength(notification)));
    closed = once(response, 'close');
    response.writeHead(202, { 'content-type': 'application/json', 'transfer-encoding': 'chunked' });
    response.flushHeaders(); // Reproduces Granola's headers with no body chunk or EOF.
  }, async () => {
    const response = await fetch(endpoint, {
      method: 'POST', body: notification, headers: { authorization: 'Bearer test-token' },
      signal: AbortSignal.timeout(2000),
    });
    assert.equal(response.status, 202);
    assert.equal(response.body, null);
    await closed;
  });
});

test('preserves rejected HTTP statuses, OAuth challenges and response bodies', async () => {
  await withServer((_request, response) => {
    response.writeHead(401, { 'www-authenticate': 'Bearer scope="mcp"', 'content-type': 'application/json' });
    response.end('{"error":"unauthorized"}');
  }, async () => {
    const response = await fetch(endpoint, { method: 'POST', body: notification });
    assert.equal(response.status, 401);
    assert.equal(response.headers.get('www-authenticate'), 'Bearer scope="mcp"');
    assert.deepEqual(await response.json(), { error: 'unauthorized' });
  });
});

test('cancellation rejects the request and closes its socket', async () => {
  let closed;
  const controller = new AbortController();
  await withServer((request, _response) => {
    request.once('error', error => assert.equal(error.code, 'ECONNRESET'));
    closed = new Promise(resolve => request.once('close', resolve));
    controller.abort();
  }, async () => {
    await assert.rejects(fetch(endpoint, { method: 'POST', body: notification, signal: controller.signal }), { name: 'AbortError' });
    await closed;
  });
});

test('routes only Granola initialization notifications without altering input', async () => {
  const init = { method: 'POST', body: notification, headers: { authorization: 'Bearer test-token' } };
  for (const [input, options] of [
    ['https://mcp.notion.com/mcp', init],
    ['https://mcp.granola.ai/token', init],
    ['https://mcp.granola.ai:444/mcp', init],
    ['https://mcp.granola.ai/mcp', { ...init, method: 'GET' }],
    ['https://mcp.granola.ai/mcp', { ...init, body: 'not JSON' }],
    ['https://mcp.granola.ai/mcp', { ...init, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize' }) }],
    ['https://mcp.granola.ai/mcp', { ...init, body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/call' }) }],
    ['https://mcp.granola.ai/mcp', { ...init, body: JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'notifications/initialized' }) }],
    [new Request('https://mcp.granola.ai/mcp'), init],
  ]) {
    assert.deepEqual(fetch(input, options), [input, options]);
  }
});
