// Auctions, Nests and proofs: things BELL has recorded, rather than what a pool would do.
import * as z from 'zod/v4';
import { auctionState, findAuction, ownerOrders } from '../auctions.mjs';
import { CLOSING_AUCTIONS } from '../addresses.mjs';
import { snapshot } from '../client.mjs';
import { cleanMessage, OutcryError } from '../errors.mjs';
import { parseAddress } from '../format.mjs';
import { listMarkets } from '../market.mjs';
import { nestsOf } from '../nest.mjs';
import PROOFS from '../proofs.json' with { type: 'json' };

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
      description: 'The state of BELL\'s opening (v7.1) and closing (v5) auctions for a stock: stage, timing, minimum order, limit band and the last clearing price. With owner, also that address\'s orders.',
      input: {
        ticker: z.string().max(12).describe('Stock symbol, e.g. NVDA'),
        owner: z.string().max(42).optional().describe('Address whose orders to list, to cancel or claim them'),
      },
      output: { block: z.number(), block_time: z.string(), ticker: z.string() },
      async run(args) {
        const symbol = String(args.ticker).trim().toUpperCase();
        const owner = args.owner === undefined ? null : parseAddress(args.owner, 'owner');
        const block = await snapshot(client);
        const markets = await listMarkets(client, block.number);
        const found = await Promise.all(['opening', 'closing'].map((kind) => findAuction(client, kind, symbol, markets, block.number)));
        if (!found.some(Boolean)) throw new OutcryError('UNKNOWN_TOKEN', `No BELL auction for ${symbol.slice(0, 12)}. Closing Bell: ${Object.keys(CLOSING_AUCTIONS).join(', ')}.`);
        const [opening, closing] = await Promise.all(found.map(async (auction) => {
          if (!auction) return null;
          const state = await auctionState(client, auction, block.number);
          return owner ? { ...state, your_orders: await ownerOrders(client, auction, owner, block.number) } : state;
        }));
        return { ...block.stamp, ticker: symbol, opening_bell: opening, closing_bell: closing };
      },
    },
    {
      name: 'outcry_nest',
      title: 'Nest plan and holdings',
      description: 'The public plan and balances of the Nest an address owns. A Nest from an older factory is marked legacy.',
      input: { owner: z.string().max(42).describe('Address that owns the Nest') },
      output: { block: z.number(), block_time: z.string(), owner: z.string(), nests: z.array(z.looseObject({ account: z.string(), legacy: z.boolean() })) },
      async run(args) {
        const owner = parseAddress(args.owner, 'owner');
        const block = await snapshot(client);
        return { ...block.stamp, owner, nests: await nestsOf(client, owner, block.number) };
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
