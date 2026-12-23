// The only place Outcry reaches the chain, and it can only read: no account, no wallet, no key.
import { createPublicClient, http } from 'viem';
import { CHAIN_ID, PUBLIC_RPC } from './addresses.mjs';
import { OutcryError, cleanMessage } from './errors.mjs';

export function createReadClient(url = PUBLIC_RPC) {
  return createPublicClient({ transport: http(url, { batch: { wait: 8 }, timeout: 20_000, retryCount: 2 }) });
}

const checked = new WeakSet();

/** One block for one answer, so every value in it was true at the same moment. */
export async function snapshot(client) {
  try {
    if (!checked.has(client)) {
      const chainId = await client.getChainId();
      if (chainId !== CHAIN_ID) throw new OutcryError('RPC_UNAVAILABLE', `The RPC serves chain ${chainId}, not ${CHAIN_ID}.`);
      checked.add(client);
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
