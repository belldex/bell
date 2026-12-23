// The v7.1 pools, as the Lens lists them. Each pool pairs USDG with a stock token the asset registry has verified.
import { erc20Abi } from 'viem';
import { HOOK_ABI, LENS_ABI } from './abi.mjs';
import { HOOK, LENS, USDG } from './addresses.mjs';
import { OutcryError } from './errors.mjs';
import { parseAddress } from './format.mjs';

// A token's name and decimals never change, and neither does a pool's key, so each is read once.
const tokenCache = new Map();
const keyCache = new Map();

export async function token(client, address, blockNumber) {
  const cache = tokenCache;
  if (!cache.has(address)) {
    const [symbol, decimals] = await Promise.all([
      client.readContract({ address, abi: erc20Abi, functionName: 'symbol', blockNumber }),
      client.readContract({ address, abi: erc20Abi, functionName: 'decimals', blockNumber }),
    ]);
    cache.set(address, { address, symbol, decimals: Number(decimals) });
  }
  return cache.get(address);
}

export async function listMarkets(client, blockNumber) {
  const lens = { address: LENS, abi: LENS_ABI, blockNumber };
  const ids = await client.readContract({ ...lens, functionName: 'listPools' });
  return Promise.all(ids.map(async (poolId) => {
    const [key, config, info] = await Promise.all([
      keyCache.get(poolId) ?? client.readContract({ address: HOOK, abi: HOOK_ABI, functionName: 'poolKey', args: [poolId], blockNumber }),
      client.readContract({ ...lens, functionName: 'config', args: [poolId] }),
      client.readContract({ ...lens, functionName: 'getPoolInfo', args: [poolId] }),
    ]);
    keyCache.set(poolId, key);
    const tokens = await Promise.all([token(client, key.currency0, blockNumber), token(client, key.currency1, blockNumber)]);
    const usdgIndex = tokens[0].address.toLowerCase() === USDG.toLowerCase() ? 0 : 1;
    return {
      poolId,
      key,
      tokens,
      usdg: tokens[usdgIndex],
      stock: tokens[1 - usdgIndex],
      usdgIndex,
      tradeCap: config.tradeCap,
      tickSpacing: Number(config.tickSpacing),
      poolManager: config.poolManager,
      auction: info[2] ? info[3] : null,
      stockAssetId: usdgIndex === 0 ? config.asset1 : config.asset0,
    };
  }));
}

const matches = (tokenInfo, input) => {
  const text = String(input).trim();
  return text.startsWith('0x') ? tokenInfo.address.toLowerCase() === text.toLowerCase() : tokenInfo.symbol.toUpperCase() === text.toUpperCase();
};

export function findSwap(markets, tokenIn, tokenOut) {
  if (String(tokenIn).startsWith('0x')) parseAddress(tokenIn, 'token_in');
  if (String(tokenOut).startsWith('0x')) parseAddress(tokenOut, 'token_out');
  for (const market of markets) {
    const [a, b] = market.tokens;
    if (matches(a, tokenIn) && matches(b, tokenOut)) return { market, zeroForOne: true, tokenIn: a, tokenOut: b };
    if (matches(b, tokenIn) && matches(a, tokenOut)) return { market, zeroForOne: false, tokenIn: b, tokenOut: a };
  }
  const listed = markets.map((m) => `${m.stock.symbol}/USDG`).join(', ') || 'none';
  throw new OutcryError('UNKNOWN_TOKEN', `No BELL v7.1 pool trades that pair. Listed pools: ${listed}.`);
}

export function findByTicker(markets, ticker) {
  const found = markets.filter((m) => m.stock.symbol.toUpperCase() === String(ticker).trim().toUpperCase());
  if (!found.length) throw new OutcryError('UNKNOWN_TOKEN', `No BELL v7.1 pool for ${String(ticker).slice(0, 12)}.`);
  return found;
}

export function findByPool(markets, pool) {
  const market = markets.find((m) => m.poolId.toLowerCase() === String(pool).trim().toLowerCase())
    ?? markets.find((m) => m.stock.symbol.toUpperCase() === String(pool).trim().toUpperCase());
  if (!market) throw new OutcryError('UNKNOWN_TOKEN', 'pool must be a listed poolId or stock symbol; outcry_pools lists them.');
  return market;
}
