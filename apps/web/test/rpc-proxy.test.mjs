import assert from 'node:assert/strict';
import { test } from 'node:test';
import { onRequestPost } from '../../../functions/rpc.js';

const post = (body, env = {}) =>
  onRequestPost({ request: new Request('https://bellstocks.tech/rpc', { method: 'POST', body: typeof body === 'string' ? body : JSON.stringify(body) }), env });
const call = (method) => ({ jsonrpc: '2.0', id: 1, method, params: [] });

test('the RPC door serves reads and signed transactions only', async (t) => {
  const forwarded = [];
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    forwarded.push([url, JSON.parse(init.body)]);
    return new Response('{"jsonrpc":"2.0","id":1,"result":"0x1237"}');
  });
  for (const method of ['eth_sendTransaction', 'personal_sign', 'eth_sign', 'eth_getLogs']) {
    assert.equal((await post(call(method))).status, 403, method);
  }
  assert.equal((await post([call('eth_call'), call('eth_sendTransaction')])).status, 403);
  assert.equal((await post('not json')).status, 400);
  assert.equal((await post([])).status, 400);
  assert.equal((await post(Array.from({ length: 101 }, () => call('eth_call')))).status, 400);
  const foreign = new Request('https://bellstocks.tech/rpc', { method: 'POST', headers: { origin: 'https://elsewhere.example' }, body: JSON.stringify(call('eth_call')) });
  assert.equal((await onRequestPost({ request: foreign, env: {} })).status, 403);
  assert.equal(forwarded.length, 0);

  const answer = await post([call('eth_chainId'), call('eth_simulateV1')], { PERPS_RPC_UPSTREAM: 'https://upstream.example' });
  assert.equal(answer.status, 200);
  assert.equal(forwarded[0][0], 'https://upstream.example');
  assert.equal(forwarded[0][1].length, 2);
  assert.equal((await post(call('eth_sendRawTransaction'))).status, 200);
  assert.equal(forwarded[1][1].method, 'eth_sendRawTransaction');
});
