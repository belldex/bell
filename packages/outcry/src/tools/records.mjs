// Auctions, Nests and proofs: things BELL has recorded, rather than what a pool would do.
import { readFileSync } from 'node:fs';
import { erc20Abi, zeroAddress } from 'viem';
import * as z from 'zod/v4';
import { CLOSING_AUCTION_ABI, NEST_ACCOUNT_ABI, NEST_FACTORY_ABI, OPENING_AUCTION_ABI } from '../abi.mjs';
import { CLOSING_AUCTIONS, NEST_ASSETS, NEST_FACTORIES, USDG } from '../addresses.mjs';
import { snapshot } from '../client.mjs';
import { cleanMessage, OutcryError } from '../errors.mjs';
import { amount, easternTime, parseAddress } from '../format.mjs';
import { listMarkets } from '../market.mjs';

const PROOFS = JSON.parse(readFileSync(new URL('../proofs.json', import.meta.url), 'utf8'));
const STAGES = ['IDLE', 'ARMED', 'OPEN', 'LOCKED', 'SETTLED', 'REFUNDED'];
const Q96 = 1n << 96n;
const LOOK_BACK = 10n;

async function auctionState(client, { address, abi, leadFunction, timeFunction, base, usdgDecimals, blockNumber }) {
  const read = (functionName, args = []) => client.readContract({ address, abi, functionName, args, blockNumber });
  const [cycleId, stage, lead] = await Promise.all([read('cycleId'), read('currentStage'), read(leadFunction)]);
  if (cycleId === 0n) return { contract: address, stage: 'never run', cycles: 0, last_clearing: null };
  const [orders, current, closeTime] = await Promise.all([
    read('orderCount'), read('cycleSummary', [cycleId]), timeFunction ? read(timeFunction) : null,
  ]);
  const at = Number(closeTime ?? current[0]);
  let last = null;
  for (let cycle = cycleId; cycle > 0n && cycle > cycleId - LOOK_BACK; cycle -= 1n) {
    const [time, , cycleStage, priceX96, matchedBase] = cycle === cycleId ? current : await read('cycleSummary', [cycle]);
    if (STAGES[cycleStage] !== 'SETTLED' || priceX96 === 0n) continue;
    last = {
      cycle: Number(cycle),
      time_eastern: easternTime(Number(time)),
      price_usdg_per_share: amount((priceX96 * 10n ** BigInt(base.decimals)) / Q96, usdgDecimals).value,
      matched_shares: amount(matchedBase, base.decimals),
    };
    break;
  }
  return {
    contract: address,
    stage: STAGES[stage] ?? 'UNKNOWN',
    cycles: Number(cycleId),
    orders_in_current_cycle: Number(orders),
    orders_open_unix: at - Number(lead),
    auction_time_unix: at,
    auction_time_eastern: easternTime(at),
    last_clearing: last,
  };
}

async function nestAt(client, factory, legacy, owner, blockNumber) {
  if (!(await client.getCode({ address: factory, blockNumber }))) return null; // not deployed yet at this block
  const account = await client.readContract({ address: factory, abi: NEST_FACTORY_ABI, functionName: 'nestOf', args: [owner], blockNumber });
  if (account === zeroAddress) return null;
  const read = (functionName) => client.readContract({ address: account, abi: NEST_ACCOUNT_ABI, functionName, blockNumber });
  const [hasPlan, plan] = await Promise.all([read('hasActivePlan'), read('activePlan')]);
  const planned = plan.assets.map((address) => address.toLowerCase());
  const tokens = [USDG, ...plan.assets, ...NEST_ASSETS.filter((address) => !planned.includes(address.toLowerCase()))];
  const holdings = await Promise.all(tokens.map(async (address) => {
    const token = { address, abi: erc20Abi, blockNumber };
    const [symbol, decimals, balance] = await Promise.all([
      client.readContract({ ...token, functionName: 'symbol' }),
      client.readContract({ ...token, functionName: 'decimals' }),
      client.readContract({ ...token, functionName: 'balanceOf', args: [account] }),
    ]);
    return { symbol, address, balance: amount(balance, Number(decimals)) };
  }));
  return {
    account,
    factory,
    legacy,
    plan: hasPlan
      ? {
        contribution_usdg: amount(plan.contributionUsdg, holdings[0].balance.decimals),
        cadence: Number(plan.cadence) === 1 ? 'WEEKLY' : 'DAILY',
        drift_bps: Number(plan.driftBps),
        assets: plan.assets.map((address, i) => ({ symbol: holdings[i + 1].symbol, address, weight_bps: Number(plan.weightsBps[i]) })),
      }
      : null,
    holdings,
  };
}

/** The proof files come in two shapes: verdicts under `replay`, or on each entry of the `claims` list. */
export function readClaims(proof) {
  const listed = Array.isArray(proof?.claims) ? proof.claims : [];
  const titles = new Map(listed.map((claim) => [claim.id, claim.title]));
  const entries = proof?.replay
    ? Object.entries(proof.replay).map(([id, result]) => ({ id, ...result }))
    : listed.map((claim) => ({ id: claim.id, ...claim.result, status: claim.status }));
  return entries.map((claim) => ({
    id: claim.id,
    title: titles.get(claim.id) ?? null,
    verdict: claim.verdict ?? claim.status ?? null,
    tx: typeof claim.tx === 'string' && /^0x[0-9a-fA-F]{64}$/.test(claim.tx) ? claim.tx : null,
  })).filter((claim) => typeof claim.verdict === 'string');
}

export function recordTools({ client, fetchImpl = fetch }) {
  return [
    {
      name: 'outcry_auction',
      title: 'Opening and Closing Bell',
      description: 'The state of BELL\'s opening (v7.1) and closing (v5) auctions for a stock: stage, orders in, timing and the last clearing price.',
      input: { ticker: z.string().max(12).describe('Stock symbol, e.g. NVDA') },
      output: { block: z.number(), block_time: z.string(), ticker: z.string() },
      async run({ ticker }) {
        const symbol = String(ticker).trim().toUpperCase();
        const block = await snapshot(client);
        const markets = await listMarkets(client, block.number);
        const market = markets.find((m) => m.stock.symbol.toUpperCase() === symbol);
        const closing = CLOSING_AUCTIONS[symbol];
        if (!market?.auction && !closing) {
          throw new OutcryError('UNKNOWN_TOKEN', `No BELL auction for ${symbol}. Closing Bell: ${Object.keys(CLOSING_AUCTIONS).join(', ')}.`);
        }
        const usdgDecimals = Number(await client.readContract({ address: USDG, abi: erc20Abi, functionName: 'decimals', blockNumber: block.number }));
        const base = market ? market.stock : { decimals: 18 }; // Robinhood stock tokens use 18
        return {
          ...block.stamp,
          ticker: symbol,
          opening_bell: market?.auction
            ? await auctionState(client, { address: market.auction, abi: OPENING_AUCTION_ABI, leadFunction: 'auctionLead', base, usdgDecimals, blockNumber: block.number })
            : null,
          closing_bell: closing
            ? await auctionState(client, { address: closing, abi: CLOSING_AUCTION_ABI, leadFunction: 'AUCTION_LEAD', timeFunction: 'closeTime', base, usdgDecimals, blockNumber: block.number })
            : null,
        };
      },
    },
    {
      name: 'outcry_nest',
      title: 'Nest plan and holdings',
      description: 'The public plan and balances of the Nest an address owns. A Nest from the older factory is marked legacy.',
      input: { owner: z.string().max(42).describe('Address that owns the Nest') },
      output: { block: z.number(), block_time: z.string(), owner: z.string(), nests: z.array(z.looseObject({ account: z.string(), legacy: z.boolean() })) },
      async run(args) {
        const owner = parseAddress(args.owner, 'owner');
        const block = await snapshot(client);
        const nests = await Promise.all(NEST_FACTORIES.map(({ address, legacy }) => nestAt(client, address, legacy, owner, block.number)));
        return { ...block.stamp, owner, nests: nests.filter(Boolean) };
      },
    },
    {
      name: 'outcry_proofs',
      title: 'Verified contracts and proofs',
      description: 'BELL\'s contracts with their source links, and the claim results and transactions recorded for a module.',
      input: { module: z.string().max(20).optional().describe(`One of: ${PROOFS.modules.map((m) => m.module).join(', ')}`) },
      output: { block: z.number(), block_time: z.string(), page: z.string() },
      async run({ module }) {
        const block = await snapshot(client);
        if (!module) return { ...block.stamp, page: PROOFS.page, contracts: PROOFS.contracts, modules: PROOFS.modules };
        const entry = PROOFS.modules.find((m) => m.module === module);
        if (!entry) throw new OutcryError('INVALID_INPUT', `module must be one of: ${PROOFS.modules.map((m) => m.module).join(', ')}.`);
        let proof;
        try {
          const response = await fetchImpl(entry.url, { signal: AbortSignal.timeout(15_000) });
          if (!response.ok) throw new Error(`HTTP ${response.status}`);
          proof = await response.json();
        } catch (error) {
          throw new OutcryError('RPC_UNAVAILABLE', `The proof file could not be fetched: ${cleanMessage(error)}`);
        }
        const claims = readClaims(proof).map((claim) => ({ ...claim, explorer: claim.tx ? `${PROOFS.explorer}/tx/${claim.tx}` : null }));
        return {
          ...block.stamp,
          page: PROOFS.page,
          module,
          proof_file: entry.url,
          contracts: PROOFS.contracts.filter((c) => c.module === module),
          claims,
        };
      },
    },
  ];
}
