import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import swc from 'next/dist/build/swc/index.js';

const require = createRequire(import.meta.url);
const root = new URL('../', import.meta.url);
export const canonicalId = `0x${'a'.repeat(64)}`;
export const legacyId = `0x${'b'.repeat(64)}`;
const token0 = `0x${'1'.repeat(40)}`;
const token1 = `0x${'2'.repeat(40)}`;

const policy = {
  configHash: `0x${'3'.repeat(64)}`, canSwap: true, mode: 1, phase: 2, flags: 0,
  lpFeeUnits: 500, reasonBits: '0', validUntil: '0', effectiveTradeCap: ['1000', '1000'],
  effectiveWindowCap: ['1000', '1000'], rollingRemaining: ['1000', '1000'], closureRemaining: ['1000', '1000'],
};
const config = {
  token0, token1, asset0: canonicalId, asset1: legacyId, poolClass: 1, liquidityMode: 0,
  tickSpacing: 60, tradeCap: ['1000', '1000'], windowCap: ['1000', '1000'],
};
const legacyPool = {
  hook: `0x${'4'.repeat(40)}`, poolId: legacyId, lifecycle: 2, ...config, policy,
  poolLiquidity: '1000', poolSqrtPriceX96: '1', poolTick: 0, funded: true,
  legs: [{ address: token0, symbol: 'LEG', decimals: 18 }, { address: token1, symbol: 'USDG', decimals: 6 }],
};

function compile(path, dependencies, globals = {}) {
  const source = readFileSync(new URL(path, root), 'utf8');
  const code = swc.transformSync(source, {
    filename: path,
    jsc: { parser: { syntax: 'typescript', tsx: path.endsWith('.tsx') }, target: 'es2022', transform: { react: { runtime: 'automatic' } } },
    module: { type: 'commonjs' },
  }).code;
  const exports = {};
  const context = {
    exports, require: (name) => {
      if (name in dependencies) return dependencies[name];
      if (name.endsWith('.json')) return require(fileURLToPath(new URL(name, new URL(path, root))));
      throw new Error(`Unmocked import: ${name}`);
    },
    fetch: globals.fetch, AbortSignal, console,
    setTimeout: (callback, delay) => { const timer = setTimeout(callback, delay); timer.unref(); return timer; },
    clearTimeout,
  };
  vm.runInNewContext(code, context, { filename: path });
  return exports;
}

export function fixture() {
  const state = { canonicalFails: true, canonicalIds: [canonicalId], legacyPools: [legacyPool], legacyFails: false, einsteinFails: true };
  const calls = [];
  const client = {
    async readContract({ address, functionName, args }) {
      calls.push(`${address}:${functionName}`);
      if (functionName === 'listPools') return state.canonicalIds;
      if (functionName === 'getPolicy' && state.canonicalFails) throw new Error('canonical policy read failed');
      if (functionName === 'config') return config;
      if (functionName === 'getPolicy') return policy;
      if (functionName === 'state') return { lifecycle: 2 };
      if (functionName === 'liquidity') return 1000n;
      if (functionName === 'getLiquidity') {
        if (state.einsteinFails) throw new Error('Einstein read failed');
        return 1000n;
      }
      if (functionName === 'slot0') return [1n, 0, 0, 0];
      if (functionName === 'balanceOf' || functionName === 'allowance') return 100n;
      if (functionName === 'symbol') return address === token0 ? 'CAN' : 'USDG';
      if (functionName === 'decimals') return address === token0 ? 18 : 6;
      throw new Error(`Unexpected read ${functionName}`);
    },
    async getBlockNumber() { return 100n; },
  };
  const viem = {
    createPublicClient: () => client, custom: () => ({}), fallback: () => ({}), http: () => ({}),
    formatUnits: (value) => String(value), parseAbi: (x) => x, parseAbiItem: (x) => x,
  };
  const fetch = async () => state.legacyFails
    ? { ok: false, status: 503, json: async () => ({ error: 'legacy directory failed' }) }
    : { ok: true, json: async () => ({ chainId: 4663, blockNumber: '100', pools: state.legacyPools }) };
  const live = compile('lib/mainnet-live.ts', {
    viem,
    './wallet': { makeClients: () => ({ publicClient: client }) },
    './wallet-options': { getActiveWalletProvider: () => null, getInjectedWalletProvider: () => null },
  }, { fetch });
  return { state, calls, live, client };
}

export function page(path, dependencies) {
  const states = [];
  let cursor = 0;
  let effects = [];
  let effectCursor = 0;
  const effectDeps = [];
  const react = {
    useState(initial) {
      const index = cursor++;
      if (!(index in states)) states[index] = initial;
      return [states[index], (value) => { states[index] = typeof value === 'function' ? value(states[index]) : value; }];
    },
    useEffect(effect, deps) {
      const index = effectCursor++;
      if (!deps || !effectDeps[index] || deps.some((value, position) => !Object.is(value, effectDeps[index][position]))) {
        effectDeps[index] = deps;
        effects.push(effect);
      }
    },
    useMemo(calculate) { return calculate(); },
    useCallback(callback) { return callback; },
    useRef(initial) { const index = cursor++; if (!(index in states)) states[index] = { current: initial }; return states[index]; },
    Suspense: 'Suspense',
  };
  const jsx = (type, props) => typeof type === 'function' ? type(props ?? {}) : ({ type, props: props ?? {} });
  const stubs = {
    react, 'react/jsx-runtime': { jsx, jsxs: jsx },
    'next/link': { __esModule: true, default: 'Link' },
    'next/navigation': { useSearchParams: () => dependencies.params ?? new URLSearchParams() },
    'lucide-react': new Proxy({}, { get: (_, key) => String(key) }),
    '@/components/ui/primitives': { Button: 'Button' },
    '@/components/app/AppLoadingState': { AppLoadingState: 'AppLoadingState' },
    '@/components/ui/TokenLogo': { TokenPair: 'TokenPair' },
    '@/lib/wallet': { useWallet: () => dependencies.wallet ?? {}, makeClients: () => ({ publicClient: dependencies.client ?? { readContract: async () => { throw new Error('reference position absent'); } }, walletClient: dependencies.walletClient }) },
    '@/lib/mainnet-live': dependencies.live,
    '@/lib/use-shared-quote': { useSharedQuote: () => ({ reading: null, failed: false }) },
    '@/components/wallet/Funding': { FundingButton: 'FundingButton', useFunding: () => null },
    '@/components/ui/LogoSelect': { LogoSelect: 'LogoSelect' },
    '@/components/swap/SwapProgressModal': { SwapProgressModal: 'SwapProgressModal' },
    '@/lib/swap-calendar.mjs': { phaseLabel: () => 'Regular', quoteSourceForPhase: () => 'chainlink-feed' },
    '@/lib/swap-quote.mjs': { calculateSwapBounds: () => ({ maxIn: 1n, minOut: 1n }) },
    '@/content/mainnet-pool-lenses.json': { pools: [] },
    '@/config/mainnet': { KEEPER_URL: 'https://unused.invalid' },
    viem: { encodeAbiParameters: () => '0x', keccak256: () => '0x', parseAbi: (x) => x, parseAbiItem: (x) => x, parseEventLogs: () => [], parseUnits: (value) => BigInt(value || 0), formatUnits: (value) => String(value) },
    '../../../../scripts/deploy/mainnet-pool-config.mjs': { deriveLiquidityForSeed: () => 1n, deriveTickBounds: () => ({ tickLower: 0, tickUpper: 1 }) },
  };
  const component = compile(path, { ...stubs, ...dependencies.stubs });
  return {
    render(props = {}) { cursor = 0; effectCursor = 0; effects = []; const tree = (component.default ?? component.NewPosition)(props); return tree; },
    async effects() { const pending = effects; effects = []; pending.forEach((effect) => effect()); for (let i = 0; i < 12; i++) await new Promise((resolve) => setImmediate(resolve)); },
    states,
  };
}

export function nodes(tree, type) {
  const found = [];
  function visit(node) {
    if (Array.isArray(node)) { node.forEach(visit); return; }
    if (!node || typeof node !== 'object') return;
    if (node.type === type) found.push(node);
    visit(node.props?.children);
  }
  visit(tree);
  return found;
}

export function content(tree) {
  if (Array.isArray(tree)) return tree.map(content).join(' ');
  if (tree === null || tree === undefined || typeof tree === 'boolean') return '';
  if (typeof tree !== 'object') return String(tree);
  return content(tree.props?.children);
}
