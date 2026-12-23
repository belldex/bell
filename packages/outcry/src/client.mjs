// The only place Outcry reaches the chain, and it can only read: no account, no wallet, no key.
import { createPublicClient, fallback, http } from 'viem';
import { CHAIN_ID, MULTICALL3, PUBLIC_RPC, SITE_RPC } from './addresses.mjs';
import { OutcryError, cleanMessage } from './errors.mjs';

export { PUBLIC_RPC, SITE_RPC };

let clients = 0;
const checked = new Set();

/**
 * A read client over one or more RPC addresses, tried in order. Contract reads made together go out as one Multicall3 call,
 * because free RPCs allow only a few requests a second.
 */
export function createReadClient(urls = [PUBLIC_RPC, SITE_RPC]) {
  const list = [urls].flat();
  clients += 1;
  // viem shares a queue per URL. The fragment is never sent; it keeps each client's requests to itself, which a Worker needs.
  const transports = list.map((url) => http(`${url}#${clients}`, { timeout: 15_000, retryCount: list.length > 1 ? 1 : 5, retryDelay: 300 }));
  const client = createPublicClient({
    chain: {
      id: CHAIN_ID,
      name: 'Robinhood Chain',
      nativeCurrency: { name: 'Ether', symbol: 'ETH', decimals: 18 },
      rpcUrls: { default: { http: list } },
      contracts: { multicall3: { address: MULTICALL3 } },
    },
    batch: { multicall: { wait: 8, batchSize: 4096 } },
    transport: transports.length > 1 ? fallback(transports, { retryCount: 3, retryDelay: 600 }) : transports[0],
  });
  return Object.assign(client, { rpcKey: list.join(' ') });
}

/** One block for one answer, so every value in it was true at the same moment. */
export async function snapshot(client) {
  try {
    const key = client.rpcKey ?? client;
    if (!checked.has(key)) {
      const chainId = await client.getChainId();
      if (chainId !== CHAIN_ID) throw new OutcryError('RPC_UNAVAILABLE', `The RPC serves chain ${chainId}, not ${CHAIN_ID}.`);
      checked.add(key);
    }
    const block = await client.getBlock();
    return {
      number: block.number,
      timestamp: block.timestamp,
      stamp: { block: Number(block.number), block_time: new Date(Number(block.timestamp) * 1000).toISOString() },
    };
  } catch (error) {
    if (error instanceof OutcryError) throw error;
    throw new OutcryError('RPC_UNAVAILABLE', `The chain could not be read: ${cleanMessage(error)}`);
  }
}
