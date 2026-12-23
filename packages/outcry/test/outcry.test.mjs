// No network and no chain: these run on a clean clone after pnpm install.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { encodeAbiParameters, encodeErrorResult, parseAbi } from 'viem';
import { cleanMessage, decodeRevert } from '../src/errors.mjs';
import { parseAddress, parseAmount } from '../src/format.mjs';
import { sqrtAtTick, walk } from '../src/depth.mjs';
import { readClaims } from '../src/tools/records.mjs';
import { allTools, callTool } from '../src/server.mjs';
import { buildProofs } from '../scripts/proofs-data.mjs';
import { refusalFault } from '../scripts/monitor-rules.mjs';

const at = (path) => fileURLToPath(new URL(path, import.meta.url));

function sources(dir) {
  return readdirSync(at(dir), { withFileTypes: true }).flatMap((entry) => {
    const path = `${dir}/${entry.name}`;
    if (entry.isDirectory()) return sources(path);
    return entry.name.endsWith('.mjs') && entry.name !== 'abi.mjs' ? [path] : [];
  });
}

test('the package holds no signer, wallet client or private key helper', () => {
  const forbidden = /createWalletClient|privateKeyToAccount|mnemonicToAccount|hdKeyToAccount|viem\/accounts|signTransaction|signMessage|signTypedData|sendTransaction|sendRawTransaction|writeContract|PRIVATE_KEY/;
  for (const file of [...sources('../src'), ...sources('../bin')]) {
    assert.doesNotMatch(readFileSync(at(file), 'utf8'), forbidden, file);
  }
  const clients = [...sources('../src'), ...sources('../bin')].filter((file) => readFileSync(at(file), 'utf8').includes('createPublicClient('));
  assert.deepEqual(clients, ['../src/client.mjs'], 'only one file may create a chain client');
});

test('the website copy of the Lens SDK is the one the package ships', () => {
  assert.equal(
    readFileSync(at('../../../apps/web/public/integrate/bell-lens.mjs'), 'utf8').replace(/\r\n/g, '\n'),
    readFileSync(at('../src/bell-lens.mjs'), 'utf8').replace(/\r\n/g, '\n'),
  );
});

test('proofs.json matches the deployment records', () => {
  assert.deepEqual(JSON.parse(readFileSync(at('../src/proofs.json'), 'utf8')), buildProofs());
});

test('amounts are exact or rejected', () => {
  assert.equal(parseAmount('5', 6), 5_000_000n);
  assert.equal(parseAmount('0.000001', 6), 1n);
  assert.equal(parseAmount('0.000707787369354057', 18), 707787369354057n);
  for (const bad of ['', '0', '-1', '1e3', '1,5', '.5', '0.0000001', '9'.repeat(40)]) {
    assert.throws(() => parseAmount(bad, 6), { code: 'INVALID_INPUT' }, bad);
  }
  assert.throws(() => parseAddress('0x123', 'sender'), { code: 'INVALID_INPUT' });
});

test('a hook refusal is read through the Uniswap v4 wrapper', () => {
  const inner = '0xecb1f63f';
  const wrapped = `0x90bfb865${encodeAbiParameters(
    [{ type: 'address' }, { type: 'bytes4' }, { type: 'bytes' }, { type: 'bytes' }],
    ['0xD43DaE57533E3623bE30eBe4B5806C3BB8d5eCC0', '0xb47b2fb1', inner, '0x'],
  ).slice(2)}`;
  assert.equal(decodeRevert(wrapped).name, 'TradeCapExceeded');
  assert.equal(decodeRevert(wrapped).selector, inner);
  const late = encodeErrorResult({ abi: parseAbi(['error DeadlineExpired(uint64)']), errorName: 'DeadlineExpired', args: [1n] });
  assert.equal(decodeRevert(late).name, 'DeadlineExpired');
  assert.equal(decodeRevert('0x').name, null);
  assert.equal(decodeRevert('0xdeadbeef').selector, '0xdeadbeef');
});

test('an RPC address, and any key inside it, never reaches the agent', () => {
  const message = cleanMessage(new Error('HTTP 429 from https://robinhood-mainnet.g.alchemy.com/v2/SECRETKEY and wss://x.example/SECRETKEY'));
  assert.doesNotMatch(message, /SECRETKEY|alchemy/);
});

test('depth math: tick prices and a walk across one flat range', () => {
  assert.equal(sqrtAtTick(0), 1n << 96n);
  assert.ok(sqrtAtTick(60) > sqrtAtTick(0) && sqrtAtTick(-60) < sqrtAtTick(0));
  const s = 1n << 96n;
  const reached = walk({ s, L: 10n ** 18n, tick: 0, ticks: [], target: (s * 1001n) / 1000n, down: false });
  assert.deepEqual(reached, { amount: 10n ** 15n - 1n, reachable: true }); // 0.1% of 1e18, rounded down
  const empty = walk({ s, L: 0n, tick: 0, ticks: [], target: s / 2n, down: true });
  assert.equal(empty.reachable, false);
});

test('claims are read from both shapes of proof file', () => {
  const tx = `0x${'ab'.repeat(32)}`;
  assert.deepEqual(readClaims({ claims: [{ id: 'N1', title: 'A' }], replay: { N1: { verdict: 'PASS', tx } } }), [{ id: 'N1', title: 'A', verdict: 'PASS', tx }]);
  assert.deepEqual(readClaims({ claims: [{ id: 'P1', title: 'B', result: { verdict: 'PARTIAL' } }] }), [{ id: 'P1', title: 'B', verdict: 'PARTIAL', tx: null }]);
  assert.deepEqual(readClaims({ claims: [{ id: 'P2', title: 'C', status: 'TESTED' }] }), [{ id: 'P2', title: 'C', verdict: 'TESTED', tx: null }]);
  assert.deepEqual(readClaims({}), []);
});

test('bad input is refused with a code, before or after the chain is asked', async () => {
  const tools = new Map(allTools({ client: {} }).map((tool) => [tool.name, tool]));
  const answer = await callTool(tools.get('outcry_nest'), { owner: 'nobody' });
  assert.equal(answer.isError, true);
  assert.equal(JSON.parse(answer.content[0].text).error.code, 'INVALID_INPUT');
});

test('a ticket is refused before the chain is read when the sender has not declared eligibility', async () => {
  const ticket = allTools({ client: {} }).find((tool) => tool.name === 'outcry_ticket');
  const sender = '0x6C3659988bd5f9E94F927B3FD7d0Ee3746f8d399';
  for (const action of ['swap', 'auction_order', 'nest_pay']) {
    const answer = await callTool(ticket, { action, sender });
    assert.equal(JSON.parse(answer.content[0].text).error.code, 'ELIGIBILITY_NOT_CONFIRMED', action);
  }
});

test('the call observer hears the tool and the outcome, never the arguments', async () => {
  const seen = [];
  const nest = allTools({ client: {} }).find((tool) => tool.name === 'outcry_nest');
  await callTool(nest, { owner: 'secret-owner' }, (call) => seen.push(call));
  assert.deepEqual(Object.keys(seen[0]).sort(), ['block', 'error', 'ms', 'tool']);
  assert.equal(seen[0].error, 'INVALID_INPUT');
});

test('over stdio the server lists nine read-only tools and reports an unreachable chain', async () => {
  const child = spawn(process.execPath, [at('../bin/outcry.mjs')], { env: { ...process.env, OUTCRY_RPC_URL: 'http://127.0.0.1:9/SECRETKEY' } });
  const replies = new Map();
  let buffer = '';
  const waiting = new Map();
  child.stdout.on('data', (data) => {
    buffer += data;
    for (let end = buffer.indexOf('\n'); end >= 0; end = buffer.indexOf('\n')) {
      const message = JSON.parse(buffer.slice(0, end));
      buffer = buffer.slice(end + 1);
      replies.set(message.id, message);
      waiting.get(message.id)?.(message);
    }
  });
  const send = (message) => child.stdin.write(`${JSON.stringify(message)}\n`);
  const reply = (id) => new Promise((resolve, reject) => {
    if (replies.has(id)) return resolve(replies.get(id));
    const timer = setTimeout(() => reject(new Error(`no reply to ${id}`)), 30_000);
    waiting.set(id, (message) => { clearTimeout(timer); resolve(message); });
  });
  try {
    send({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'test', version: '1' } } });
    await reply(1);
    send({ jsonrpc: '2.0', method: 'notifications/initialized' });
    send({ jsonrpc: '2.0', id: 2, method: 'tools/list' });
    const { tools } = (await reply(2)).result;
    assert.deepEqual(tools.map((tool) => tool.name), [
      'outcry_session', 'outcry_pools', 'outcry_quote', 'outcry_will_it_fill', 'outcry_depth', 'outcry_auction', 'outcry_nest', 'outcry_proofs', 'outcry_ticket',
    ]);
    for (const tool of tools) {
      assert.match(tool.name, /^[a-zA-Z0-9_-]{1,128}$/);
      assert.equal(tool.annotations.readOnlyHint, true);
      assert.ok(tool.outputSchema, tool.name);
      assert.match(tool.description, /Not investment advice/);
    }
    send({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'outcry_session', arguments: {} } });
    const { result } = await reply(3);
    assert.equal(result.isError, true);
    assert.equal(JSON.parse(result.content[0].text).error.code, 'RPC_UNAVAILABLE');
    assert.doesNotMatch(result.content[0].text, /SECRETKEY|127\.0\.0\.1/);
  } finally {
    child.kill();
  }
});

test('the monitor counts a refusal as a fault only when the market should be open', () => {
  const pool = { pair: 'NVDA/USDG', session: 'REGULAR', halt: 'NONE', swaps_accepted: false, blocked_reason: { name: 'PolicyBlocked' }, opening_auction_collecting_orders: false };
  assert.match(refusalFault(pool), /refuses swaps in the REGULAR session: PolicyBlocked/);
  assert.match(refusalFault({ ...pool, session: 'UNKNOWN' }), /no active interval/);
  assert.equal(refusalFault({ ...pool, swaps_accepted: true, blocked_reason: null }), null);
  assert.equal(refusalFault({ ...pool, session: 'CLOSED' }), null);
  assert.equal(refusalFault({ ...pool, halt: 'HALTED' }), null);
  assert.equal(refusalFault({ ...pool, blocked_reason: { name: 'AuctionActive' } }), null);
  assert.equal(refusalFault({ ...pool, opening_auction_collecting_orders: true }), null);
});
