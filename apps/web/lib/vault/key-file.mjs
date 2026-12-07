/**
 * The SHRINCS key of an Einstein Vault owner, and its encrypted backup file. Runs in the browser and in Node: only WebCrypto and the hashsigs library
 * passed in. Nothing here sends anything anywhere.
 *
 * `lib` is the module `@quip.network/hashsigs-wasm/256s-keccak`.
 *
 * One rule matters more than the rest: a leaf is used once. `signDigest` returns the file with the counter already advanced, and the caller must save
 * that file before it sends the signature.
 */
const ITERATIONS = 600_000;
const KIND = 'bell-einstein-vault-key';

const hex = (bytes) => Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
const unhex = (text) => Uint8Array.from(String(text).replace(/^0x/, '').match(/../g) ?? [], (x) => parseInt(x, 16));

async function aesKey(password, salt, iterations) {
  const material = await crypto.subtle.importKey('raw', new TextEncoder().encode(password), 'PBKDF2', false, ['deriveKey']);
  return crypto.subtle.deriveKey({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations }, material, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
}

export function checkPassword(password) {
  if (typeof password !== 'string' || password.length < 12) throw new Error('Use a password of at least 12 characters. It is the only protection of the backup file.');
}

/** A new key with `maxLeaves` one-time signatures. */
export async function createKeyFile(lib, password, maxLeaves = 1024) {
  checkPassword(password);
  if (!Number.isInteger(maxLeaves) || maxLeaves < 32 || maxLeaves > 4096) throw new Error('The leaf budget must be between 32 and 4096.');
  const { shrincs } = await lib.loadHashSigs();
  const seed = crypto.getRandomValues(new Uint8Array(32));
  const keys = shrincs.keygen(seed, maxLeaves);
  seed.fill(0);
  const secret = lib.shrincsKeysToSecretBytes(keys);
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const sealed = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, await aesKey(password, salt, ITERATIONS), secret));
  secret.fill(0);
  return {
    kind: KIND, version: 1, scheme: 'shrincs-256s-keccak-stateful',
    commitment: `0x${hex(keys.publicKeyCommitment)}`, maxLeaves, nextLeaf: 1,
    kdf: { name: 'PBKDF2-SHA256', iterations: ITERATIONS, salt: hex(salt) }, iv: hex(iv), ciphertext: hex(sealed),
  };
}

export function parseKeyFile(text) {
  const file = typeof text === 'string' ? JSON.parse(text) : text;
  if (file?.kind !== KIND || file.version !== 1 || !/^0x[0-9a-f]{64}$/i.test(file.commitment ?? '') || !Number.isInteger(file.nextLeaf)) {
    throw new Error('This is not an Einstein Vault key file.');
  }
  return file;
}

async function openKeys(lib, file, password) {
  let secret;
  try {
    secret = new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unhex(file.iv) }, await aesKey(password, unhex(file.kdf.salt), file.kdf.iterations), unhex(file.ciphertext)));
  } catch {
    throw new Error('Wrong password, or the key file is damaged.');
  }
  const { shrincs, shrincsImportSigningKey } = await lib.loadHashSigs();
  const keys = shrincsImportSigningKey(secret);
  secret.fill(0);
  return { shrincs, keys };
}

/**
 * Sign one 32-byte digest. `onchainNextLeaf` is the vault's counter: the larger of the two counters is used, so an old backup can never reuse a leaf
 * the chain has seen. Returns the signature, the leaf, and the file to save before sending.
 */
export async function signDigest(lib, file, password, digest, onchainNextLeaf = 1) {
  const leaf = Math.max(file.nextLeaf, Number(onchainNextLeaf));
  if (leaf > file.maxLeaves) throw new Error('This key has no signatures left. Use the recovery address, or change keys with a key that still has some.');
  const { shrincs, keys } = await openKeys(lib, file, password);
  if (`0x${hex(keys.publicKeyCommitment)}` !== file.commitment.toLowerCase()) throw new Error('The key file does not match its own commitment.');
  const message = unhex(digest);
  if (message.length !== 32) throw new Error('The digest must be 32 bytes.');
  const signature = shrincs.signAtLeaf(message, keys, leaf);
  if (!shrincs.verify(signature, message, keys.publicKeyCommitment)) throw new Error('The signature failed its own check, so nothing was signed.');
  return { signature: `0x${hex(signature)}`, leaf, file: { ...file, nextLeaf: leaf + 1 } };
}
