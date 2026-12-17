const https = require('node:https');
const { Readable } = require('node:stream');

const fetch = globalThis.fetch;
globalThis.fetch = (input, init) => {
  if (init?.method !== 'POST' || typeof init.body !== 'string' || input instanceof Request) {
    return fetch(input, init);
  }
  const url = new URL(input);
  if (url.origin !== 'https://mcp.granola.ai' || url.pathname !== '/mcp') return fetch(input, init);
  let message;
  try { message = JSON.parse(init.body); } catch { return fetch(input, init); }
  if (message?.jsonrpc !== '2.0' || message.method !== 'notifications/initialized' || 'id' in message) {
    return fetch(input, init);
  }

  return new Promise((resolve, reject) => {
    const headers = new Headers(init.headers);
    headers.set('content-length', String(Buffer.byteLength(init.body)));
    const request = https.request(url, {
      method: init.method, headers: Object.fromEntries(headers), signal: init.signal,
    }, incoming => {
      // Granola can send 202 headers without ever terminating the chunked acknowledgement.
      const status = incoming.statusCode;
      const empty = status === 202 || status === 204;
      resolve(new Response(empty ? null : Readable.toWeb(incoming), { status, headers: incoming.headers }));
      if (empty) incoming.destroy();
    });
    request.on('error', reject);
    request.end(init.body);
  });
};
