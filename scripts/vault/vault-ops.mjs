#!/usr/bin/env node
/**
 * The team's mainnet runs of the Einstein Vault claims. Every command is a simulation unless --broadcast. The commands that move a position say so.
 *
 *   node scripts/vault/vault-ops.mjs status   --key LP_TEST_PRIVATE_KEY [--token 7]
 *   node scripts/vault/vault-ops.mjs keygen   --file vault-key.json --leaves 1024            # password from VAULT_KEY_PASSWORD
 *   node scripts/vault/vault-ops.mjs register --key LP_TEST_PRIVATE_KEY --file vault-key.json --recovery 0x... --broadcast       # EV2
 *   node scripts/vault/vault-ops.mjs deposit  --key LP_TEST_PRIVATE_KEY --token 7 --broadcast                                   # EV3
 *   node scripts/vault/vault-ops.mjs probe-withdraw --key ... --token 7 --broadcast       # EV4: wallet signature only, reverts on chain
 *   node scripts/vault/vault-ops.mjs decrease --key ... --token 7 --percent 50 --file vault-key.json --broadcast                 # EV5, EV9
 *   node scripts/vault/vault-ops.mjs probe-reuse --key ... --token 7 --file vault-key.json --broadcast                           # EV6
 *   node scripts/vault/vault-ops.mjs collect  --key ... --token 7 --file vault-key.json --broadcast
 *   node scripts/vault/vault-ops.mjs start-escape --key ... --token 7 --file vault-key.json --broadcast                          # EV7
 *   node scripts/vault/vault-ops.mjs probe-cancel --key ... --token 7 --broadcast         # EV8
 *   node scripts/vault/vault-ops.mjs finalize --key ... --token 7 --broadcast             # EV7, after 72 hours
 *   node scripts/vault/vault-ops.mjs withdraw --key ... --token 7 --file vault-key.json --broadcast
 *
 * The key file is saved with the leaf counter advanced BEFORE a signature is sent. Keep it and its password out of the repository.
 */
import { existsSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { createPublicClient, createWalletClient, http, fallback, keccak256, stringToHex, encodeAbiParameters, getAddress, formatUnits } from 'viem';
import { ADDR, VAULT_ABI, POSM_ABI, account, loadEnv, loadShrincs } from './common.mjs';
import { createKeyFile, parseKeyFile, signDigest } from '../../apps/web/lib/vault/key-file.mjs';

const [command = 'status'] = process.argv.slice(2);
const arg = (n, d) => { const i = process.argv.indexOf(`--${n}`); return i > 0 ? process.argv[i + 1] : d; };
const broadcast = process.argv.includes('--broadcast');
const env = loadEnv();
const fail = (e) => { console.error(String(e?.shortMessage ?? e?.message ?? e).split(/\r?\n/).slice(0, 2).join(' ').replace(/https?:\/\/\S+/g, '<url>')); process.exit(1); };
process.on('uncaughtException', fail);
process.on('unhandledRejection', fail);

const password = () => { const p = env.VAULT_KEY_PASSWORD; if (!p) throw new Error('set VAULT_KEY_PASSWORD (12 characters or more)'); return p; };
const keyPath = () => { const f = arg('file'); if (!f) throw new Error('--file <key file> is needed'); return f; };

if (command === 'keygen') {
  const file = keyPath();
  if (existsSync(file)) throw new Error(`${file} exists: a key file is never overwritten`);
  const key = await createKeyFile(await loadShrincs(), password(), Number(arg('leaves', '1024')));
  writeFileSync(file, `${JSON.stringify(key, null, 2)}\n`, { flag: 'wx' });
  console.log(`wrote ${file}: commitment ${key.commitment}, ${key.maxLeaves} signatures. Back it up with its password; without both a vaulted position cannot be moved.`);
  process.exit(0);
}

const rpc = env.RH_MAINNET_RPC_SECONDARY || env.RH_MAINNET_RPC_PRIMARY;
const transport = fallback([...new Set([rpc, env.RH_MAINNET_RPC_PRIMARY].filter(Boolean))].map((url) => http(url)));
const pc = createPublicClient({ transport });
const who = account(env, arg('key', 'LP_TEST_PRIVATE_KEY'));
const wc = createWalletClient({ account: who, transport });
/** Send with the second RPC behind the first. The nonce is read once, so trying again can never send the same action twice. */
async function submit(client, wallet, address, params) {
  const nonce = await client.getTransactionCount({ address, blockTag: 'pending' });
  let last;
  for (let attempt = 0; attempt < 4; attempt += 1) {
    try { return await wallet.writeContract({ ...params, nonce }); }
    catch (e) { last = e; await new Promise((r) => setTimeout(r, 2500)); }
  }
  throw last;
}
const deploy = JSON.parse(readFileSync('evidence/vault/deploy.json', 'utf8'));
const vault = deploy.contract;
const token = BigInt(arg('token', '0'));
const read = (functionName, args = []) => pc.readContract({ address: vault, abi: VAULT_ABI, functionName, args });
const ZERO32 = `0x${'0'.repeat(64)}`;
const record = (field, hash) => {
  const f = 'evidence/vault/inputs.json';
  const all = existsSync(f) ? JSON.parse(readFileSync(f, 'utf8')) : {};
  all[field] = hash;
  mkdirSync('evidence/vault', { recursive: true });
  writeFileSync(f, `${JSON.stringify(all, null, 2)}\n`);
};
const send = async (address, abi, functionName, args) => {
  const { request } = await pc.simulateContract({ account: who, address, abi, functionName, args });
  if (!broadcast) { console.log(`simulated ok: ${functionName} (nothing sent)`); return null; }
  const hash = await submit(pc, wc, who.address, request);
  const r = await pc.waitForTransactionReceipt({ hash });
  if (r.status !== 'success') throw new Error(`${functionName} reverted ${hash}`);
  console.log(`${functionName}: ${hash} block ${r.blockNumber}`);
  return hash;
};
/** A call that must fail, sent with a fixed gas limit so the revert is on chain for the proof. Nothing can move: it is simulated first. */
const probe = async (field, functionName, args) => {
  let why = null;
  try { await pc.simulateContract({ account: who, address: vault, abi: VAULT_ABI, functionName, args }); }
  catch (e) { why = e?.cause?.data?.errorName ?? 'revert'; }
  if (!why) throw new Error('the simulation does not revert, so this would be a real action: not sent');
  console.log(`expected to revert: ${why}`);
  if (!broadcast) return console.log('dry run: nothing sent');
  const hash = await submit(pc, wc, who.address, { address: vault, abi: VAULT_ABI, functionName, args, gas: 1_500_000n });
  const r = await pc.waitForTransactionReceipt({ hash });
  if (r.status !== 'reverted') throw new Error(`the probe did not revert: ${hash}`);
  record(field, hash);
  console.log(`reverted on chain as expected: ${hash}`);
};
const deadline = async () => (await pc.getBlock()).timestamp + 900n;
const signed = async (action, id, params, to, dl, { leafOverride } = {}) => {
  const file = parseKeyFile(readFileSync(keyPath(), 'utf8'));
  const onchain = await read('keyOf', [who.address]);
  if (file.commitment.toLowerCase() !== onchain.commitment.toLowerCase()) throw new Error('this key file is not the key registered for this wallet');
  const digest = await read('actionDigest', [who.address, keccak256(stringToHex(action)), id, params, to, dl]);
  const out = await signDigest(await loadShrincs(), leafOverride ? { ...file, nextLeaf: leafOverride } : file, password(), digest, leafOverride ? 1 : onchain.nextLeaf);
  // the counter is saved before the signature goes anywhere
  if (!leafOverride && broadcast) writeFileSync(keyPath(), `${JSON.stringify(out.file, null, 2)}\n`);
  return out;
};

if (command === 'status') {
  const k = await read('keyOf', [who.address]);
  console.log(JSON.stringify({ vault, wallet: who.address, registered: k.version > 0, recovery: k.recovery, nextLeaf: k.nextLeaf, leavesLeft: await read('leavesLeft', [who.address]) }, null, 2));
  if (token) console.log(JSON.stringify({ token: String(token), nftOwner: await pc.readContract({ address: ADDR.positions, abi: POSM_ABI, functionName: 'ownerOf', args: [token] }), vaultedFor: await read('ownerOfPosition', [token]), escape: await read('escapeOf', [token]) }, (_, v) => (typeof v === 'bigint' ? String(v) : v), 2));
} else if (command === 'register') {
  const file = parseKeyFile(readFileSync(keyPath(), 'utf8'));
  const hash = await send(vault, VAULT_ABI, 'registerKey', [file.commitment, getAddress(arg('recovery')), file.maxLeaves]);
  if (hash) record('registerTx', hash);
} else if (command === 'deposit') {
  console.log(`MOVES A POSITION: NFT ${token} from ${who.address} into the vault (value about ${formatUnits(await read('positionValue', [token]), 6)} USDG)`);
  await send(ADDR.positions, POSM_ABI, 'approve', [vault, token]);
  if (broadcast) { const hash = await send(vault, VAULT_ABI, 'deposit', [token]); record('depositTx', hash); }
} else if (command === 'probe-withdraw') {
  await probe('walletOnlyWithdrawTx', 'withdraw', [token, who.address, await deadline(), '0x']);
} else if (command === 'probe-cancel') {
  await probe('walletOnlyCancelTx', 'cancelEscape', [token, await deadline(), '0x']);
} else if (command === 'decrease') {
  const to = getAddress(arg('to', who.address));
  const total = await pc.readContract({ address: ADDR.positions, abi: POSM_ABI, functionName: 'getPositionLiquidity', args: [token] });
  const liquidity = (total * BigInt(arg('percent', '50'))) / 100n;
  console.log(`MOVES TOKENS: removes ${arg('percent', '50')}% of position ${token} to ${to}`);
  const dl = await deadline();
  const params = keccak256(encodeAbiParameters([{ type: 'uint128' }, { type: 'uint128' }, { type: 'uint128' }], [liquidity, 0n, 0n]));
  const { signature, leaf } = await signed('DECREASE', token, params, to, dl);
  const hash = await send(vault, VAULT_ABI, 'decrease', [token, liquidity, 0n, 0n, to, dl, signature]);
  if (hash) { record('decreaseTx', hash); record('decreaseLeaf', leaf); }
} else if (command === 'probe-reuse') {
  const k = await read('keyOf', [who.address]);
  if (k.nextLeaf < 2) throw new Error('no leaf has been spent yet');
  const dl = await deadline();
  const { signature, leaf } = await signed('COLLECT', token, ZERO32, who.address, dl, { leafOverride: k.nextLeaf - 1 });
  console.log(`signing again with the spent leaf ${leaf}`);
  await probe('spentLeafTx', 'collect', [token, who.address, dl, signature]);
} else if (command === 'collect' || command === 'withdraw') {
  const to = getAddress(arg('to', who.address));
  console.log(`MOVES ${command === 'withdraw' ? 'A POSITION' : 'TOKENS'}: ${command} of position ${token} to ${to}`);
  const dl = await deadline();
  const { signature } = await signed(command.toUpperCase(), token, ZERO32, to, dl);
  const hash = await send(vault, VAULT_ABI, command, [token, to, dl, signature]);
  if (hash) record(`${command}Tx`, hash);
} else if (command === 'start-escape') {
  const k = await read('keyOf', [who.address]);
  console.log(`starts the 72 hour way out of position ${token} to the recovery address ${k.recovery}`);
  const dl = await deadline();
  const { signature } = await signed('START_ESCAPE', token, ZERO32, k.recovery, dl);
  const hash = await send(vault, VAULT_ABI, 'startEscape', [token, dl, signature]);
  if (hash) record('escapeStartTx', hash);
} else if (command === 'finalize') {
  console.log(`MOVES A POSITION: finishes the escape of ${token} to its recovery address`);
  const hash = await send(vault, VAULT_ABI, 'finalizeEscape', [token]);
  if (hash) record('escapeFinalizeTx', hash);
} else {
  throw new Error(`unknown command ${command}`);
}
