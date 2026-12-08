#!/usr/bin/env node
/**
 * Day-to-day operation of Closing Bell. Reads evidence/v5/deploy.json. Every command that sends a transaction is a dry run (a simulation) unless
 * --broadcast is given, and the commands that move tokens (order, backup) say so in their output first.
 *
 *   node scripts/v5/close-ops.mjs status [--stock NVDA]
 *   node scripts/v5/close-ops.mjs arm|sample|settle|refund --stock NVDA [--key LP_TEST_PRIVATE_KEY] [--broadcast]
 *   node scripts/v5/close-ops.mjs order --stock NVDA --side buy|sell --amount 1 --limit-usd 138.1 --key LP_TEST_PRIVATE_KEY [--broadcast]
 *   node scripts/v5/close-ops.mjs backup --stock NVDA --buy-key LP_TEST_PRIVATE_KEY --sell-key LP_TEST_PRIVATE_KEY_2 [--usdg 1] [--broadcast]
 *   node scripts/v5/close-ops.mjs transfer --stock NVDA --token usdg|stock --amount 2 --to 0x... --key RH_MAINNET_DEPLOYER_PRIVATE_KEY [--broadcast]
 *   node scripts/v5/close-ops.mjs claim --stock NVDA [--cycle 1] --key LP_TEST_PRIVATE_KEY [--broadcast]     # sends every order's fill and refund back to its owner
 *   node scripts/v5/close-ops.mjs probe --stock NVDA --kind tooEarly|tooLate|outOfBand --key LP_TEST_PRIVATE_KEY --broadcast
 *
 * `probe` sends an order that is expected to revert, with a fixed gas limit so the revert lands on chain, and records its hash in evidence/v5/inputs.json
 * for claims V5-2 and V5-6. Send it at 15:49 ET (tooEarly), at 16:01 ET (tooLate), or inside the window with a limit far from the reference (outOfBand).
 * `backup` places one buy and one sell from two different team wallets, a tenth of a percent either side of the reference, so a day with no outside
 * orders still clears. Those orders are team orders and the proof says so. --amount is in USDG for a buy and in whole stock tokens for a sell.
 */
import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs';
import { createPublicClient, createWalletClient, http, fallback, parseAbi, parseUnits, formatUnits } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';

const fail = (e) => { console.error(String(e?.shortMessage ?? e?.message ?? e).split(/\r?\n/)[0].slice(0, 300)); process.exit(1); };
process.on('uncaughtException', fail);
process.on('unhandledRejection', fail);
const [command = 'status'] = process.argv.slice(2);
const arg = (n, d) => { const i = process.argv.indexOf(`--${n}`); return i > 0 ? process.argv[i + 1] : d; };
const broadcast = process.argv.includes('--broadcast');
const env = {};
try { for (const l of readFileSync('.env', 'utf8').split(/\r?\n/)) { const m = l.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/); if (m) env[m[1]] = m[2].trim().replace(/^['"]|['"]$/g, ''); } } catch { /* CI */ }
for (const [k, v] of Object.entries(process.env)) if (v) env[k] = v;
const deploy = JSON.parse(readFileSync('evidence/v5/deploy.json', 'utf8'));
const stock = arg('stock', 'NVDA');
const info = deploy.auctions[stock];
if (!info) throw new Error(`unknown stock ${stock}`);
const rpc = env.RH_MAINNET_RPC_SECONDARY || env.RH_MAINNET_RPC_PRIMARY;
const transport = fallback([...new Set([rpc, env.RH_MAINNET_RPC_PRIMARY].filter(Boolean))].map((url) => http(url)));
const pc = createPublicClient({ transport });
const A = parseAbi([
  'function armNext() returns (bool)', 'function sample()', 'function settle()', 'function refund()', 'function submitOrder(bool,uint128,uint160) returns (uint32)',
  'function claimUnfilled(uint64,uint32)', 'function cycleOrderCount(uint64) view returns (uint32)', 'function cycleOrderId(uint64,uint32) view returns (uint32)', 'function order(uint32) view returns (address,uint128,uint160,uint64,bool,bool,bool)',
  'function cycleId() view returns (uint64)', 'function closeTime() view returns (uint64)', 'function currentStage() view returns (uint8)',
  'function orderCount() view returns (uint32)', 'function indicativeClearing() view returns (uint160,uint128)', 'function sampleCount(uint64) view returns (uint256)',
  'function referenceNow() view returns (uint256,uint64,bool)', 'function cycleTradingDay(uint64) view returns (uint32)', 'function cycleReference18(uint64) view returns (uint256)',
]);
const ERC = parseAbi(['function transfer(address,uint256) returns (bool)', 'function approve(address,uint256) returns (bool)', 'function allowance(address,address) view returns (uint256)', 'function balanceOf(address) view returns (uint256)']);
const STAGE = ['IDLE', 'ARMED', 'OPEN', 'LOCKED', 'SETTLED', 'REFUNDED'];
const Q96 = 2n ** 96n;
const q = (functionName, args = []) => pc.readContract({ address: info.address, abi: A, functionName, args });
const account = (name) => { const k = env[name]; if (!k) throw new Error(`${name} is not set`); return privateKeyToAccount(k.startsWith('0x') ? k : `0x${k}`); };
const decimals = { quote: 6, base: 18 };
/** A limit in USD per whole stock token, as quote raw per base raw scaled by 2^96. */
const limitX96 = (usd) => (BigInt(Math.round(usd * 1e6)) * Q96 * 10n ** BigInt(decimals.quote)) / (10n ** BigInt(decimals.base) * 10n ** 6n);

const pause = (ms) => new Promise((r) => setTimeout(r, ms));

/** Send with the second RPC behind the first. The nonce is kept between attempts, so a retry cannot send the same action twice; it is read again only
 *  when the node says it is wrong, which is what a node lagging behind the last transaction looks like. */
async function submit(client, wallet, address, params) {
  let nonce = await client.getTransactionCount({ address, blockTag: 'pending' });
  let last;
  for (let attempt = 0; attempt < 4; attempt += 1) {
    try { return await wallet.writeContract({ ...params, nonce }); }
    catch (e) {
      last = e;
      await pause(2500);
      if (/nonce/i.test(String(e?.details ?? e?.shortMessage ?? e?.message ?? ''))) nonce = await client.getTransactionCount({ address, blockTag: 'pending' });
    }
  }
  throw last;
}

async function send(label, who, to, abi, functionName, args) {
  // a node can lag behind the transaction just mined (an approval, say): simulate again before giving up
  let sim;
  for (let attempt = 1; !sim; attempt += 1) {
    try { sim = await pc.simulateContract({ account: who, address: to, abi, functionName, args }); }
    catch (e) { if (!broadcast || attempt >= 5) throw e; await pause(2500); }
  }
  if (!broadcast) { console.log(`simulated ok: ${label}`); return null; }
  const hash = await submit(pc, createWalletClient({ account: who, transport }), who.address, sim.request);
  const r = await pc.waitForTransactionReceipt({ hash });
  if (r.status !== 'success') throw new Error(`${label} reverted ${hash}`);
  console.log(`${label}: ${hash} block ${r.blockNumber}`);
  return hash;
}

async function placeOrder(keyName, side, amountText, usd) {
  const who = account(keyName);
  const buy = side === 'buy';
  const token = buy ? deploy.auctions[stock].config.quoteToken : deploy.auctions[stock].config.baseToken;
  const amount = parseUnits(String(amountText), buy ? decimals.quote : decimals.base);
  console.log(`MOVES TOKENS: ${buy ? 'buy' : 'sell'} order of ${amountText} ${buy ? 'USDG' : stock} at a limit of ${usd} USD from ${who.address} into escrow${broadcast ? '' : ' (simulation only)'}`);
  // running this again never places a second order of the same side from the same wallet
  const cycle = await q('cycleId');
  for (let i = 0; i < await q('cycleOrderCount', [cycle]); i += 1) {
    const o = await q('order', [await q('cycleOrderId', [cycle, i])]);
    if (o[0] === who.address && o[4] === buy && !o[5]) return console.log(`already placed: a ${side} order from ${who.address} is in cycle ${cycle}`);
  }
  const allowanceNow = () => pc.readContract({ address: token, abi: ERC, functionName: 'allowance', args: [who.address, info.address] });
  const allowance = await allowanceNow();
  if (allowance < amount) {
    await send('approve', who, token, ERC, 'approve', [info.address, amount]);
    for (let i = 0; broadcast && i < 15 && (await allowanceNow()) < amount; i += 1) await pause(1000);
  }
  if (!broadcast && allowance < amount) { console.log('the order itself is simulated after the approval exists; run with --broadcast'); return; }
  await send(`submitOrder ${side}`, who, info.address, A, 'submitOrder', [buy, amount, limitX96(usd)]);
}

if (command === 'status') {
  const [cycle, stage, close, orders, ref] = await Promise.all([q('cycleId'), q('currentStage'), q('closeTime'), q('orderCount'), q('referenceNow')]);
  const [px, matched] = await q('indicativeClearing');
  console.log(JSON.stringify({
    stock, auction: info.address, cycle: String(cycle), stage: STAGE[stage], closeTimeUtc: close ? new Date(Number(close) * 1000).toISOString() : null, orders,
    reference: { price: formatUnits(ref[0], 18), publishedUtc: ref[1] ? new Date(Number(ref[1]) * 1000).toISOString() : null, freshEnoughToOpenAWindow: ref[2] },
    indicativeClearing: { priceX96: String(px), matchedBase: String(matched) }, samples: cycle ? String(await q('sampleCount', [cycle])) : '0',
  }, null, 2));
} else if (command === 'arm' || command === 'sample' || command === 'settle' || command === 'refund') {
  const who = account(arg('key', 'LP_TEST_PRIVATE_KEY'));
  if (command === 'sample' && broadcast) { // the contract takes one sample a minute: a late earlier step must not turn this one into a failure
    const cycle = await q('cycleId');
    const taken = await q('sampleCount', [cycle]);
    if (taken > 0n) {
      const [at] = await pc.readContract({ address: info.address, abi: parseAbi(['function sampleAt(uint64,uint256) view returns (uint64,uint160)']), functionName: 'sampleAt', args: [cycle, taken - 1n] });
      const wait = Math.min(70, Number(at) + 62 - Number((await pc.getBlock()).timestamp)); // the chain's clock, not this computer's
      if (wait > 0) await pause(wait * 1000);
    }
  }
  await send(command, who, info.address, A, { arm: 'armNext', sample: 'sample', settle: 'settle', refund: 'refund' }[command], []);
} else if (command === 'order') {
  await placeOrder(arg('key'), arg('side'), arg('amount'), Number(arg('limit-usd')));
} else if (command === 'backup') {
  const [refPrice, , fresh] = await q('referenceNow');
  if (!fresh) throw new Error('the reference is stale, so no window can open and no order would be accepted');
  const ref = Number(formatUnits(refPrice, 18));
  const usdg = Number(arg('usdg', '1'));
  const stockAmount = (usdg / ref).toFixed(6);
  console.log(`reference ${ref} USD: a buy of ${usdg} USDG and a sell of ${stockAmount} ${stock}, from two different team wallets`);
  await placeOrder(arg('buy-key'), 'buy', usdg, +(ref * 1.001).toFixed(4));
  await placeOrder(arg('sell-key'), 'sell', stockAmount, +(ref * 0.999).toFixed(4));
} else if (command === 'claim') {
  const who = account(arg('key', 'LP_TEST_PRIVATE_KEY'));
  const cycle = BigInt(arg('cycle', String(await q('cycleId'))));
  const count = await q('cycleOrderCount', [cycle]);
  console.log(`cycle ${cycle} has ${count} orders; each claim sends the owner its fill and refund`);
  for (let i = 0; i < count; i += 1) {
    const id = await q('cycleOrderId', [cycle, i]);
    const o = await q('order', [id]);
    if (o[5] || o[6]) { console.log(`order ${id}: already cancelled or claimed`); continue; }
    await send(`claimUnfilled order ${id}`, who, info.address, A, 'claimUnfilled', [cycle, id]);
  }
} else if (command === 'transfer') {
  const who = account(arg('key'));
  const useQuote = arg('token') === 'usdg';
  const token = useQuote ? info.config.quoteToken : info.config.baseToken;
  const amount = parseUnits(String(arg('amount')), useQuote ? decimals.quote : decimals.base);
  console.log(`MOVES TOKENS: ${arg('amount')} ${useQuote ? 'USDG' : stock} from ${who.address} to ${arg('to')}${broadcast ? '' : ' (simulation only)'}`);
  await send('transfer', who, token, ERC, 'transfer', [arg('to'), amount]);
} else if (command === 'probe') {
  const who = account(arg('key'));
  const kind = arg('kind');
  const field = { tooEarly: 'tooEarlyOrderTx', tooLate: 'tooLateOrderTx', outOfBand: 'outOfBandOrderTx' }[kind];
  if (!field) throw new Error('--kind is tooEarly, tooLate or outOfBand');
  const [refPrice] = await q('referenceNow');
  const ref = Number(formatUnits(refPrice, 18)) || 100;
  const usd = kind === 'outOfBand' ? +(ref * 1.1).toFixed(4) : +ref.toFixed(4); // ten percent above the reference is far outside the 150 bps band
  const args = [true, parseUnits('1', decimals.quote), limitX96(usd)];
  console.log(`EXPECTED TO REVERT (${kind}): a buy of 1 USDG at a limit of ${usd} USD. Nothing moves; only gas is spent.`);
  try { await pc.simulateContract({ account: who, address: info.address, abi: A, functionName: 'submitOrder', args }); console.log('the simulation does NOT revert right now, so this probe would be a real order: not sent'); process.exit(1); }
  catch (e) { console.log(`the simulation reverts now: ${String(e?.cause?.reason ?? e?.cause?.signature ?? e?.shortMessage ?? e).split(/\r?\n/)[0].slice(0, 120)}`); }
  if (!broadcast) { console.log('dry run: nothing sent'); process.exit(0); }
  const hash = await submit(pc, createWalletClient({ account: who, transport }), who.address, { address: info.address, abi: A, functionName: 'submitOrder', args, gas: 400_000n });
  const r = await pc.waitForTransactionReceipt({ hash });
  if (r.status !== 'reverted') throw new Error(`the probe did not revert: ${hash}`);
  const file = 'evidence/v5/inputs.json';
  const inputs = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : {};
  inputs[field] = hash;
  mkdirSync('evidence/v5', { recursive: true });
  writeFileSync(file, `${JSON.stringify(inputs, null, 2)}\n`);
  console.log(`reverted on chain as expected: ${hash}, recorded as ${field}`);
} else {
  throw new Error(`unknown command ${command}`);
}
