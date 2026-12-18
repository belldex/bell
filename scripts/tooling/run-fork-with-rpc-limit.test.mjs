import test from 'node:test';
import assert from 'node:assert/strict';
import { startRpcLimiter } from './run-fork-with-rpc-limit.mjs';

test('fork proxy serializes read requests and rejects writes', async () => {
  const forwarded = [];
  const limiter = await startRpcLimiter('https://example.invalid/secret', {
    interval: 15,
    retryDelay: 1,
    fetchRpc: async (url, { body }) => {
      const request = JSON.parse(body);
      forwarded.push({ method: request.method, time: Date.now() });
      return Response.json({ jsonrpc: '2.0', id: request.id, result: '0x123' });
    },
  });
  const send = method => fetch(limiter.url, { method: 'POST', body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params: [] }) });
  try {
    const results = await Promise.all([send('eth_call'), send('eth_getCode'), send('eth_sendRawTransaction')]);
    assert.deepEqual(results.map(r => r.status), [200, 200, 400]);
    assert.equal(forwarded.length, 2);
    assert.ok(forwarded[1].time - forwarded[0].time >= 10);
  } finally { await limiter.close(); }
});

test('fork proxy retries quota responses and reports persistent failure', async () => {
  let calls = 0;
  const limiter = await startRpcLimiter('https://example.invalid/secret', {
    interval: 0, retryDelay: 1,
    fetchRpc: async () => {
      calls++;
      return Response.json({ jsonrpc: '2.0', id: 1, error: { code: -32002, message: 'rate limit exceeded' } });
    },
  });
  try {
    const response = await fetch(limiter.url, { method: 'POST', body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'eth_chainId' }) });
    assert.equal(response.status, 503);
    assert.equal(calls, 4);
    assert.doesNotMatch(await response.text(), /secret/);
  } finally { await limiter.close(); }
});
