// The HTTP rules, run in Node with stand-ins for the Cloudflare bindings. No network.
import test from 'node:test';
import assert from 'node:assert/strict';
import { handle, MAX_BODY } from '../src/handler.mjs';

/** A 2025-era client gets its answer as one server-sent event; a 2026-era one as plain JSON. */
const reply = async (response) => {
  const text = await response.text();
  return JSON.parse(text.startsWith('{') ? text : text.split('\n').find((line) => line.startsWith('data: ')).slice(6));
};

function setup({ allow = () => true } = {}) {
  const recorded = [];
  const limits = [];
  const binding = (name) => ({ limit: async ({ key }) => { limits.push([name, key]); return { success: allow(name) }; } });
  const env = {
    CALLS: binding('calls'), TICKETS: binding('tickets'), RPC_URL: 'http://127.0.0.1:9/SECRETKEY',
    USAGE: { idFromName: () => 'id', get: () => ({ record: async (...args) => recorded.push(args), read: async () => [{ day: '2026-12-23', tool: 'outcry_quote', calls: 1, errors: 0 }] }) },
  };
  const waits = [];
  const call = (path, init = {}) => handle(new Request(`https://mcp.bellstocks.tech${path}`, init), env, { waitUntil: (p) => waits.push(p) });
  const rpc = (method, params, extra = {}) => call('/mcp', {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', 'cf-connecting-ip': '203.0.113.7', ...extra },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
  });
  return { call, rpc, recorded, limits, waits };
}

test('only BELL\'s own page may call from a browser', async () => {
  const { rpc, call } = setup();
  assert.equal((await rpc('tools/list', {}, { origin: 'https://evil.example' })).status, 403);
  assert.equal((await rpc('tools/list', {}, { origin: 'http://bellstocks.tech' })).status, 403);
  const preflight = await call('/mcp', { method: 'OPTIONS', headers: { origin: 'https://bellstocks.tech' } });
  assert.equal(preflight.status, 204);
  assert.equal(preflight.headers.get('access-control-allow-origin'), 'https://bellstocks.tech');
});

test('an agent without an Origin lists the nine tools', async () => {
  const { rpc } = setup();
  const response = await rpc('tools/list', {});
  assert.equal(response.status, 200);
  const { result } = await reply(response);
  assert.equal(result.tools.length, 9);
  assert.equal(result.tools.at(-1).name, 'outcry_ticket');
});

test('a large body is refused and a ticket has its own limit', async () => {
  const big = setup();
  assert.equal((await big.rpc('tools/list', { pad: 'x'.repeat(MAX_BODY) })).status, 413);
  const { rpc, limits } = setup({ allow: (name) => name !== 'tickets' });
  assert.equal((await rpc('tools/call', { name: 'outcry_ticket', arguments: {} })).status, 429);
  assert.deepEqual(limits, [['calls', '203.0.113.7'], ['tickets', '203.0.113.7']]);
});

test('a call is counted by tool and outcome, without anything about the caller', async () => {
  const { rpc, recorded, waits, call } = setup();
  const response = await rpc('tools/call', { name: 'outcry_nest', arguments: { owner: 'nobody' } });
  const { result } = await reply(response);
  assert.equal(result.isError, true);
  await Promise.all(waits);
  assert.deepEqual(recorded, [['outcry_nest', true]]);
  assert.equal((await (await call('/stats')).json()).calls[0].tool, 'outcry_quote');
});
