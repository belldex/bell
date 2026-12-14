import { createPublicClient, defineChain, fallback, formatUnits, http, parseAbi, type EIP1193Provider } from 'viem';
import deployment from './deployment.json';

export { deployment };
// deployment.json alone decides which network the page serves.
export const MAINNET = deployment.chainId === 4663;
export const TOKEN = MAINNET ? 'USDG' : 'tUSDG';
export const EXPLORER = MAINNET ? 'https://robinhoodchain.blockscout.com' : 'https://explorer.testnet.chain.robinhood.com';
export const API = 'https://api.siliqua.tech/v1/indexes';
const PUBLIC_RPC = MAINNET ? 'https://rpc.mainnet.chain.robinhood.com' : 'https://rpc.testnet.chain.robinhood.com';
const RPC = process.env.NEXT_PUBLIC_PERPS_RPC || PUBLIC_RPC;

export const chain = defineChain({
  id: deployment.chainId,
  name: MAINNET ? 'Robinhood Chain' : 'Robinhood Chain Testnet',
  nativeCurrency: { name: 'Ether', symbol: 'ETH', decimals: 18 },
  rpcUrls: { default: { http: [RPC] } },
  blockExplorers: { default: { name: 'Explorer', url: EXPLORER } },
  contracts: MAINNET ? { multicall3: { address: '0xcA11bde05977b3631167028862bE2a173976CA11' } } : undefined,
});

// On mainnet reads go through our own /rpc first (functions/rpc.js), because some networks redirect the
// public RPC host. The public one stays as the second choice.
const transport = MAINNET && !process.env.NEXT_PUBLIC_PERPS_RPC
  ? fallback([http('/rpc', { batch: true, retryCount: 1 }), http(PUBLIC_RPC)])
  : http(RPC);

// One refresh is some ninety reads and the public RPC limits requests, so mainnet bundles them.
export const client = createPublicClient({ chain, transport, batch: { multicall: MAINNET ? { batchSize: 8_192, wait: 20 } : false } });

/** Moves a wallet to the page's network, adding the network first when the wallet does not know it. */
export async function switchNetwork(provider: EIP1193Provider) {
  const chainId = `0x${chain.id.toString(16)}` as const;
  try {
    await provider.request({ method: 'wallet_switchEthereumChain', params: [{ chainId }] });
  } catch {
    await provider.request({
      method: 'wallet_addEthereumChain',
      params: [{ chainId, chainName: chain.name, nativeCurrency: chain.nativeCurrency, rpcUrls: [PUBLIC_RPC], blockExplorerUrls: [EXPLORER] }],
    });
  }
}

export const NETWORK = { id: chain.id, name: chain.name, switchTo: switchNetwork };

export const CH = deployment.clearinghouse as `0x${string}`;
export const VAULT = deployment.vault as `0x${string}`;
export const USDG = deployment.usdg as `0x${string}`;
export const ADAPTER = deployment.adapter as `0x${string}`;

export const chAbi = parseAbi([
  'struct MarketConfig { bytes32 indexId; uint16 maxLeverageX100; uint16 maintenanceBps; uint16 feeBps; uint16 liquidationBps; uint16 maxImpactBps; uint16 maxOiShareBps; uint32 maxFundingPpm; uint32 borrowBasePpm; uint32 borrowSlopePpm; uint96 minNotional; uint96 maxAccountNotional; }',
  'struct MarketState { uint256 longNotional; uint256 shortNotional; uint256 longUnits; uint256 shortUnits; uint256 margin; uint256 pendingNotional; int256 cumFundingLong; int256 cumFundingShort; uint256 cumBorrow; uint64 lastAccrual; bool settled; }',
  'struct Position { bool isLong; uint16 maintenanceBps; uint256 units; uint256 notional; uint256 margin; int256 fundingOwed; uint256 borrowOwed; int256 fundingCheckpoint; uint256 borrowCheckpoint; }',
  'struct Order { address owner; uint8 kind; uint8 marketId; bool isLong; uint64 slot; uint256 amount; uint256 size; uint256 limitPrice; uint256 openFee; uint256 execFee; }',
  'function market(uint8) view returns (MarketConfig, MarketState)',
  'function position(address,uint8) view returns (Position)',
  'function order(uint256) view returns (Order)',
  'function pendingOrder(address,uint8) view returns (uint256)',
  'function nextOrderId() view returns (uint256)',
  'function execFee() view returns (uint256)',
  'function nav() view returns (uint256)',
  'function requestOpen(uint8,bool,uint256,uint256,uint256) returns (uint256)',
  'function requestClose(uint8,uint256) returns (uint256)',
  'function addMargin(uint8,uint256)',
  'function requestRemoveMargin(uint8,uint256) returns (uint256)',
  'function cancelOrder(uint256)',
  'function requestDeposit(uint256) returns (uint256)',
  'function requestWithdraw(uint256) returns (uint256)',
  'error CapReached()',
  'error PriceUnavailable()',
  'error OrderPending()',
  'error WrongSide()',
  'error BadAmount()',
  'error MarketClosed()',
  'error NotCancellable()',
]);

export const vaultAbi = parseAbi([
  'function assets() view returns (uint256)',
  'function insurance() view returns (uint256)',
  'function reserved() view returns (uint256)',
  'function capacity() view returns (uint256)',
  'function totalSupply() view returns (uint256)',
  'function balanceOf(address) view returns (uint256)',
  'function allowance(address,address) view returns (uint256)',
  'function approve(address,uint256) returns (bool)',
]);

export const usdgAbi = parseAbi([
  'function faucet()',
  'function balanceOf(address) view returns (uint256)',
  'function allowance(address,address) view returns (uint256)',
  'function approve(address,uint256) returns (bool)',
]);

export const adapterAbi = parseAbi([
  'function latest(bytes32) view returns (bool, uint256, uint64)',
  'function jumped(bytes32,uint64,uint256,uint256) view returns (bool)',
]);

export const usd = (v: bigint, digits = 2) =>
  Number(formatUnits(v, 6)).toLocaleString('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits });
export const price = (v: bigint | number) => {
  const n = typeof v === 'bigint' ? Number(v) / 1e6 : v;
  return `$${n.toFixed(n < 1 ? 4 : 2)}`;
};
export const hourUtc = (seconds: number) => `${new Date(seconds * 1000).toISOString().slice(11, 16)} UTC`;
/** Length of a price slot on the deployed contracts: an hour on the first version, ten minutes since. */
export const SLOT = (deployment as { slotSeconds?: number }).slotSeconds ?? 3600;
export const FAST = SLOT < 3600;
/** The first slot that starts at least a minute from now: where a new order fills. */
export const nextFill = (nowSeconds: number) => Math.ceil((nowSeconds + 60) / SLOT) * SLOT;
