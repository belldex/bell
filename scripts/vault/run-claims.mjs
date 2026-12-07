#!/usr/bin/env node
/**
 * Runs the mainnet claims of the Einstein Vault with one team position, in one go: EV2 to EV6, EV8, EV9 and the start of EV7. The escape finishes 72 hours
 * later with `vault-ops.mjs finalize`. Value only ever goes to the deployer (decrease, collect, recovery); the NFT goes back to its owner in between.
 *
 *   node scripts/vault/run-claims.mjs --plan                 # checks and prints the steps, sends nothing
 *   node scripts/vault/run-claims.mjs --broadcast --fund     # runs them; --fund sends the owner wallet gas from the deployer
 *
 * Options: --token 7 --key LP_TEST_PRIVATE_KEY --from <step number, to resume>
 * The team key file and its password are made once in ~/.bell-vault (or VAULT_KEY_DIR), outside the repository.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import { createPublicClient, createWalletClient, http, fallback, formatEther, parseEther, formatUnits } from 'viem';
import { ADDR, VAULT_ABI, POSM_ABI, account, loadEnv } from './common.mjs';

const arg = (n, d) => { const i = process.argv.indexOf(`--${n}`); return i > 0 ? process.argv[i + 1] : d; };
const broadcast = process.argv.includes('--broadcast');
if (!broadcast && !process.argv.includes('--plan')) throw new Error('say --plan or --broadcast');
const env = loadEnv();
const rpc = env.RH_MAINNET_RPC_SECONDARY || env.RH_MAINNET_RPC_PRIMARY;
const transport = fallback([...new Set([rpc, env.RH_MAINNET_RPC_PRIMARY].filter(Boolean))].map((url) => http(url)));
const pc = createPublicClient({ transport });
// errors from the RPC library carry the endpoint address, which holds an API key: print the first lines only, without it
const fail = (e) => { console.error(String(e?.details ?? e?.shortMessage ?? e?.message ?? e).split(/\r?\n/)[0].replace(/https?:\/\/\S+/g, '<url>')); process.exit(1); };
process.on('uncaughtException', fail);
process.on('unhandledRejection', fail);
const KEY = arg('key', 'LP_TEST_PRIVATE_KEY');
const owner = account(env, KEY);
const deployer = account(env, 'RH_MAINNET_DEPLOYER_PRIVATE_KEY');
const token = arg('token', '7');
const from = Number(arg('from', '1'));
const deploy = JSON.parse(readFileSync('evidence/vault/deploy.json', 'utf8'));
const dir = env.VAULT_KEY_DIR || path.join(os.homedir(), '.bell-vault');
const keyFile = path.join(dir, 'team-key.json');
const passwordFile = path.join(dir, 'team-key.password');
const GAS_WANTED = parseEther('0.00018');

const quit = async (code) => { await new Promise((r) => setTimeout(r, 200)); process.exit(code); };
const [balance, holder] = await Promise.all([pc.getBalance({ address: owner.address }), pc.readContract({ address: ADDR.positions, abi: POSM_ABI, functionName: 'ownerOf', args: [BigInt(token)] })]);
const registered = (await pc.readContract({ address: deploy.contract, abi: VAULT_ABI, functionName: 'keyOf', args: [owner.address] })).version > 0;
const value = await pc.readContract({ address: deploy.contract, abi: VAULT_ABI, functionName: 'positionValue', args: [BigInt(token)] });
console.log(`vault ${deploy.contract}\nowner ${owner.address} holds ${formatEther(balance)} ETH\nposition ${token} (about ${formatUnits(value, 6)} USDG), value only to ${deployer.address}`);
const problems = [];
if (from === 1 && holder.toLowerCase() !== owner.address.toLowerCase()) problems.push(`position ${token} is owned by ${holder}, not by ${owner.address}`);
if (from === 1 && registered) problems.push('this wallet already has a key in the vault: resume with --from <step>');
if (from === 1 && !existsSync(keyFile) === false && !existsSync(passwordFile)) problems.push(`${keyFile} exists without its password file`);
if (balance < GAS_WANTED && !process.argv.includes('--fund')) problems.push(`the owner needs about ${formatEther(GAS_WANTED)} ETH for gas (add --fund)`);
if (problems.length) { console.error(`NOT READY:\n- ${problems.join('\n- ')}`); await quit(1); }

const common = ['--key', KEY, '--token', token];
const withKey = [...common, '--file', keyFile];
const steps = [
  ['register the key, recovery = deployer (EV2)', ['register', ...withKey, '--recovery', deployer.address]],
  ['deposit the position (EV3)', ['deposit', ...common]],
  ['withdraw with the wallet alone, must revert (EV4)', ['probe-withdraw', ...common]],
  ['remove a quarter with both keys (EV5, EV9)', ['decrease', ...withKey, '--percent', '25', '--to', deployer.address]],
  ['collect fees with both keys', ['collect', ...withKey, '--to', deployer.address]],
  ['reuse a spent leaf, must revert (EV6)', ['probe-reuse', ...withKey]],
  ['withdraw the NFT with both keys, back to its owner', ['withdraw', ...withKey]],
  ['deposit it again for the escape', ['deposit', ...common]],
  ['start the escape with the SHRINCS key (EV7, finishes in 72 hours)', ['start-escape', ...withKey]],
  ['cancel with the wallet alone, must revert (EV8)', ['probe-cancel', ...common]],
];

if (!broadcast) {
  if (balance < GAS_WANTED) console.log(`MOVES ETH: ${formatEther(GAS_WANTED - balance)} from the deployer to the owner, for gas`);
  console.log('\nPLAN (nothing is sent):');
  steps.forEach(([label], i) => console.log(`  ${i + 1}. ${label}`));
  await quit(0);
}

mkdirSync(dir, { recursive: true });
if (!existsSync(passwordFile)) writeFileSync(passwordFile, randomBytes(24).toString('base64url'), { flag: 'wx', mode: 0o600 });
const childEnv = { ...process.env, ...env, VAULT_KEY_PASSWORD: readFileSync(passwordFile, 'utf8').trim() };
const run = (args) => {
  const r = spawnSync(process.execPath, ['scripts/vault/vault-ops.mjs', ...args], { encoding: 'utf8', env: childEnv, timeout: 240_000 });
  console.log(`${r.stdout ?? ''}${r.stderr ?? ''}`.trim().split('\n').slice(-4).join('\n'));
  return r.status === 0;
};
if (!existsSync(keyFile) && !run(['keygen', '--file', keyFile, '--leaves', '256'])) await quit(1);

if (balance < GAS_WANTED) {
  const send = GAS_WANTED - balance;
  console.log(`MOVES ETH: ${formatEther(send)} from the deployer to ${owner.address}`);
  const wallet = createWalletClient({ account: deployer, transport });
  const nonce = await pc.getTransactionCount({ address: deployer.address, blockTag: 'pending' });
  let hash;
  for (let attempt = 1; !hash; attempt += 1) {
    try { hash = await wallet.sendTransaction({ to: owner.address, value: send, nonce, chain: null }); } // same nonce: it can only land once
    catch (e) { if (attempt >= 4) throw e; console.log('the RPC refused it, trying again'); await new Promise((r) => setTimeout(r, 2500)); }
  }
  await pc.waitForTransactionReceipt({ hash });
  console.log(`gas sent: ${hash}`);
}

for (let i = from - 1; i < steps.length; i += 1) {
  const [label, args] = steps[i];
  console.log(`\n[${i + 1}/${steps.length}] ${label}`);
  if (!run([...args, '--broadcast'])) {
    console.error(`\nstopped at step ${i + 1}. Nothing after it was sent. Resume with: --from ${i + 1}`);
    await quit(1);
  }
}

const v = spawnSync(process.execPath, ['scripts/vault/verify-vault.mjs', '--rpc', rpc, '--write'], { encoding: 'utf8', env: childEnv, timeout: 240_000 });
console.log(`\n${`${v.stdout ?? ''}${v.stderr ?? ''}`.trim().split('\n').slice(-12).join('\n')}`);
console.log(`\nDONE. The key file and password are in ${dir}: keep them. After 72 hours, finish the escape:\n  node --env-file=..\\..\\..\\.env scripts/vault/vault-ops.mjs finalize --token ${token} --key ${KEY} --broadcast`);
await quit(0);
