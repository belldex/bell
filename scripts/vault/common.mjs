/** Shared by the vault scripts: settings, the SHRINCS library, the contract ABI. */
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { parseAbi } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';

export const root = path.resolve(fileURLToPath(new URL('../../', import.meta.url)));

export const ADDR = {
  positions: '0x84da249aafa359886c6a2ae1ebdc78a6059b662d',
  poolManager: '0x8b26fefa276860592d45114cb30b335dddd87b56',
  verifier: '0x0A02a186b905C9905DbA5Bba53882199821F794e', // HashSigVerifier of the November post-quantum stack
  shrincs: '0x0491db4e64856e94e1ad3c33f49c351530b83107',
  usdg: '0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168',
};
export const CAP_USDG = 5_000_000_000n;

export function loadEnv() {
  const env = {};
  try {
    for (const l of readFileSync('.env', 'utf8').split(/\r?\n/)) {
      const m = l.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/);
      if (m) env[m[1]] = m[2].trim().replace(/^['"]|['"]$/g, '');
    }
  } catch { /* the environment carries the values */ }
  for (const [k, v] of Object.entries(process.env)) if (v) env[k] = v;
  return env;
}

export function account(env, name) {
  const k = env[name];
  if (!k) throw new Error(`${name} is not set`);
  return privateKeyToAccount(k.startsWith('0x') ? k : `0x${k}`);
}

/** `@quip.network/hashsigs-wasm`, installed with `npm ci` in contracts/pq/signer (or by the web app). */
export async function loadShrincs() {
  const rel = 'node_modules/@quip.network/hashsigs-wasm/dist/profiles/256s-keccak/index.js';
  const bases = [root, path.resolve(root, '../../..')].flatMap((r) => [path.join(r, 'contracts/pq/signer'), path.join(r, 'apps/web'), r]);
  const found = bases.map((b) => path.join(b, rel)).find((p) => existsSync(p));
  if (!found) throw new Error('hashsigs-wasm not found: run `npm ci` in contracts/pq/signer');
  return import(pathToFileURL(found).href);
}

export const artifact = () => JSON.parse(readFileSync(path.join(root, 'contracts/out/EinsteinVault.sol/EinsteinVault.json'), 'utf8'));

export const VAULT_ABI = parseAbi([
  'struct Key { bytes32 commitment; address recovery; uint32 maxLeaves; uint32 nextLeaf; uint32 version; uint64 nonce; }',
  'struct Escape { address to; uint64 readyAt; uint32 keyVersion; }',
  'function registerKey(bytes32,address,uint32)',
  'function deposit(uint256)',
  'function withdraw(uint256,address,uint256,bytes)',
  'function decrease(uint256,uint128,uint128,uint128,address,uint256,bytes)',
  'function collect(uint256,address,uint256,bytes)',
  'function startEscape(uint256,uint256,bytes)',
  'function cancelEscape(uint256,uint256,bytes)',
  'function finalizeEscape(uint256)',
  'function startExhaustedEscape(uint256)',
  'function keyOf(address) view returns (Key)',
  'function escapeOf(uint256) view returns (Escape)',
  'function ownerOfPosition(uint256) view returns (address)',
  'function leavesLeft(address) view returns (uint32)',
  'function positionValue(uint256) view returns (uint256)',
  'function actionDigest(address,bytes32,uint256,bytes32,address,uint256) view returns (bytes32)',
  'function DEPOSIT_CAP() view returns (uint256)',
  'event KeyRegistered(address indexed owner, bytes32 commitment, address recovery, uint32 maxLeaves)',
  'event Deposited(address indexed owner, uint256 indexed tokenId, uint256 valueUsdg)',
  'event Acted(address indexed owner, uint256 indexed tokenId, bytes32 indexed action, address to, uint32 leaf)',
  'event EscapeStarted(address indexed owner, uint256 indexed tokenId, address recovery, uint64 readyAt, uint32 leaf)',
  'event EscapeCancelled(address indexed owner, uint256 indexed tokenId, uint32 leaf)',
  'event EscapeFinalized(address indexed owner, uint256 indexed tokenId, address recovery)',
  'error InvalidPQSignature()',
  'error LeafSpent()',
  'error AboveCap(uint256,uint256)',
  'error NotPositionOwner()',
  'error NotRegistered()',
  'error UnsupportedPool()',
  'error EmptyPosition()',
  'error TooEarly()',
  'error NoEscape()',
]);

export const POSM_ABI = parseAbi([
  'function ownerOf(uint256) view returns (address)',
  'function approve(address,uint256)',
  'function getPositionLiquidity(uint256) view returns (uint128)',
  'function getPoolAndPositionInfo(uint256) view returns ((address,address,uint24,int24,address),uint256)',
]);
