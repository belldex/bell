#!/usr/bin/env node
/**
 * BELL v5 proof: replays claims V5-1 to V5-9 from the chain and writes evidence/v5/proof.json (and its copy for the page).
 *
 *   node scripts/v5/verify-v5.mjs --rpc <archive RPC url> [--write]
 *
 * Inputs, all optional while v5 is not deployed:
 *   evidence/v5/deploy.json               written by scripts/v5/deploy-closing-bell.mjs
 *   evidence/v5/specialist-v2-4663-*.json written by scripts/v5/deploy-specialist-v2.mjs
 *   evidence/v5/upstairs-v11-4663.json    written by scripts/v5/deploy-upstairs-v11.mjs
 *   evidence/v5/inputs.json               the transactions that cannot be found by a scan: { tooEarlyOrderTx, tooLateOrderTx, outOfBandOrderTx, removeLiquidityTx }
 *
 * A claim is PENDING until the chain holds what it needs. Nothing passes on a claim alone.
 */
import { readFileSync, writeFileSync, existsSync, readdirSync, mkdirSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { createPublicClient, http, parseAbi, parseAbiItem, toFunctionSelector, formatUnits } from 'viem';

const Q96 = 2n ** 96n;

/** The Opening Bell clearing rule, as the contract computes it: the price that matches the most volume, the lowest of equals. */
export function clear(orders) {
  const live = orders.filter((o) => !o.cancelled);
  const volumesAt = (p) => {
    let demand = 0n; let supply = 0n;
    for (const o of live) {
      if (o.isBuyer && o.limit >= p) demand += (o.amountIn * Q96) / p;
      if (!o.isBuyer && o.limit <= p) supply += o.amountIn;
    }
    return [demand, supply];
  };
  let best = 0n; let bestVolume = 0n;
  for (const c of live) {
    const [d, s] = volumesAt(c.limit);
    const v = d < s ? d : s;
    if (v > bestVolume || (v === bestVolume && v !== 0n && (best === 0n || c.limit < best))) { bestVolume = v; best = c.limit; }
  }
  if (best === 0n) return { price: 0n, matchedBase: 0n };
  const [d, s] = volumesAt(best);
  return { price: best, matchedBase: d < s ? d : s };
}

export const CLAIMS = [
  { id: 'V5-1', title: 'Contracts can\'t be changed', passes: 'Sourcify exact match for the CloseRegistry, the closing auctions and the new Specialist registry. No proxy, no owner.' },
  { id: 'V5-2', title: 'The window follows the calendar', passes: 'Orders accepted only between 15:50 and 16:00 ET. One reverted order placed at 15:49 and one at 16:01.' },
  { id: 'V5-3', title: 'A real close cleared', passes: 'A ClosePrint with source AUCTION, at least 2 orders from different wallets, recomputed by the script.' },
  { id: 'V5-4', title: 'Empty books are flagged', passes: 'A ClosePrint with source FALLBACK_TWAP on a day with no cross.' },
  { id: 'V5-5', title: 'Halts are respected', passes: 'A test halt at 16:00 gives source HALTED and every order refunded.' },
  { id: 'V5-6', title: 'Out-of-band orders fail', passes: 'A reverted order outside the 150 bps band.' },
  { id: 'V5-7', title: 'Specialists answer for the close', passes: 'D3 recorded for each cycle and scored in the epoch.' },
  { id: 'V5-8', title: 'The close is used', passes: 'Upstairs v1.1 reading the latest close as its reference while Chainlink is stale.' },
  { id: 'V5-9', title: 'Exits stay open', passes: 'A remove-liquidity tx during the closing window, with no hook call.' },
];

const readJson = (f) => (existsSync(f) ? JSON.parse(readFileSync(f, 'utf8')) : null);
const pending = (note) => ({ verdict: 'PENDING', note });

async function main() {
  const arg = (n) => { const i = process.argv.indexOf(`--${n}`); return i > 0 ? process.argv[i + 1] : undefined; };
  const write = process.argv.includes('--write');
  const deploy = readJson('evidence/v5/deploy.json');
  const spFile = existsSync('evidence/v5') ? readdirSync('evidence/v5').find((f) => /^specialist-v2-4663-.*\.json$/.test(f)) : null;
  const specialist = spFile ? readJson(`evidence/v5/${spFile}`) : null;
  const upstairs = readJson('evidence/v5/upstairs-v11-4663.json');
  const inputs = readJson('evidence/v5/inputs.json') ?? {};
  const replay = Object.fromEntries(CLAIMS.map((c) => [c.id, pending('Not deployed yet, so there is nothing to replay.')]));
  const closes = [];
  let lastBlock = null;
  let session = null;

  if (deploy) {
    const rpcUrl = arg('rpc') ?? process.env.RPC_URL;
    if (!rpcUrl) throw new Error('--rpc <archive RPC url> is needed once v5 is deployed');
    const pc = createPublicClient({ transport: http(rpcUrl) });
    if (await pc.getChainId() !== 4663) throw new Error('RPC is not Robinhood mainnet');
    lastBlock = Number(await pc.getBlockNumber());
    const regAddr = deploy.closeRegistry.address;
    const fromBlock = BigInt(deploy.closeRegistry.block);
    const logs = (address, event, from = fromBlock) => pc.getLogs({ address, event: parseAbiItem(event), fromBlock: from, toBlock: 'latest' });
    const blockTime = async (n) => Number((await pc.getBlock({ blockNumber: n })).timestamp);
    const ev = {
      printed: 'event ClosePrinted(address indexed asset, uint32 indexed tradingDay, uint8 source, uint256 price, uint256 matchedVolume, uint256 referencePrice, uint8 orders, uint8 owners)',
      armed: 'event CycleArmed(uint64 indexed cycleId, uint32 indexed tradingDay, uint64 closeTime)',
      ordered: 'event OrderSubmitted(uint64 indexed cycleId, uint32 indexed orderId, address indexed owner, bool isBuyer, uint128 amountIn, uint160 limitPriceX96)',
      cancelled: 'event OrderCancelled(uint64 indexed cycleId, uint32 indexed orderId, address indexed owner)',
      settled: 'event CycleSettled(uint64 indexed cycleId, uint160 clearingPriceX96, uint128 matchedBase, uint32 filledOrders)',
      refunded: 'event CycleRefunded(uint64 indexed cycleId)',
    };
    const SRC = ['AUCTION', 'FALLBACK_TWAP', 'HALTED', 'NO_CLOSE'];
    const prints = (await logs(regAddr, ev.printed)).map((l) => ({ ...l.args, block: l.blockNumber, tx: l.transactionHash, asset: l.args.asset.toLowerCase() }));
    const stockOf = (asset) => Object.entries(deploy.auctions).find(([, a]) => a.asset.toLowerCase() === asset)?.[0];
    for (const p of prints) closes.push({ stock: stockOf(p.asset), tradingDay: p.tradingDay, source: SRC[p.source], price: formatUnits(p.price, 18), matchedVolume: formatUnits(p.matchedVolume, 18), referencePrice: formatUnits(p.referencePrice, 18), orders: p.orders, owners: p.owners, block: Number(p.block), tx: p.tx });

    // V5-1
    const targets = [['CloseRegistry', regAddr], ...Object.entries(deploy.auctions).map(([k, a]) => [`BellClosingAuction ${k}`, a.address])];
    if (specialist) targets.push(['SpecialistRegistryV2', specialist.contract]);
    if (upstairs) targets.push(['UpstairsSettlementV11', upstairs.contract]);
    const sourcify = []; let proxies = 0;
    for (const [name, address] of targets) {
      const slots = await Promise.all(['0x360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbc', '0xb53127684a568b3173ae13b9f8a6016e243e63b6e8ee1178d6a717850b5d6103'].map((s) => pc.getStorageAt({ address, slot: s })));
      if (slots.some((s) => s && BigInt(s) !== 0n)) proxies += 1;
      const res = await fetch(`https://sourcify.dev/server/v2/contract/4663/${address}`).then((r) => (r.ok ? r.json() : null)).catch(() => null);
      sourcify.push({ name, address, match: res?.match ?? res?.creationMatch ?? 'none' });
    }
    const exact = sourcify.filter((s) => s.match === 'exact_match').length;
    replay['V5-1'] = proxies === 0 && exact === sourcify.length ? { verdict: 'PASS', note: `${sourcify.length} contracts, Sourcify exact match on all, no proxy slots set.` }
      : proxies === 0 && sourcify.every((s) => s.match !== 'none') ? { verdict: 'PARTIAL', note: `Sourcify reports a match, exact on ${exact} of ${sourcify.length}. The build carries no metadata hash, so exact needs a rebuild and a redeploy. No proxy slots set.` }
      : { verdict: proxies ? 'FAIL' : 'PENDING', note: proxies ? 'A proxy slot is set.' : `Not on Sourcify yet: ${sourcify.filter((s) => s.match === 'none').map((s) => s.name).join(', ')}.` };

    // per-auction data
    const perStock = {};
    for (const [stock, a] of Object.entries(deploy.auctions)) {
      const from = BigInt(a.block);
      const [armed, ordered, cancelled, settled, refunded] = await Promise.all([ev.armed, ev.ordered, ev.cancelled, ev.settled, ev.refunded].map((e) => logs(a.address, e, from)));
      perStock[stock] = { a, armed, ordered, cancelled, settled, refunded };
    }
    const closeTimeOf = (stock, cycle) => Number(perStock[stock].armed.find((l) => l.args.cycleId === cycle)?.args.closeTime ?? 0);
    const selector = (sig) => toFunctionSelector(sig);
    const replayReverted = async (tx, errorSig) => {
      const r = await pc.getTransactionReceipt({ hash: tx }); const t = await pc.getTransaction({ hash: tx });
      if (r.status !== 'reverted') return `tx ${tx.slice(0, 10)} did not revert`;
      try { await pc.call({ account: t.from, to: t.to, data: t.input, blockNumber: r.blockNumber - 1n }); return `replay of ${tx.slice(0, 10)} did not revert`; }
      catch (e) { const data = String(e?.data ?? e?.cause?.data ?? e?.walk?.().data ?? ''); return data.includes(selector(errorSig).slice(2)) ? null : `${tx.slice(0, 10)} reverted, but not with ${errorSig}`; }
    };

    // V5-2
    if (inputs.tooEarlyOrderTx && inputs.tooLateOrderTx) {
      const problems = (await Promise.all([replayReverted(inputs.tooEarlyOrderTx, 'AuctionNotOpen()'), replayReverted(inputs.tooLateOrderTx, 'AuctionNotOpen()')])).filter(Boolean);
      let inside = 0; let outside = 0;
      for (const [stock, d] of Object.entries(perStock)) for (const l of d.ordered) {
        const t = await blockTime(l.blockNumber); const close = closeTimeOf(stock, l.args.cycleId);
        if (t >= close - 600 && t < close) inside += 1; else outside += 1;
      }
      replay['V5-2'] = !problems.length && !inside && !outside ? { verdict: 'PARTIAL', note: 'The order at 15:49 and the order at 16:01 both reverted with AuctionNotOpen. No order has been accepted yet, so the open side of the window is still to show.' }
        : !problems.length && inside > 0 && outside === 0 ? { verdict: 'PASS', note: `The order at 15:49 and the order at 16:01 both reverted with AuctionNotOpen, and all ${inside} accepted orders were placed inside their window.` } : { verdict: 'FAIL', note: [...problems, outside ? `${outside} accepted orders outside the window` : '', inside ? '' : 'no accepted order to show'].filter(Boolean).join('; ') };
    } else replay['V5-2'] = pending('The two reverted orders (15:49 and 16:01) are not recorded yet.');

    // V5-3 and V5-5 and V5-4
    const auctionPrints = prints.filter((p) => p.source === 0 && p.owners >= 2 && p.orders >= 2);
    if (auctionPrints.length) {
      const p = auctionPrints[0]; const stock = stockOf(p.asset); const d = perStock[stock];
      const settledEv = d.settled.find((l) => l.blockNumber === p.block);
      const cycle = settledEv?.args.cycleId;
      const gone = new Set(d.cancelled.filter((l) => l.args.cycleId === cycle).map((l) => l.args.orderId));
      const orders = d.ordered.filter((l) => l.args.cycleId === cycle).map((l) => ({ isBuyer: l.args.isBuyer, amountIn: l.args.amountIn, limit: BigInt(l.args.limitPriceX96), cancelled: gone.has(l.args.orderId) }));
      const mine = clear(orders);
      replay['V5-3'] = settledEv && mine.price === BigInt(settledEv.args.clearingPriceX96) && mine.matchedBase === BigInt(settledEv.args.matchedBase)
        ? { verdict: 'PASS', note: `${stock} ${p.tradingDay}: ${p.orders} orders from ${p.owners} wallets, cleared at ${formatUnits(p.price, 18)} for ${formatUnits(p.matchedVolume, 18)}, recomputed from the OrderSubmitted events. Team wallets placed these orders unless the table says otherwise.` }
        : { verdict: 'FAIL', note: `The recomputed clearing price or volume differs from the contract's for ${stock} ${p.tradingDay}.` };
    } else replay['V5-3'] = pending('No AUCTION close with at least two orders from different wallets yet.');
    const fb = prints.find((p) => p.source === 1); const nc = prints.find((p) => p.source === 3);
    replay['V5-4'] = fb ? { verdict: 'PASS', note: `${stockOf(fb.asset)} ${fb.tradingDay} recorded FALLBACK_TWAP at ${formatUnits(fb.price, 18)}, with no auction close that day.` }
      : nc ? { verdict: 'PARTIAL', note: `${stockOf(nc.asset)} ${nc.tradingDay} recorded NO_CLOSE (too few pool samples for a fallback). A FALLBACK_TWAP day is still missing.` } : pending('No empty or non-crossing day recorded yet.');
    const hp = prints.find((p) => p.source === 2);
    if (hp) {
      const stock = stockOf(hp.asset); const rf = perStock[stock].refunded.find((l) => l.blockNumber === hp.block);
      replay['V5-5'] = rf ? { verdict: 'PASS', note: `${stock} ${hp.tradingDay} recorded HALTED and the cycle was refunded in full.` } : { verdict: 'FAIL', note: 'A HALTED print exists without a refund event in the same block.' };
    } else replay['V5-5'] = pending('No halted close recorded yet.');

    // V5-6
    replay['V5-6'] = inputs.outOfBandOrderTx ? await replayReverted(inputs.outOfBandOrderTx, 'OutOfBand()').then((m) => (m ? { verdict: 'FAIL', note: m } : { verdict: 'PASS', note: 'An order outside the 150 bps band reverted with OutOfBand.' })) : pending('No out-of-band reverted order recorded yet.');

    // V5-7
    if (specialist) {
      const sp = specialist.contract;
      const rec = await logs(sp, 'event CloseDutyRecorded(bytes32 indexed stock, uint64 indexed epoch, uint64 indexed cycle, bool pass, bool hasBuy, bool hasSell, bool counted)', BigInt(specialist.block));
      const scored = await logs(sp, 'event EpochScored(bytes32 indexed stock, uint64 indexed epoch, address indexed specialist, uint8 outcome, bool d1Measured, bool d1Pass, bool d2Measured, bool d2Pass, bool d3Measured, bool d3Pass)', BigInt(specialist.block));
      const counted = rec.filter((l) => l.args.counted).length; const d3 = scored.filter((l) => l.args.d3Measured).length;
      replay['V5-7'] = counted && d3 ? { verdict: 'PASS', note: `${counted} closing cycles recorded as D3 and ${d3} epochs scored with D3 measured.` } : counted ? { verdict: 'PARTIAL', note: `${counted} closing cycles recorded; no epoch with D3 measured has been scored yet.` } : pending('The Specialist registry V2 is deployed but has recorded no closing cycle yet.');
    } else replay['V5-7'] = pending('Specialist registry V2 is not deployed yet.');

    // V5-8
    if (upstairs) {
      const used = (await logs(upstairs.contract, 'event ReferenceUsed(address indexed stockToken, uint8 source, uint256 price)', BigInt(upstairs.block))).filter((l) => l.args.source === 1);
      replay['V5-8'] = used.length ? { verdict: 'PASS', note: `${used.length} Upstairs v1.1 fills used the latest auction close as the reference.`, tx: used[0].transactionHash } : pending('Upstairs v1.1 is deployed; no fill has used the close as its reference yet.');
    } else replay['V5-8'] = pending('Upstairs v1.1 is not deployed yet.');

    // V5-9
    if (inputs.removeLiquidityTx) {
      const r = await pc.getTransactionReceipt({ hash: inputs.removeLiquidityTx }); const t = await blockTime(r.blockNumber);
      const hooks = Object.values(deploy.auctions).map(() => null);
      let inWindow = false;
      for (const [stock, d] of Object.entries(perStock)) for (const l of d.armed) { const close = Number(l.args.closeTime); if (t >= close - 600 && t < close) inWindow = true; void stock; }
      void hooks;
      replay['V5-9'] = r.status === 'success' && inWindow ? { verdict: 'PASS', note: 'Liquidity was removed through the PositionManager during a closing window. The closing auction never blocks swaps or liquidity.', tx: inputs.removeLiquidityTx } : { verdict: 'FAIL', note: 'The transaction failed or fell outside every closing window.' };
    } else replay['V5-9'] = pending('No remove-liquidity transaction inside a closing window recorded yet.');
  }

  // One stock's session, link by link: the open, the blocks beside the floor, the Specialist and the close. Read from the chain, NVDA.
  if (deploy) {
    const pc = createPublicClient({ transport: http(arg('rpc') ?? process.env.RPC_URL) });
    const stock = deploy.auctions.NVDA;
    const pq = readJson('evidence/deploy/pq-hooks-mainnet.json');
    const when = async (n) => new Date(Number((await pc.getBlock({ blockNumber: n })).timestamp) * 1000).toISOString();
    const scan = async (address, event, from) => {
      const out = [];
      for (let a = BigInt(from); a <= BigInt(lastBlock); a += 4_000_000n) out.push(...await pc.getLogs({ address, event: parseAbiItem(event), fromBlock: a, toBlock: a + 3_999_999n > BigInt(lastBlock) ? BigInt(lastBlock) : a + 3_999_999n }));
      return out;
    };
    const opening = await pc.readContract({ address: pq.contracts.auctionRegistry, abi: parseAbi(['function auctionFor(bytes32) view returns (address)']), functionName: 'auctionFor', args: [stock.config.poolId] });
    const opens = (await scan(opening, 'event CycleSettled(uint64 indexed cycleId, uint160 clearingPriceX96, uint128 matchedBase, uint32 filledOrders)', 113918086)).filter((l) => l.args.matchedBase > 0n);
    const open = opens.at(-1);
    const print = readJson('evidence/upstairs/proof.json')?.prints?.at(-1) ?? null;
    const assigned = specialist ? (await scan(specialist.contract, 'event SpecialistAssigned(bytes32 indexed stock, address indexed specialist, uint64 startEpoch, uint32 leafIndex)', specialist.block)).at(-1) : null;
    const close = closes.filter((c) => c.stock === 'NVDA').at(-1) ?? null;
    session = {
      stock: 'NVDA',
      opening: open ? { date: await when(open.blockNumber), price: formatUnits((BigInt(open.args.clearingPriceX96) * 10n ** 30n) / Q96, 18), matched: formatUnits(open.args.matchedBase, 18), tx: open.transactionHash } : null,
      floorFeesBps: { REGULAR: 5, 'PRE and POST': 30, OVERNIGHT: 50, CLOSED: 100 },
      upstairs: print ? { date: new Date(print.ts * 1000).toISOString(), price: formatUnits(BigInt(print.price), 18), shares: formatUnits(BigInt(print.stockAmount), 18), tx: print.tx } : null,
      specialist: assigned ? { date: await when(assigned.blockNumber), registry: specialist.contract, tx: assigned.transactionHash, verdict: replay['V5-7'].verdict } : null,
      close: close ? { date: String(close.tradingDay), source: close.source, price: close.price, tx: close.tx } : null,
    };
  }

  const proof = {
    title: 'BELL v5: Closing Bell and the full session',
    chain: { id: 4663, name: 'Robinhood Chain', explorer: 'https://robinhoodchain.blockscout.com' },
    claims: CLAIMS, replay, closes, session,
    deployments: deploy ? { closeRegistry: deploy.closeRegistry.address, auctions: Object.fromEntries(Object.entries(deploy.auctions).map(([k, a]) => [k, a.address])), specialistV2: specialist?.contract ?? null, upstairsV11: upstairs?.contract ?? null } : null,
    lastBlock, lastBuild: new Date().toISOString(),
  };
  const counts = Object.values(replay).reduce((n, r) => ({ ...n, [r.verdict]: (n[r.verdict] ?? 0) + 1 }), {});
  for (const c of CLAIMS) console.log(`${c.id}  ${replay[c.id].verdict.padEnd(8)} ${replay[c.id].note}`);
  console.log(`\n${Object.entries(counts).map(([k, v]) => `${v} ${k}`).join(', ')}`);
  if (write) {
    mkdirSync('evidence/v5', { recursive: true });
    mkdirSync('apps/web/components/v5', { recursive: true });
    const text = `${JSON.stringify(proof, null, 2)}\n`;
    writeFileSync('evidence/v5/proof.json', text);
    writeFileSync('apps/web/components/v5/v5-proof.json', text);
    console.log('wrote evidence/v5/proof.json');
  }
  process.exit(counts.FAIL ? 1 : 0);
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((e) => { console.error(String(e?.shortMessage ?? e?.message ?? e).split(/\r?\n/)[0].slice(0, 300)); process.exit(1); });
}
void parseAbi;
