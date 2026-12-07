/** Browser side of the Einstein Vault: the SHRINCS library, the contract ABI, and the rule that a leaf counter is saved before a signature leaves. */
import { parseAbi, type Address } from 'viem';
import { loadShrincsWasm } from '@quip.network/hashsigs-wasm/256s-keccak';
// The browser entry of the package exports only the wasm loader; the key helpers live in this file of the same package.
import { makeHashSigs, shrincsKeysToSecretBytes } from '../../node_modules/@quip.network/hashsigs-wasm/dist/api.js';
// @ts-expect-error Plain module shared with the Node scripts.
import { createKeyFile, parseKeyFile, signDigest } from './key-file.mjs';
import proof from '@/components/vault/vault-proof.json';

export type KeyFile = { kind: string; version: number; scheme: string; commitment: `0x${string}`; maxLeaves: number; nextLeaf: number; kdf: { name: string; iterations: number; salt: string }; iv: string; ciphertext: string };

const lib = { loadHashSigs: async () => makeHashSigs(await (loadShrincsWasm as unknown as () => Promise<never>)()), shrincsKeysToSecretBytes };

export const VAULT = (proof.deployment?.vault ?? null) as Address | null;
export const DEPLOY_BLOCK = BigInt((proof.deployment as { block?: number } | null)?.block ?? 132383729);

export const vaultAbi = parseAbi([
  'struct Key { bytes32 commitment; address recovery; uint32 maxLeaves; uint32 nextLeaf; uint32 version; uint64 nonce; }',
  'struct Escape { address to; uint64 readyAt; uint32 keyVersion; }',
  'struct Change { bytes32 commitment; address recovery; uint32 maxLeaves; uint64 readyAt; }',
  'function registerKey(bytes32,address,uint32)',
  'function deposit(uint256)',
  'function withdraw(uint256,address,uint256,bytes)',
  'function decrease(uint256,uint128,uint128,uint128,address,uint256,bytes)',
  'function collect(uint256,address,uint256,bytes)',
  'function startEscape(uint256,uint256,bytes)',
  'function startExhaustedEscape(uint256)',
  'function cancelEscape(uint256,uint256,bytes)',
  'function finalizeEscape(uint256)',
  'function queueKeyChange(bytes32,address,uint32,uint256,bytes)',
  'function applyKeyChange(address)',
  'function keyOf(address) view returns (Key)',
  'function escapeOf(uint256) view returns (Escape)',
  'function pendingChange(address) view returns (Change)',
  'function ownerOfPosition(uint256) view returns (address)',
  'function positionValue(uint256) view returns (uint256)',
  'function actionDigest(address,bytes32,uint256,bytes32,address,uint256) view returns (bytes32)',
  'event Deposited(address indexed owner, uint256 indexed tokenId, uint256 valueUsdg)',
  'error AlreadyRegistered()', 'error NotRegistered()', 'error BadKey()', 'error BadRecovery()', 'error BadRecipient()', 'error NotPositionOwner()',
  'error NotVaulted()', 'error UnsupportedPool()', 'error AboveCap(uint256,uint256)', 'error EmptyPosition()', 'error Expired()',
  'error InvalidPQSignature()', 'error LeafSpent()', 'error LeafOutOfBudget()', 'error LeafReserved()', 'error EscapeActive()', 'error LeavesRemain()',
  'error NoEscape()', 'error NoChange()', 'error TooEarly()',
]);

const counterName = (commitment: string) => `bell-vault-leaf-${commitment.toLowerCase()}`;
const remembered = (commitment: string) => Number((typeof localStorage === 'undefined' ? 0 : localStorage.getItem(counterName(commitment))) || 0);

export function downloadKeyFile(file: KeyFile) {
  const url = URL.createObjectURL(new Blob([`${JSON.stringify(file, null, 2)}\n`], { type: 'application/json' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = `einstein-vault-key-${file.commitment.slice(2, 10)}-next${file.nextLeaf}.json`;
  a.click();
  URL.revokeObjectURL(url);
}

export const newKey = (password: string, leaves: number) => createKeyFile(lib, password, leaves) as Promise<KeyFile>;
export const readKey = (text: string) => parseKeyFile(text) as KeyFile;

/**
 * Sign, then remember the spent leaf and save the new backup before the caller gets the signature. The counter used is the highest of the file, this
 * browser's memory and the chain, so an older backup cannot make a leaf be used twice here.
 */
export async function signWithKey(file: KeyFile, password: string, digest: `0x${string}`, onchainNextLeaf: number) {
  const floor = Math.max(onchainNextLeaf, remembered(file.commitment));
  const out = (await signDigest(lib, file, password, digest, floor)) as { signature: `0x${string}`; leaf: number; file: KeyFile };
  localStorage.setItem(counterName(file.commitment), String(out.leaf + 1));
  downloadKeyFile(out.file);
  return out;
}
