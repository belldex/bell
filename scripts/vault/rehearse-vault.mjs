#!/usr/bin/env node
/**
 * The whole life of a vaulted position on a fork of Robinhood Chain mainnet, with the deployed SHRINCS verifier, the real PositionManager, a real
 * pool position and real post-quantum signatures. Nothing touches mainnet. Writes evidence/vault/rehearsal.json.
 *
 *   node scripts/vault/rehearse-vault.mjs --token 7        # needs RH_MAINNET_RPC_SECONDARY (an archive RPC) and anvil
 */
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createPublicClient, createWalletClient, createTestClient, http, parseAbi, keccak256, stringToHex, encodeAbiParameters, formatUnits, getAddress } from 'viem';
import { ADDR, CAP_USDG, VAULT_ABI, POSM_ABI, artifact, loadEnv, loadShrincs, root } from './common.mjs';
import { createKeyFile, signDigest } from '../../apps/web/lib/vault/key-file.mjs';

const arg = (n, d) => { const i = process.argv.indexOf(`--${n}`); return i > 0 ? process.argv[i + 1] : d; };
const env = loadEnv();
const upstream = env.RH_MAINNET_RPC_SECONDARY || env.RH_MAINNET_RPC_PRIMARY;
const anvil = [process.env.ANVIL, path.join(os.homedir(), '.foundry/bin/anvil.exe'), path.join(os.homedir(), '.foundry/bin/anvil')].find((p) => p && existsSync(p)) ?? 'anvil';
const port = 8599;
const node = spawn(anvil, ['--fork-url', upstream, '--port', String(port), '--silent'], { stdio: 'ignore' });
const stop = async (code) => { node.kill(); await new Promise((r) => setTimeout(r, 300)); process.exit(code); };

const url = `http://127.0.0.1:${port}`;
const pc = createPublicClient({ transport: http(url) });
const test = createTestClient({ mode: 'anvil', transport: http(url) });
const wallet = createWalletClient({ transport: http(url) });
const results = [];
const note = (id, ok, detail) => { results.push({ id, ok, detail }); console.log(`${ok ? 'PASS' : 'FAIL'}  ${id}  ${detail}`); };

try {
  for (let i = 0; ; i += 1) {
    try { await pc.getBlockNumber(); break; } catch { if (i > 120) throw new Error('anvil did not start'); await new Promise((r) => setTimeout(r, 500)); }
  }
  const forkBlock = Number(await pc.getBlockNumber());
  const lib = await loadShrincs();
  const tokenId = BigInt(arg('token', '7'));
  const posm = (functionName, args) => pc.readContract({ address: ADDR.positions, abi: POSM_ABI, functionName, args });
  const lp = getAddress(await posm('ownerOf', [tokenId]));
  const recovery = getAddress('0x000000000000000000000000000000000000bEEF');
  const stranger = getAddress('0x000000000000000000000000000000000000CaFe');
  for (const a of [lp, stranger]) { await test.impersonateAccount({ address: a }); await test.setBalance({ address: a, value: 10n ** 18n }); }

  const send = async (from, address, abi, functionName, args) => {
    const hash = await wallet.writeContract({ account: from, chain: null, address, abi, functionName, args, gas: 6_000_000n });
    return pc.waitForTransactionReceipt({ hash });
  };

  const shrincsOf = await pc.readContract({ address: ADDR.verifier, abi: parseAbi(['function shrincsVerifier() view returns (address)']), functionName: 'shrincsVerifier' });
  note('verifier', shrincsOf.toLowerCase() === ADDR.shrincs, `the adapter calls the live SHRINCS verifier ${shrincsOf}`);

  const art = artifact();
  const deployHash = await wallet.deployContract({ account: stranger, chain: null, abi: art.abi, bytecode: art.bytecode.object, args: [ADDR.positions, ADDR.poolManager, ADDR.verifier, ADDR.usdg, CAP_USDG] });
  const deployed = await pc.waitForTransactionReceipt({ hash: deployHash });
  const vault = deployed.contractAddress;
  const read = (functionName, args = []) => pc.readContract({ address: vault, abi: VAULT_ABI, functionName, args });
  note('deploy', deployed.status === 'success', `vault at ${vault} on the fork, ${deployed.gasUsed} gas`);

  let file = await createKeyFile(lib, 'rehearsal password only', 64);
  const password = 'rehearsal password only';
  const deadline = async () => (await pc.getBlock()).timestamp + 3600n;
  const sign = async (action, id, params, to, dl) => {
    const digest = await read('actionDigest', [lp, keccak256(stringToHex(action)), id, params, to, dl]);
    const out = await signDigest(lib, file, password, digest, (await read('keyOf', [lp])).nextLeaf);
    file = out.file;
    return out;
  };
  const ZERO32 = `0x${'0'.repeat(64)}`;
  const ZERO = '0x0000000000000000000000000000000000000000';
  const reverts = async (from, functionName, args) => {
    try { await pc.simulateContract({ account: from, address: vault, abi: VAULT_ABI, functionName, args }); return null; }
    catch (e) { return e?.cause?.data?.errorName ?? e?.walk?.((x) => x?.data?.errorName)?.data?.errorName ?? 'revert'; }
  };

  let r = await send(lp, vault, VAULT_ABI, 'registerKey', [file.commitment, recovery, 64]);
  note('EV2', r.status === 'success', `key registered, recovery differs from the owner, ${r.gasUsed} gas`);

  const value = await read('positionValue', [tokenId]);
  await send(lp, ADDR.positions, POSM_ABI, 'approve', [vault, tokenId]);
  r = await send(lp, vault, VAULT_ABI, 'deposit', [tokenId]);
  note('EV3', r.status === 'success' && getAddress(await posm('ownerOf', [tokenId])) === getAddress(vault), `position ${tokenId} (${formatUnits(value, 6)} USDG) is held by the vault, ${r.gasUsed} gas`);

  let why = await reverts(lp, 'withdraw', [tokenId, lp, await deadline(), '0x']);
  note('EV4', why === 'InvalidPQSignature', `the wallet alone cannot withdraw: ${why}`);

  // decrease half the liquidity with both keys: the real verifier, the real PositionManager, the real pool and its hook
  const before = await posm('getPositionLiquidity', [tokenId]);
  const half = before / 2n;
  const [key] = await posm('getPoolAndPositionInfo', [tokenId]);
  let dl = await deadline();
  const params = keccak256(encodeAbiParameters([{ type: 'uint128' }, { type: 'uint128' }, { type: 'uint128' }], [half, 0n, 0n]));
  const d = await sign('DECREASE', tokenId, params, lp, dl);
  r = await send(lp, vault, VAULT_ABI, 'decrease', [tokenId, half, 0n, 0n, lp, dl, d.signature]);
  const after = await posm('getPositionLiquidity', [tokenId]);
  note('EV5', r.status === 'success' && after === before - half && (await read('keyOf', [lp])).nextLeaf === d.leaf + 1, `both keys removed half the liquidity with leaf ${d.leaf}, ${r.gasUsed} gas`);

  const trace = await pc.request({ method: 'debug_traceTransaction', params: [r.transactionHash, { tracer: 'callTracer' }] });
  const calls = [];
  const walk = (c) => { if (c.to) calls.push(c.to.toLowerCase()); (c.calls ?? []).forEach(walk); };
  walk(trace);
  const hook = key[4].toLowerCase();
  note('EV9', r.status === 'success' && !calls.includes(hook), `no call to the pool's hook ${key[4]} among ${calls.length} calls`);

  dl = await deadline();
  const used = await sign('COLLECT', tokenId, ZERO32, lp, dl);
  r = await send(lp, vault, VAULT_ABI, 'collect', [tokenId, lp, dl, used.signature]);
  // sign the next action with the leaf just spent, the way a restored old backup would
  dl = await deadline();
  const digest = await read('actionDigest', [lp, keccak256(stringToHex('COLLECT')), tokenId, ZERO32, lp, dl]);
  const reuse = await signDigest(lib, { ...file, nextLeaf: used.leaf }, password, digest, 1);
  why = await reverts(lp, 'collect', [tokenId, lp, dl, reuse.signature]);
  note('EV6', r.status === 'success' && why === 'LeafSpent', `leaf ${used.leaf} is refused the second time: ${why}`);

  dl = await deadline();
  const e = await sign('START_ESCAPE', tokenId, ZERO32, recovery, dl);
  r = await send(stranger, vault, VAULT_ABI, 'startEscape', [tokenId, dl, e.signature]);
  why = await reverts(lp, 'cancelEscape', [tokenId, await deadline(), '0x']);
  note('EV8', r.status === 'success' && why === 'InvalidPQSignature', `the wallet alone cannot cancel the escape: ${why}`);

  const early = await reverts(stranger, 'finalizeEscape', [tokenId]);
  await test.increaseTime({ seconds: 72 * 3600 });
  await test.mine({ blocks: 1 });
  r = await send(stranger, vault, VAULT_ABI, 'finalizeEscape', [tokenId]);
  note('EV7', early === 'TooEarly' && r.status === 'success' && getAddress(await posm('ownerOf', [tokenId])) === recovery, `escape refused before 72 hours (${early}), then the NFT went to the recovery address`);

  const failed = results.filter((x) => !x.ok).length;
  mkdirSync(path.join(root, 'evidence/vault'), { recursive: true });
  writeFileSync(path.join(root, 'evidence/vault/rehearsal.json'), `${JSON.stringify({
    title: 'Einstein Vault rehearsal on a fork of Robinhood Chain mainnet', note: 'A fork rehearsal, not mainnet evidence. The verifier, PositionManager, pool and signatures are real; no transaction exists on mainnet.',
    forkBlock, tokenId: Number(tokenId), ranAt: new Date().toISOString(), results,
  }, null, 2)}\n`);
  console.log(`\n${results.length - failed} passed, ${failed} failed`);
  await stop(failed ? 1 : 0);
} catch (e) {
  console.error(String(e?.shortMessage ?? e?.message ?? e).split(/\r?\n/).slice(0, 4).join(' ').replace(/https?:\/\/(?!127)\S+/g, '<url>'));
  await stop(1);
}
