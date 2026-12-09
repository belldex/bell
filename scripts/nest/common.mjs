/** Shared settings, ABIs, artifact loader, and SHRINCS loader for BELL v6 Nest scripts. */
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseAbi } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';

export const root = path.resolve(fileURLToPath(new URL('../../', import.meta.url)));

export const ADDR = {
  chainId: 4663,
  explorer: 'https://robinhoodchain.blockscout.com',
  usdg: '0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168',
  nvda: '0xd0601CE157Db5bdC3162BbaC2a2C8aF5320D9EEC',
  ant: '0xbbB6c29bCc3a1028A2B54310DF73F4F7A3bcB373',
  closeRegistry: '0x60550cab912Ec7132CeDab638d258F349f4AEa58',
  assetRegistry: '0xb02cD68bCB8D3C624b7E3AfD3a9F48a4C64D9b18',
  verifier: '0x0A02a186b905C9905DbA5Bba53882199821F794e',
  shrincs: '0x0491db4e64856e94e1ad3c33f49c351530b83107',
  feeRecipient: '0x58Cd82a008cB9a6c0c605991b40a09BD6aa1a6fC',
  nvdaAuction: '0xeeD1b85802a020037c0F96140a27C545F3e0ed3e',
  antAuction: '0x28e46AA4aF42ceAee09ED48Ddf86819Fa7A22cc9',
};

export const CAP_USDG = 5_000_000_000n; // 5,000 USDG (6 decimals)

export const SKIP_REASONS = {
  1: 'LOW_BALANCE',
  2: 'FALLBACK_CLOSE',
  3: 'HALTED_CLOSE',
  4: 'NO_CLOSE',
  5: 'BELOW_MIN_ORDER',
  6: 'NO_CLOSE_PRICE',
  7: 'UNFILLED',
};

export const CLOSE_SOURCES = {
  0: 'AUCTION',
  1: 'FALLBACK_TWAP',
  2: 'HALTED',
  3: 'NO_CLOSE',
};

export function loadEnv() {
  const env = {};
  try {
    for (const l of readFileSync(path.join(root, '.env'), 'utf8').split(/\r?\n/)) {
      const m = l.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/);
      if (m) env[m[1]] = m[2].trim().replace(/^['"]|['"]$/g, '');
    }
  } catch {
    /* environment variables carry values */
  }
  for (const [k, v] of Object.entries(process.env)) if (v) env[k] = v;
  return env;
}

export function account(env, name) {
  const k = env[name];
  if (!k) throw new Error(`${name} is not set`);
  return privateKeyToAccount(k.startsWith('0x') ? k : `0x${k}`);
}

export function artifact(contractName) {
  const p = path.join(root, 'contracts/out-nest', `${contractName}.sol`, `${contractName}.json`);
  if (!existsSync(p)) {
    throw new Error(`Missing artifact ${p}. Run FOUNDRY_PROFILE=nest forge build first.`);
  }
  return JSON.parse(readFileSync(p, 'utf8'));
}

export async function loadShrincs() {
  const rel = 'node_modules/@quip.network/hashsigs-wasm/dist/profiles/256s-keccak/index.js';
  const bases = [root, path.resolve(root, '../../..')].flatMap((r) => [
    path.join(r, 'contracts/pq/signer'),
    path.join(r, 'apps/web'),
    r,
  ]);
  const found = bases.map((b) => path.join(b, rel)).find((p) => existsSync(p));
  if (!found) throw new Error('hashsigs-wasm not found: run npm ci in contracts/pq/signer');
  return import(pathToFileURL(found).href);
}

export const NEST_FACTORY_ABI = parseAbi([
  'function ROUTER() view returns (address)',
  'function USDG() view returns (address)',
  'function CLOSE_REGISTRY() view returns (address)',
  'function ASSET_REGISTRY() view returns (address)',
  'function VERIFIER() view returns (address)',
  'function FEE_RECIPIENT() view returns (address)',
  'function ACCOUNT_CAP_USDG() view returns (uint256)',
  'function nestOf(address) view returns (address)',
  'function isNest(address) view returns (bool)',
  'function nestCount() view returns (uint256)',
  'function nestAt(uint256) view returns (address)',
  'function create(bytes32,address,uint32) returns (address)',
  'event NestCreated(address indexed owner, address indexed account, bytes32 pqKeyCommitment, address recoveryAddress, uint32 maxLeaves)',
]);

export const NEST_ACCOUNT_ABI = parseAbi([
  'struct Plan { uint256 contributionUsdg; uint8 cadence; address[] assets; uint16[] weightsBps; uint16 driftBps; }',
  'struct Key { bytes32 commitment; address recovery; uint32 maxLeaves; uint32 nextLeaf; uint32 version; uint64 nonce; }',
  'struct Escape { address to; uint64 readyAt; uint32 keyVersion; }',
  'function OWNER() view returns (address)',
  'function FACTORY() view returns (address)',
  'function ROUTER() view returns (address)',
  'function USDG() view returns (address)',
  'function ACCOUNT_CAP_USDG() view returns (uint256)',
  'function WITHDRAW() view returns (bytes32)',
  'function START_ESCAPE() view returns (bytes32)',
  'function hasActivePlan() view returns (bool)',
  'function pendingPlanReadyAt() view returns (uint64)',
  'function activePlan() view returns (Plan)',
  'function pendingPlan() view returns (Plan)',
  'function keyState() view returns (Key)',
  'function escapeState() view returns (Escape)',
  'function leavesLeft() view returns (uint32)',
  'function accountValueUsdg() view returns (uint256)',
  'function assetValueUsdg(address) view returns (uint256)',
  'function actionDigest(bytes32,bytes32,address,uint256) view returns (bytes32)',
  'function queuePlan(Plan)',
  'function cancelPendingPlan()',
  'function activatePlan()',
  'function depositUsdg(uint256)',
  'function withdraw(address,uint256,address,uint256,bytes)',
  'function startEscape(uint256,bytes)',
  'function finalizeEscape(address[])',
  'event PlanQueued(uint256 contributionUsdg, uint8 cadence, address[] assets, uint16[] weightsBps, uint16 driftBps, uint64 readyAt)',
  'event PlanActivated(uint256 contributionUsdg, uint8 cadence, address[] assets, uint16[] weightsBps, uint16 driftBps)',
  'event UsdgDeposited(address indexed owner, uint256 amount, uint256 accountValueUsdg)',
  'event CloseExecuted(uint32 indexed tradingDay, address indexed asset, bool isBuy, bool isRebalance, uint256 spentAmount, uint256 receivedAmount, uint256 feeUsdg, uint256 clearingPrice18)',
  'event ExecutionSkipped(uint32 indexed tradingDay, address indexed asset, uint8 reason)',
  'event Withdrawn(address indexed asset, uint256 amount, address indexed to, uint32 leaf)',
  'event EscapeAssetSwept(address indexed asset, uint256 amount, address indexed to)',
  'event EscapeFinalized(address indexed owner, address recovery)',
]);

export const NEST_ROUTER_ABI = parseAbi([
  'function FACTORY() view returns (address)',
  'function FEE_RECIPIENT() view returns (address)',
  'function FEE_BPS() view returns (uint16)',
  'function submitBatch(address,address[],uint160,uint160)',
  'function distributeBatch(address,uint64)',
  'event BatchSubmitted(address indexed asset, uint64 indexed cycleId, uint32 indexed tradingDay, bool hasBuy, uint32 buyOrderId, uint256 totalBuyOrderUsdg, bool hasSell, uint32 sellOrderId, uint256 totalSellBase)',
  'event BatchDistributed(address indexed asset, uint64 indexed cycleId, uint32 indexed tradingDay, uint8 closeSource, uint256 closePrice18, uint256 feeUsdg)',
]);

export const CLOSE_REGISTRY_ABI = parseAbi([
  'struct ClosePrint { address asset; uint32 tradingDay; uint256 price; uint256 matchedVolume; uint256 referencePrice; uint8 source; uint64 settledAtBlock; uint8 orders; uint8 owners; uint64 settledAt; }',
  'function auctionOf(address) view returns (address)',
  'function latestClose(address) view returns (ClosePrint)',
  'function latestAuctionClose(address) view returns (ClosePrint)',
  'function closeOn(address,uint32) view returns (ClosePrint)',
  'event ClosePrinted(address indexed asset, uint32 indexed tradingDay, uint8 source, uint256 price, uint256 matchedVolume, uint256 referencePrice, uint8 orders, uint8 owners)',
]);

export const AUCTION_ABI = parseAbi([
  'function cycleId() view returns (uint64)',
  'function currentStage() view returns (uint8)',
  'function cycleTradingDay(uint64) view returns (uint32)',
  'function referenceNow() view returns (uint256 price18, uint64 at, bool fresh)',
  'function BASE_DECIMALS() view returns (uint8)',
  'function QUOTE_DECIMALS() view returns (uint8)',
]);

export const ERC20_ABI = parseAbi([
  'function symbol() view returns (string)',
  'function decimals() view returns (uint8)',
  'function balanceOf(address) view returns (uint256)',
  'function approve(address,uint256) returns (bool)',
]);
