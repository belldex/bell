#!/usr/bin/env node
/**
 * Deploys Closing Bell on Robinhood Chain mainnet: the CloseRegistry and one BellClosingAuction each for NVDA and ANT, then binds each auction to its
 * stock in the registry and locks the registry. Dry run by default: it reads every live contract the constructors will point at, simulates the
 * deployments and prints the plan with the cost against the deployer's balance. It sends nothing without --broadcast.
 *
 *   node scripts/v5/deploy-closing-bell.mjs                 # dry run
 *   node scripts/v5/deploy-closing-bell.mjs --broadcast     # six transactions: three deployments, two bindings, one lock
 *
 * Everything is fixed here because the contracts have no owner and no setters. Where a value must match what is already live, it is read from the live
 * Opening Bell auction of the same stock (calendar, asset id, tokens, minimum order sizes, window length, settle timeout, order cap) so the closing
 * auction cannot drift from the opening one. docs/v5-decisions.md gives the evidence for the choices that are new.
 */
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { createPublicClient, createWalletClient, http, parseAbi, encodeDeployData, encodeFunctionData, encodePacked, keccak256, getContractAddress, getAddress } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';

// An RPC error carries the endpoint URL, which may hold a key: print the first line of the message only.
const fail = (e) => { console.error(String(e?.shortMessage ?? e?.message ?? e).split(/\r?\n/)[0].slice(0, 300)); process.exit(1); };
process.on('uncaughtException', fail);
process.on('unhandledRejection', fail);
const broadcast = process.argv.includes('--broadcast');
const encodeCall = (abi, functionName, args) => encodeFunctionData({ abi, functionName, args });
const env = {};
try { for (const l of readFileSync('.env', 'utf8').split(/\r?\n/)) { const m = l.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/); if (m) env[m[1]] = m[2].trim().replace(/^['"]|['"]$/g, ''); } } catch { /* CI */ }
for (const [k, v] of Object.entries(process.env)) if (v) env[k] = v;
const rpc = env.RH_MAINNET_RPC_SECONDARY || env.RH_MAINNET_RPC_PRIMARY;
const key = env.RH_MAINNET_DEPLOYER_PRIVATE_KEY;
if (!rpc || !key) throw new Error('RH_MAINNET_RPC_SECONDARY (or PRIMARY) and RH_MAINNET_DEPLOYER_PRIVATE_KEY are needed');
const account = privateKeyToAccount(key.startsWith('0x') ? key : `0x${key}`);
const pc = createPublicClient({ transport: http(rpc) });
const wc = createWalletClient({ account, transport: http(rpc) });
if (await pc.getChainId() !== 4663) throw new Error('RPC is not Robinhood mainnet');

const pq = JSON.parse(readFileSync('evidence/deploy/pq-hooks-mainnet.json', 'utf8'));
const halt = JSON.parse(readFileSync('evidence/deploy/halt-stack-4663.json', 'utf8'));
const mainnet = JSON.parse(readFileSync('evidence/deploy/mainnet-4663.json', 'utf8'));
const art = (name) => JSON.parse(readFileSync(`contracts/out/${name}.sol/${name}.json`, 'utf8'));
const registryArt = art('CloseRegistry');
const auctionArt = art('BellClosingAuction');

// The reference is read when the first order of a cycle arrives and must be at most MAX_REFERENCE_AGE old. NVDA's Chainlink feed was measured on
// 7 Dec 2026: its longest gap between rounds in the last 14 rounds was 1,535 s, so 1,800 s would sometimes find it stale; one hour covers that
// with margin and is still far fresher than the six hours Upstairs allows. ANT has no feed; its attested price changes only when a swap carries a
// report, so the same one hour means a report must have landed in the hour before the window.
const MAX_REFERENCE_AGE = 3600;
const STOCKS = {
  NVDA: {
    pool: '0x8a96c3e3ef5a1cca5c4db6254b3451b959877c2595fed7b04c124eb9d3bfffef', openingRegistry: pq.contracts.auctionRegistry,
    referenceKind: 1, referenceSource: '0x379EC4f7C378F34a1B47E4F3cbeBCbAC3E8E9F15', referenceFeedDecimals: 8,
  },
  ANT: {
    pool: '0x4a956b0c5cd1c87f7480d652099a2f346667b7d978b6d8d6441a1c39664e5940', openingRegistry: halt.contracts.auctionRegistry,
    referenceKind: 2, referenceSource: '0xcc73fc8265630a7b7873028f77584037273d70c2', referenceFeedDecimals: 0,
  },
};

const A = parseAbi([
  'function auctionFor(bytes32) view returns (address)', 'function calendarRegistry() view returns (address)', 'function assetId() view returns (bytes32)',
  'function quoteToken() view returns (address)', 'function baseToken() view returns (address)', 'function minOrderSizeQuote() view returns (uint128)',
  'function minOrderSizeBase() view returns (uint128)', 'function auctionLead() view returns (uint32)', 'function settleTimeout() view returns (uint32)',
  'function maxOrders() view returns (uint8)', 'function decimals() view returns (uint8)',
  'function extsload(bytes32) view returns (bytes32)', 'function latestRoundData() view returns (uint80,int256,uint256,uint256,uint80)',
  'function referencePrice18() view returns (uint128)', 'function referenceAt() view returns (uint64)',
]);
const read = (address, functionName, args = []) => pc.readContract({ address, abi: A, functionName, args });

const plan = {};
for (const [symbol, s] of Object.entries(STOCKS)) {
  const opening = await read(s.openingRegistry, 'auctionFor', [s.pool]);
  if (/^0x0+$/.test(opening)) throw new Error(`the ${symbol} pool has no Opening Bell auction`);
  const [calendar, assetId, quote, base, minQuote, minBase, lead, timeout, maxOrders] = await Promise.all(
    ['calendarRegistry', 'assetId', 'quoteToken', 'baseToken', 'minOrderSizeQuote', 'minOrderSizeBase', 'auctionLead', 'settleTimeout', 'maxOrders'].map((f) => read(opening, f)),
  );
  // The pool must exist, and the price must have the orientation the contract is told: USDG is currency0 when its address is the lower one.
  const quoteIsCurrency0 = BigInt(quote) < BigInt(base);
  const slot = await pc.readContract({ address: mainnet.poolManager, abi: A, functionName: 'extsload', args: [keccak256(encodePacked(['bytes32', 'uint256'], [s.pool, 6n]))] }).catch(() => null); // StateLibrary: the slot of Pool.State.slot0
  plan[symbol] = { opening, calendar, assetId, quote, base, minQuote, minBase, lead, timeout, maxOrders, quoteIsCurrency0, poolSlot: slot };
  if (!slot || BigInt(slot) === 0n) throw new Error(`the ${symbol} pool has no price in the PoolManager`);
}

// the reference sources must answer right now, or the first window would find nothing
const refReport = {};
{
  const f = STOCKS.NVDA.referenceSource;
  const [, answer, , updatedAt] = await pc.readContract({ address: f, abi: A, functionName: 'latestRoundData' });
  refReport.NVDA = { price: Number(answer) / 1e8, updatedAt: Number(updatedAt), ageSeconds: Math.floor(Date.now() / 1000) - Number(updatedAt) };
  const [price, at] = await Promise.all([read(STOCKS.ANT.referenceSource, 'referencePrice18'), read(STOCKS.ANT.referenceSource, 'referenceAt')]);
  refReport.ANT = { price: Number(price) / 1e18, updatedAt: Number(at), ageSeconds: Math.floor(Date.now() / 1000) - Number(at) };
}

const nonce = await pc.getTransactionCount({ address: account.address });
const registryAddress = getContractAddress({ from: account.address, nonce });
const auctionAddress = { NVDA: getContractAddress({ from: account.address, nonce: nonce + 1 }), ANT: getContractAddress({ from: account.address, nonce: nonce + 2 }) };
const registryArgs = [account.address];
const configFor = (symbol) => {
  const p = plan[symbol]; const s = STOCKS[symbol];
  return {
    calendarRegistry: p.calendar, haltRegistry: halt.contracts.haltRegistry, closeRegistry: registryAddress, assetId: p.assetId, quoteToken: p.quote, baseToken: p.base,
    poolManager: mainnet.poolManager, poolId: s.pool, quoteIsCurrency0: p.quoteIsCurrency0, referenceKind: s.referenceKind, referenceSource: s.referenceSource,
    referenceFeedDecimals: s.referenceFeedDecimals, maxReferenceAge: MAX_REFERENCE_AGE, auctionLead: p.lead, settleTimeout: p.timeout, maxOrders: p.maxOrders,
    minOrderSizeQuote: p.minQuote, minOrderSizeBase: p.minBase,
  };
};
const deployData = { registry: encodeDeployData({ abi: registryArt.abi, bytecode: registryArt.bytecode.object, args: registryArgs }) };
for (const symbol of Object.keys(STOCKS)) deployData[symbol] = encodeDeployData({ abi: auctionArt.abi, bytecode: auctionArt.bytecode.object, args: [configFor(symbol)] });

// gas: the registry directly; the auctions with the registry's code placed at its predicted address, so their constructors see it
const gasRegistry = await pc.estimateGas({ account: account.address, data: deployData.registry });
const override = [{ address: registryAddress, code: registryArt.deployedBytecode.object }];
const gasAuction = {};
// from another address, so the simulated creation does not land on the registry's predicted address
const SIM = '0x0000000000000000000000000000000000000001';
for (const symbol of Object.keys(STOCKS)) gasAuction[symbol] = await pc.estimateGas({ account: SIM, data: deployData[symbol], stateOverride: override });
const gasPrice = await pc.getGasPrice();
const total = (gasRegistry + gasAuction.NVDA + gasAuction.ANT + 3n * 60_000n) * gasPrice;
const balance = await pc.getBalance({ address: account.address });
console.log(JSON.stringify({
  mode: broadcast ? 'BROADCAST' : 'DRY', deployer: account.address, closeRegistry: registryAddress, auctions: auctionAddress, maxReferenceAge: MAX_REFERENCE_AGE,
  reference: refReport, perStock: Object.fromEntries(Object.entries(plan).map(([k, v]) => [k, { opening: v.opening, calendar: v.calendar, assetId: v.assetId, quoteIsCurrency0: v.quoteIsCurrency0, windowSeconds: v.lead, settleTimeout: v.timeout, maxOrders: v.maxOrders, minQuote: String(v.minQuote), minBase: String(v.minBase) }])),
  gas: { registry: String(gasRegistry), NVDA: String(gasAuction.NVDA), ANT: String(gasAuction.ANT) }, costEthApprox: Number(total) / 1e18, deployerEth: Number(balance) / 1e18,
}, null, 2));
if (!broadcast) { console.log('dry run: nothing sent'); process.exit(0); }
if (balance < (total * 13n) / 10n) throw new Error(`the deployer holds ${Number(balance) / 1e18} ETH and the run needs about ${Number(total) / 1e18} ETH with a margin: nothing sent`);

const send = async (label, tx) => {
  const hash = await wc.sendTransaction(tx);
  const r = await pc.waitForTransactionReceipt({ hash });
  if (r.status !== 'success') throw new Error(`${label} failed: ${hash}`);
  console.log(`${label}: ${hash} block ${r.blockNumber}`);
  return { hash, block: Number(r.blockNumber), address: r.contractAddress };
};
const txs = {};
txs.registry = await send('CloseRegistry', { data: deployData.registry, gas: (gasRegistry * 13n) / 10n });
if (getAddress(txs.registry.address) !== getAddress(registryAddress)) throw new Error('the registry landed at an unexpected address: stop');
for (const symbol of Object.keys(STOCKS)) {
  txs[symbol] = await send(`BellClosingAuction ${symbol}`, { data: deployData[symbol], gas: (gasAuction[symbol] * 13n) / 10n });
  if (getAddress(txs[symbol].address) !== getAddress(auctionAddress[symbol])) throw new Error(`the ${symbol} auction landed at an unexpected address: stop`);
}
const REG = parseAbi(['function bind(address asset, address auction)', 'function lock()']);
for (const symbol of Object.keys(STOCKS)) txs[`bind${symbol}`] = await send(`bind ${symbol}`, { to: registryAddress, data: encodeCall(REG, 'bind', [plan[symbol].base, auctionAddress[symbol]]), gas: 120_000n });
txs.lock = await send('lock', { to: registryAddress, data: encodeCall(REG, 'lock', []), gas: 80_000n });

mkdirSync('evidence/v5', { recursive: true });
writeFileSync('evidence/v5/deploy.json', `${JSON.stringify({
  chainId: 4663, deployedAt: new Date().toISOString(), deployer: account.address, closeRegistry: { address: registryAddress, ...txs.registry },
  auctions: Object.fromEntries(Object.keys(STOCKS).map((s) => [s, { address: auctionAddress[s], tx: txs[s].hash, block: txs[s].block, asset: plan[s].base, assetId: plan[s].assetId, pool: STOCKS[s].pool, opening: plan[s].opening, config: Object.fromEntries(Object.entries(configFor(s)).map(([k, v]) => [k, typeof v === 'bigint' ? String(v) : v])) }])),
  bindings: { NVDA: txs.bindNVDA.hash, ANT: txs.bindANT.hash, lock: txs.lock.hash },
  note: 'No owner, no setter, no proxy. The registry binding is locked: no other asset or auction can ever be bound.',
}, null, 2)}\n`);
console.log('wrote evidence/v5/deploy.json');
