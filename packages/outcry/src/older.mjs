// The pools that came before v7.1. Their state is reported as it is; Outcry builds no tickets for them.
import { encodeAbiParameters, erc20Abi, keccak256, parseAbi, toHex } from 'viem';
import { LENS_ABI } from './abi.mjs';
import { OLDER_LENS, OLDER_POOL_MANAGER, USDG } from './addresses.mjs';
import OLDER from './older-pools.json' with { type: 'json' };
import { refusal } from './quote.mjs';

const EXTSLOAD = parseAbi(['function extsload(bytes32) view returns (bytes32)']);
const POOLS_SLOT = 6n;
const LIQUIDITY_OFFSET = 3n;

export async function olderPools(client, blockNumber) {
  return Promise.all(OLDER.map(async (pool) => {
    const base = BigInt(keccak256(encodeAbiParameters([{ type: 'bytes32' }, { type: 'uint256' }], [pool.poolId, POOLS_SLOT])));
    const stockToken = pool.token0.toLowerCase() === USDG.toLowerCase() ? pool.token1 : pool.token0;
    const [word, symbol, status] = await Promise.all([
      client.readContract({ address: OLDER_POOL_MANAGER, abi: EXTSLOAD, functionName: 'extsload', args: [toHex(base + LIQUIDITY_OFFSET, { size: 32 })], blockNumber }),
      client.readContract({ address: stockToken, abi: erc20Abi, functionName: 'symbol', blockNumber }),
      client.readContract({ address: OLDER_LENS, abi: LENS_ABI, functionName: 'getSwapStatus', args: [pool.poolId, true, 1000n], blockNumber }).catch(() => null),
    ]);
    const liquidity = BigInt(word);
    return {
      pair: `${symbol}/USDG`,
      pool_id: pool.poolId,
      hook: pool.hook,
      pool_manager: OLDER_POOL_MANAGER,
      active_liquidity: String(liquidity),
      has_liquidity: liquidity > 0n,
      swaps_accepted: Boolean(status?.allowed) && liquidity > 0n,
      refused: status && !status.allowed ? refusal(status.reason) : null,
    };
  }));
}
