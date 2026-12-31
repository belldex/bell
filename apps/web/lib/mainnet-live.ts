import {
  createPublicClient, custom, fallback, formatUnits, http, parseAbi, parseAbiItem,
  type Abi, type Address,
} from 'viem';
import { makeClients } from './wallet';
import { getActiveWalletProvider, getInjectedWalletProvider } from './wallet-options';
import manifest from '../../../packages/protocol/generated/abi-manifest.json';
import deployment from '../../../evidence/deploy/mainnet-4663.json';
import verification from '../../../evidence/deploy/mainnet-4663-verification.json';
import einsteinPool from '../../../evidence/einstein/first-pool-1794682147060.json';
import v7Deployment from '../../../deployments/v7/mainnet-4663.json';

export const MAINNET = {
  chainId: deployment.chainId,
  usdg: deployment.feeToken.toLowerCase() as Address,
  factory: deployment.poolFactory as Address,
  router: deployment.router as Address,
  weth: deployment.weth as Address,
  assetRegistry: deployment.assetRegistry as Address,
  calendarRegistry: deployment.calendarRegistry as Address,
  sessionRegistry: deployment.sessionRegistry as Address,
  positionManager: deployment.positionManager as Address,
  permit2: deployment.permit2 as Address,
  quoteUrl: 'https://bell-keeper-b.asysyifaq25.workers.dev/quote',
  auctionRegistry: typeof (deployment as typeof deployment & { auctionRegistry?: string }).auctionRegistry === 'string'
    ? (deployment as typeof deployment & { auctionRegistry?: string }).auctionRegistry as Address
    : null,
  swapLensRegistry: typeof (deployment as unknown as { swapLensRegistry?: string }).swapLensRegistry === 'string'
    ? (deployment as unknown as { swapLensRegistry: string }).swapLensRegistry as Address
    : null,
  publicRpc: 'https://rpc.mainnet.chain.robinhood.com',
  deploymentBlock: BigInt(verification.blocks.verifiedAtBlock),
} as const;

const v7Entry = (name: string) =>
  v7Deployment.entries.find((entry) => entry.name === name)!.address as Address;

export const V7_MAINNET = {
  chainId: v7Deployment.chainId,
  poolManager: '0x8366a39CC670B4001A1121B8F6A443A643e40951' as Address,
  positionManager: '0x58daec3116aae6D93017bAAea7749052E8a04fA7' as Address,
  stateView: '0xf3334192d15450cdd385c8b70e03f9a6bd9e673b' as Address,
  hook: v7Entry('BellSharedHook'),
  factory: v7Entry('BellSharedFactory'),
  router: v7Entry('BellSharedRouter'),
  lens: v7Entry('BellSharedLens'),
} as const;

export const routerAbi = manifest.interfaces.IBellRouter as Abi;
export const hookAbi = manifest.interfaces.IBellHook as Abi;
export const v7HookAbi = parseAbi(['function refreshState(bytes32 poolId)']);
export const v7RouterAbi = [
  {
    type: 'function',
    name: 'nonces',
    inputs: [{ name: '', type: 'address' }],
    outputs: [{ name: '', type: 'uint64' }],
    stateMutability: 'view',
  },
  {
    type: 'function',
    name: 'swap',
    inputs: [{
      name: 'request',
      type: 'tuple',
      components: [
        { name: 'hook', type: 'address' },
        { name: 'poolId', type: 'bytes32' },
        { name: 'zeroForOne', type: 'bool' },
        { name: 'exactInput', type: 'bool' },
        { name: 'amountSpecified', type: 'uint128' },
        { name: 'limitAmount', type: 'uint128' },
        { name: 'sqrtPriceLimitX96', type: 'uint160' },
        { name: 'recipient', type: 'address' },
        { name: 'nonce', type: 'uint64' },
        { name: 'deadline', type: 'uint64' },
        { name: 'expectedConfigHash', type: 'bytes32' },
        { name: 'wrapInput', type: 'bool' },
        { name: 'unwrapOutput', type: 'bool' },
        { name: 'unwrapRefund', type: 'bool' },
      ],
    }],
    outputs: [
      { name: 'amountIn', type: 'uint128' },
      { name: 'amountOut', type: 'uint128' },
    ],
    stateMutability: 'payable',
  },
] as const satisfies Abi;

const hookReadItem = (name: string) => {
  const found = (hookAbi as readonly any[]).find((item) => item.type === 'function' && item.name === name);
  return { ...found, inputs: [{ name: 'poolId', type: 'bytes32', internalType: 'bytes32' }] };
};

export const v7LensAbi = [
  ...parseAbi([
    'function listPools() view returns (bytes32[])',
    'function liquidity(bytes32 poolId) view returns (uint128)',
    'function slot0(bytes32 poolId) view returns (uint160 sqrtPriceX96, int24 tick, uint24 protocolFee, uint24 lpFee)',
  ]),
  hookReadItem('config'),
  hookReadItem('getPolicy'),
  hookReadItem('state'),
] as Abi;

export const tokenAbi = parseAbi([
  'function symbol() view returns (string)',
  'function decimals() view returns (uint8)',
  'function balanceOf(address) view returns (uint256)',
  'function allowance(address,address) view returns (uint256)',
  'function approve(address,uint256) returns (bool)',
]);

const erc20 = tokenAbi;
const poolCreated = parseAbiItem('event PoolCreated(address indexed hook, bytes32 indexed poolId, bytes32 configHash, address indexed creator, address recipient)');

export type LivePool = {
  hook: Address;
  poolId: `0x${string}`;
  lifecycle: number;
  token0: Address;
  token1: Address;
  asset0: `0x${string}`;
  asset1: `0x${string}`;
  configHash: `0x${string}`;
  poolClass: number;
  liquidityMode: number;
  tickSpacing: number;
  tradeCap: readonly [bigint, bigint];
  windowCap: readonly [bigint, bigint];
  policy: Record<string, unknown> & { canSwap: boolean; mode: number; phase: number; flags: number; lpFeeUnits: number; reasonBits: bigint; effectiveTradeCap: readonly [bigint, bigint]; effectiveWindowCap: readonly [bigint, bigint]; rollingRemaining: readonly [bigint, bigint]; closureRemaining: readonly [bigint, bigint]; validUntil: bigint };
  /** Real pool depth from PoolManager storage. null means the directory could not read it. */
  poolLiquidity?: bigint | null;
  poolSqrtPriceX96?: bigint | null;
  poolTick?: number | null;
  /** True when the pool holds liquidity. A PoolCreated event outlives the liquidity it announced. */
  funded?: boolean | null;
  directoryBlockNumber?: bigint;
  createdAtBlock?: bigint;
  /** 'v7.1' for pools behind BellSharedHook on the canonical Uniswap v4 PoolManager; omitted/'legacy' otherwise. */
  stack?: 'legacy' | 'v7.1';
  poolManager?: Address;
  routerAddress?: Address;
  lensAddress?: Address;
  legs: readonly [{ address: Address; symbol: string; decimals: number }, { address: Address; symbol: string; decimals: number }];
};

/**
 * Funded markets first, deepest first.
 *
 * A `PoolCreated` event is permanent, so a factory that has been used for a few attempts lists
 * every pool ever made — including ones later drained or never funded. The first entry used to be
 * whichever pool was created first, which meant the swap page opened on a market with nothing to
 * trade against. Ordering by depth puts a usable market at the top and keeps every page consistent.
 */
function orderPools(pools: LivePool[]): LivePool[] {
  const fundedRank = (pool: LivePool) => (pool.funded === true ? 1 : 0);
  return [...pools].sort((a, b) => {
    if (fundedRank(a) !== fundedRank(b)) return fundedRank(b) - fundedRank(a);
    const left = a.poolLiquidity ?? 0n;
    const right = b.poolLiquidity ?? 0n;
    if (left === right) return 0;
    return left > right ? -1 : 1;
  });
}

function dedupePools(pools: LivePool[]): LivePool[] {
  const byId = new Map<string, LivePool>();
  for (const pool of pools) {
    const key = `${pool.stack ?? 'legacy'}:${pool.poolId.toLowerCase()}`;
    if (!byId.has(key)) byId.set(key, pool);
  }
  return orderPools([...byId.values()]);
}

export function makeReadClient() {
  const wallet = getActiveWalletProvider() ?? getInjectedWalletProvider();
  const transports = [http('/rpc', { retryCount: 1 }), http(MAINNET.publicRpc), ...(wallet ? [custom(wallet)] : [])];
  return createPublicClient({ transport: fallback(transports) });
}

async function readHookPool(client: any, hook: Address, poolId: `0x${string}`): Promise<LivePool> {
  const [config, policy, state] = await Promise.all([
    client.readContract({ address: hook, abi: hookAbi, functionName: 'config' }) as Promise<any>,
    client.readContract({ address: hook, abi: hookAbi, functionName: 'getPolicy' }) as Promise<any>,
    client.readContract({ address: hook, abi: hookAbi, functionName: 'state' }) as Promise<any>,
  ]);
  const [symbol0, symbol1, decimals0, decimals1] = await Promise.all([
    client.readContract({ address: config.token0, abi: erc20, functionName: 'symbol' }),
    client.readContract({ address: config.token1, abi: erc20, functionName: 'symbol' }),
    client.readContract({ address: config.token0, abi: erc20, functionName: 'decimals' }),
    client.readContract({ address: config.token1, abi: erc20, functionName: 'decimals' }),
  ]);
  return {
    hook, poolId, lifecycle: Number(state.lifecycle), token0: config.token0, token1: config.token1,
    asset0: config.asset0, asset1: config.asset1, configHash: policy.configHash,
    poolClass: Number(config.poolClass), liquidityMode: Number(config.liquidityMode), tickSpacing: Number(config.tickSpacing),
    tradeCap: config.tradeCap, windowCap: config.windowCap,
    policy: { ...policy, canSwap: Boolean(policy.canSwap), mode: Number(policy.mode), phase: Number(policy.phase), lpFeeUnits: Number(policy.lpFeeUnits), reasonBits: BigInt(policy.reasonBits), validUntil: BigInt(policy.validUntil) },
    legs: [{ address: config.token0 as Address, symbol: String(symbol0), decimals: Number(decimals0) }, { address: config.token1 as Address, symbol: String(symbol1), decimals: Number(decimals1) }],
  } as LivePool;
}

export async function readV7Pools(): Promise<LivePool[]> {
  try {
    const client = makeReadClient();
    const ids = await client.readContract({ address: V7_MAINNET.lens, abi: v7LensAbi, functionName: 'listPools' }) as `0x${string}`[];
    if (!ids?.length) return [];
    const blockNumber = await client.getBlockNumber();
    const items = await Promise.all(ids.map(async (poolId): Promise<LivePool> => {
      const [config, policy, state, liquidity, slot0] = await Promise.all([
        client.readContract({ address: V7_MAINNET.lens, abi: v7LensAbi, functionName: 'config', args: [poolId] }) as Promise<any>,
        client.readContract({ address: V7_MAINNET.lens, abi: v7LensAbi, functionName: 'getPolicy', args: [poolId] }) as Promise<any>,
        client.readContract({ address: V7_MAINNET.lens, abi: v7LensAbi, functionName: 'state', args: [poolId] }) as Promise<any>,
        client.readContract({ address: V7_MAINNET.lens, abi: v7LensAbi, functionName: 'liquidity', args: [poolId] }) as Promise<bigint>,
        client.readContract({ address: V7_MAINNET.lens, abi: v7LensAbi, functionName: 'slot0', args: [poolId] }) as Promise<readonly [bigint, number, number, number]>,
      ]);
      const [symbol0, symbol1, decimals0, decimals1] = await Promise.all([
        client.readContract({ address: config.token0, abi: erc20, functionName: 'symbol' }),
        client.readContract({ address: config.token1, abi: erc20, functionName: 'symbol' }),
        client.readContract({ address: config.token0, abi: erc20, functionName: 'decimals' }),
        client.readContract({ address: config.token1, abi: erc20, functionName: 'decimals' }),
      ]);
      return {
        hook: V7_MAINNET.hook,
        poolId,
        lifecycle: Number(state.lifecycle),
        token0: config.token0,
        token1: config.token1,
        asset0: config.asset0,
        asset1: config.asset1,
        configHash: policy.configHash,
        poolClass: Number(config.poolClass),
        liquidityMode: Number(config.liquidityMode ?? 0),
        tickSpacing: Number(config.tickSpacing),
        tradeCap: (config.tradeCap as readonly bigint[]).map(BigInt) as unknown as readonly [bigint, bigint],
        windowCap: (config.windowCap as readonly bigint[]).map(BigInt) as unknown as readonly [bigint, bigint],
        policy: {
          ...policy,
          canSwap: Boolean(policy.canSwap),
          mode: Number(policy.mode),
          phase: Number(policy.phase),
          flags: Number(policy.flags ?? 0),
          lpFeeUnits: Number(policy.lpFeeUnits),
          reasonBits: BigInt(policy.reasonBits),
          validUntil: BigInt(policy.validUntil),
          effectiveTradeCap: (policy.effectiveTradeCap as readonly bigint[]).map(BigInt) as unknown as readonly [bigint, bigint],
          effectiveWindowCap: (policy.effectiveWindowCap as readonly bigint[]).map(BigInt) as unknown as readonly [bigint, bigint],
          rollingRemaining: (policy.rollingRemaining as readonly bigint[]).map(BigInt) as unknown as readonly [bigint, bigint],
          closureRemaining: (policy.closureRemaining as readonly bigint[]).map(BigInt) as unknown as readonly [bigint, bigint],
        },
        poolLiquidity: liquidity,
        poolSqrtPriceX96: slot0[0],
        poolTick: Number(slot0[1]),
        funded: liquidity > 0n,
        directoryBlockNumber: blockNumber,
        stack: 'v7.1',
        poolManager: V7_MAINNET.poolManager,
        routerAddress: V7_MAINNET.router,
        lensAddress: V7_MAINNET.lens,
        legs: [
          { address: config.token0 as Address, symbol: String(symbol0), decimals: Number(decimals0) },
          { address: config.token1 as Address, symbol: String(symbol1), decimals: Number(decimals1) },
        ],
      };
    }));
    return orderPools(items);
  } catch (error) {
    throw new Error('Could not read canonical pools', { cause: error });
  }
}

async function readLegacyPools(): Promise<LivePool[]> {
  const url = MAINNET.quoteUrl.replace(/\/quote$/, '/pools');
  try {
    const response = await fetch(url, { cache: 'no-store', signal: AbortSignal.timeout(12000) });
    const body = await response.json();
    if (!response.ok) throw new Error(body?.error ?? `Pool directory returned HTTP ${response.status}`);
    if (Number(body.chainId) !== MAINNET.chainId || !Array.isArray(body.pools)) throw new Error('Pool directory returned an invalid Mainnet response');
    return body.pools.map((pool: any) => ({
      ...pool,
      lifecycle: Number(pool.lifecycle ?? 2),
      directoryBlockNumber: body.blockNumber === undefined ? undefined : BigInt(body.blockNumber),
      createdAtBlock: pool.createdAtBlock === undefined ? undefined : BigInt(pool.createdAtBlock),
      tradeCap: pool.tradeCap.map(BigInt), windowCap: pool.windowCap.map(BigInt),
      poolLiquidity: pool.poolLiquidity === null || pool.poolLiquidity === undefined ? null : BigInt(pool.poolLiquidity),
      poolSqrtPriceX96: pool.poolSqrtPriceX96 === null || pool.poolSqrtPriceX96 === undefined ? null : BigInt(pool.poolSqrtPriceX96),
      poolTick: pool.poolTick === null || pool.poolTick === undefined ? null : Number(pool.poolTick),
      funded: typeof pool.funded === 'boolean' ? pool.funded : null,
      policy: {
        ...pool.policy,
        flags: Number(pool.policy.flags ?? 0),
        reasonBits: BigInt(pool.policy.reasonBits), validUntil: BigInt(pool.policy.validUntil),
        effectiveTradeCap: pool.policy.effectiveTradeCap.map(BigInt),
        effectiveWindowCap: pool.policy.effectiveWindowCap.map(BigInt),
        rollingRemaining: pool.policy.rollingRemaining.map(BigInt),
        closureRemaining: pool.policy.closureRemaining.map(BigInt),
      },
    })) as LivePool[];
  } catch (directoryError) {
    // A connected wallet may provide a working chain RPC even when the public directory index
    // cannot serve historical event logs. Keep the fallback read-only and verify each hook live.
    const provider = getActiveWalletProvider() ?? getInjectedWalletProvider();
    if (!provider) throw directoryError;
    const { publicClient: client } = makeClients(provider);
    if (await client.getChainId() !== MAINNET.chainId) throw directoryError;
    const logs = await client.getLogs({ address: MAINNET.factory, event: poolCreated, fromBlock: MAINNET.deploymentBlock, toBlock: 'latest' });
    const unique = [...new Map(logs.map((log) => [String(log.args.hook).toLowerCase(), log])).values()];
    const directoryBlockNumber = await client.getBlockNumber();
    return Promise.all(unique.map(async (log) => (
      { ...await readHookPool(client, log.args.hook as Address, log.args.poolId as `0x${string}`), createdAtBlock: log.blockNumber, directoryBlockNumber }
    )));
  }
}

export type PoolDiscovery = { pools: LivePool[]; complete: boolean; warnings: string[] };

export async function readPoolDiscovery(): Promise<PoolDiscovery> {
  const [canonical, legacy] = await Promise.allSettled([readV7Pools(), readLegacyPools()]);
  const warnings = [
    ...(canonical.status === 'rejected' ? ['Canonical pool discovery failed.'] : []),
    ...(legacy.status === 'rejected' ? ['Legacy pool discovery failed.'] : []),
  ];
  return {
    pools: dedupePools([
      ...(canonical.status === 'fulfilled' ? canonical.value : []),
      ...(legacy.status === 'fulfilled' ? legacy.value : []),
    ]),
    complete: warnings.length === 0,
    warnings,
  };
}

/** Kept for consumers that only need the readable pools. */
export async function readLivePools(): Promise<LivePool[]> {
  const result = await readPoolDiscovery();
  if (!result.complete && result.pools.length === 0) throw new Error(result.warnings.join(' '));
  return result.pools;
}

/**
 * ANT has no Chainlink feed, so the swap carries its own price report. The Worker signs it with the ANT delegate key from Robinhood's
 * pricing API; the report lives 100 seconds, so ask for it right before sending and never reuse one.
 */
export async function fetchAntUpdate() {
  const url = MAINNET.quoteUrl.replace(/\/quote$/, '/ant-update');
  const response = await fetch(url, { cache: 'no-store' });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(body?.error ?? `ANT price update returned HTTP ${response.status}`);
  return oracleUpdate(body);
}

export function oracleUpdate(bundle: any) {
  return {
    assetId: bundle.assetId,
    directSample: Object.fromEntries(Object.entries(bundle.directSample).map(([key, value]) =>
      ['price18', 'observedAt', 'inputAt', 'validFrom', 'expiresAt', 'validUntil', 'phase'].includes(key)
        ? [key, BigInt(value as string)] : [key, value])),
    directSignature: bundle.directSignature,
    reports: bundle.reports,
    closeBoundaryHash: bundle.closeBoundaryHash,
  };
}

export function displayAmount(amount: bigint, decimals: number, digits = 6) {
  const parts = formatUnits(amount, decimals).split('.');
  if (parts.length === 1) return parts[0];
  const fraction = parts[1].slice(0, digits).replace(/0+$/, '');
  if (fraction) return `${parts[0]}.${fraction}`;
  return parts[0] === '0' && amount > 0n ? `<${formatUnits(1n, digits)}` : parts[0];
}

/**
 * The swap page also trades the first Einstein pool (NVDA / USDG). It comes from the Einstein factory, so the directory above
 * does not list it; it is read straight from its hook. Reads go through our own /rpc first, so no wallet is needed to see it.
 */
export const STATE_VIEW: Address = '0x840da6739baebfe1bd3a6dfb2f8544883828d463';
const stateViewAbi = parseAbi(['function getLiquidity(bytes32) view returns (uint128)']);

async function readEinsteinPool(): Promise<LivePool> {
  const client = makeReadClient();
  const poolId = einsteinPool.poolId as `0x${string}`;
  const [pool, liquidity] = await Promise.all([
    readHookPool(client, einsteinPool.hook as Address, poolId),
    client.readContract({ address: STATE_VIEW, abi: stateViewAbi, functionName: 'getLiquidity', args: [poolId] }),
  ]);
  return { ...pool, poolLiquidity: liquidity, funded: liquidity > 0n };
}

export const EINSTEIN_HOOK = einsteinPool.hook;

export async function readSwapPools(): Promise<PoolDiscovery> {
  const [listed, einstein] = await Promise.all([readPoolDiscovery(), readEinsteinPool().then((pool) => ({ pool })).catch(() => ({ pool: null }))]);
  return {
    pools: dedupePools([
      ...listed.pools,
      ...(einstein.pool ? [einstein.pool] : []),
    ]),
    complete: listed.complete && einstein.pool !== null,
    warnings: [...listed.warnings, ...(einstein.pool === null ? ['Einstein pool discovery failed.'] : [])],
  };
}
