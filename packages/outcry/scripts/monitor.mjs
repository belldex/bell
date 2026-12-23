#!/usr/bin/env node
/**
 * Checks the hosted endpoint from outside, the way an agent uses it. Exits 1 when something an agent relies on is broken.
 *   node scripts/monitor.mjs [--endpoint https://mcp.bellstocks.tech] [--grace 600]
 * --grace is how long, in seconds, a pool may refuse swaps in an open session before it counts: after a session change the pool waits for its checkpoint.
 */
import { refusalFault } from './monitor-rules.mjs';

const flag = (name, fallback) => { const i = process.argv.indexOf(`--${name}`); return i > 0 ? process.argv[i + 1] : fallback; };
const ENDPOINT = flag('endpoint', 'https://mcp.bellstocks.tech');
const GRACE_MS = Number(flag('grace', '600')) * 1000;
const KEEPER = '0x14B71d1BA5dE1e718B1f1e05c8ec0333FE1d0079'; // checkpoints the v7.1 pool after each session change
const RPC = 'https://bellstocks.tech/rpc'; // the public RPC is unreachable from some networks
const AGENT = 'bell-outcry-monitor'; // the server leaves these calls out of its published counts

const problems = [];
const warnings = [];

async function call(name, args) {
  const response = await fetch(`${ENDPOINT}/mcp`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', 'user-agent': AGENT },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }),
    signal: AbortSignal.timeout(60_000),
  });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  const text = await response.text();
  const message = JSON.parse(text.startsWith('{') ? text : text.split('\n').find((line) => line.startsWith('data: ')).slice(6));
  const body = JSON.parse(message.result.content[0].text);
  if (message.result.isError) throw new Error(`${body.error.code}: ${body.error.message}`);
  return body;
}

async function check(label, run, retryAfterMs = 20_000) {
  // One retry, so a single rate-limited read does not raise an alert.
  for (let attempt = 1; ; attempt += 1) {
    try {
      const note = await run();
      console.log(`ok    ${label}${note ? `: ${note}` : ''}`);
      return;
    } catch (error) {
      if (attempt === 2) { problems.push(`${label}: ${error.message}`); return; }
      await new Promise((resolve) => setTimeout(resolve, retryAfterMs));
    }
  }
}

await check('endpoint answers', async () => {
  const response = await fetch(ENDPOINT, { signal: AbortSignal.timeout(30_000) });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return (await response.json()).version;
});

await check('session is readable', async () => {
  const { pools } = await call('outcry_session', {});
  if (!pools.length) throw new Error('no pool is listed');
  for (const pool of pools) if (pool.halt !== 'NONE') warnings.push(`${pool.pair} is halted: ${pool.halt}`);
  return pools[0].session;
});

await check('swaps are taken while the market is open', async () => {
  const { pools } = await call('outcry_session', {});
  const faults = pools.map(refusalFault).filter(Boolean);
  if (faults.length) throw new Error(faults.join('; '));
  return pools.map((pool) => `${pool.pair} ${pool.swaps_accepted ? 'open' : `closed (${pool.session})`}`).join(', ');
}, GRACE_MS);

await check('quote agrees with the Uniswap Quoter', async () => {
  const quote = await call('outcry_quote', { token_in: 'USDG', token_out: 'NVDA', amount_in: '0.1' });
  if (!quote.fill) return `refused (${quote.refused?.name}), nothing to compare`;
  if (quote.uniswap_quoter?.match === false) throw new Error(`Lens says ${quote.amount_out.raw}, Quoter disagrees`);
  return 'match';
});

await check('a ticket can be built', async () => {
  // A Nest payment works at any hour; the team's own address and Nest are used, and nothing is sent.
  const owner = '0x6C3659988bd5f9E94F927B3FD7d0Ee3746f8d399';
  try {
    await call('outcry_ticket', { action: 'nest_pay', owner, sender: owner, amount_in: '0.000001', eligibility_confirmed: true });
  } catch (error) {
    if (!/INSUFFICIENT_(BALANCE|GAS)/.test(error.message)) throw error;
    return 'the server answered; the test address is out of funds';
  }
  return 'simulated';
});

try {
  const response = await fetch(RPC, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'eth_getBalance', params: [KEEPER, 'latest'] }),
  });
  const eth = Number(BigInt((await response.json()).result)) / 1e18;
  // Alerts before the pool stops: without gas the keeper cannot checkpoint it after the next session change.
  if (eth < 0.0003) problems.push(`the v7.1 keeper ${KEEPER} holds ${eth} ETH and needs gas`);
} catch (error) {
  warnings.push(`the keeper balance could not be read: ${error.message}`);
}

for (const warning of warnings) console.log(`::warning::${warning}`);
for (const problem of problems) console.log(`::error::${problem}`);
process.exit(problems.length ? 1 : 0);
