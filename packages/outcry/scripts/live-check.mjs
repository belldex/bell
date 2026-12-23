#!/usr/bin/env node
/**
 * Calls every tool against mainnet and prints what an agent would get. Nothing is signed or sent.
 *   OUTCRY_RPC_URL=... node scripts/live-check.mjs [--block N] [--sender 0x..] [--owner 0x..]
 * --block pins every tool to a past block (needs an RPC that keeps old state), e.g. one when the pool was open.
 */
import { createReadClient } from '../src/client.mjs';
import { allTools, callTool } from '../src/server.mjs';

const flag = (name, fallback) => { const i = process.argv.indexOf(`--${name}`); return i > 0 ? process.argv[i + 1] : fallback; };
const base = createReadClient(process.env.OUTCRY_RPC_URL || undefined);
const pinned = flag('block');
const client = pinned ? { ...base, getBlock: (args) => base.getBlock(args ?? { blockNumber: BigInt(pinned) }) } : base;
const tools = new Map(allTools({ client }).map((tool) => [tool.name, tool]));

const sender = flag('sender', '0xEC31CECaB7D5B3D16c268c07Cf5055D555aDAd91');
const owner = flag('owner', '0x6C3659988bd5f9E94F927B3FD7d0Ee3746f8d399');
const calls = [
  ['outcry_session', {}],
  ['outcry_pools', {}],
  ['outcry_quote', { token_in: 'USDG', token_out: 'NVDA', amount_in: '0.1' }],
  ['outcry_quote', { token_in: 'USDG', token_out: 'NVDA', amount_in: '500' }],
  ['outcry_will_it_fill', { token_in: 'USDG', token_out: 'NVDA', amount_in: '0.1', sender }],
  ['outcry_will_it_fill', { token_in: 'USDG', token_out: 'NVDA', amount_in: '500', sender }],
  ['outcry_depth', { pool: 'NVDA' }],
  ['outcry_auction', { ticker: 'NVDA' }],
  ['outcry_nest', { owner }],
  ['outcry_proofs', { module: 'nest' }],
  ['outcry_quote', { token_in: 'USDG', token_out: 'NVDA', amount_out: '0.001' }],
  ['outcry_ticket', { action: 'nest_pay', owner, sender: owner, amount_in: '0.1', eligibility_confirmed: true }],
  ['outcry_quote', { token_in: 'USDG', token_out: 'DOGE', amount_in: '1' }],
];

let failures = 0;
for (const [name, args] of calls) {
  const started = Date.now();
  const result = await callTool(tools.get(name), args);
  const expectedError = args.token_out === 'DOGE';
  if (Boolean(result.isError) !== expectedError) failures += 1;
  console.log(`\n## ${name} ${JSON.stringify(args)} (${Date.now() - started} ms)${result.isError ? ' ERROR' : ''}`);
  console.log(result.content[0].text.slice(0, Number(flag('width', 1100))));
}
console.log(`\n${failures === 0 ? 'ALL ANSWERED' : `${failures} UNEXPECTED RESULTS`}`);
process.exit(failures === 0 ? 0 : 1);
