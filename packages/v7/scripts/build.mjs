#!/usr/bin/env node
/**
 * Builds the v7 stack with the v7 Foundry profile (ipfs metadata, cbor, optimizer runs 1, via-IR, cancun) and checks the
 * result: runtime size with metadata under the gate, 53-byte metadata tail present, profile settings in the metadata, no
 * library to link. Writes deployments/v7/build.json (bytecode hashes) for the deploy and verify steps.
 *
 *   node scripts/build.mjs [--no-build]      # --no-build checks the artifacts already in contracts/out-v7
 * Set FORGE to the forge binary if it is not on PATH.
 */
import { execFileSync } from 'node:child_process';
import { writeFileSync, mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { keccak256 } from 'viem';
import { CONTRACTS, ROOT, CONTRACT_NAMES, SIZE_GATE, artifact, metadataOf, runtimeSize } from './lib.mjs';

if (!process.argv.includes('--no-build')) {
  execFileSync(process.env.FORGE || 'forge', ['build', '--root', CONTRACTS, '--force'], {
    stdio: 'inherit', env: { ...process.env, FOUNDRY_PROFILE: 'v7' },
  });
}
const out = {};
const problems = [];
for (const name of CONTRACT_NAMES) {
  const a = artifact(name);
  const m = metadataOf(a);
  const size = runtimeSize(a);
  const s = m.settings;
  if (size > SIZE_GATE) problems.push(`${name}: runtime ${size} bytes exceeds the ${SIZE_GATE}-byte gate`);
  if (!a.deployedBytecode.object.endsWith('0033') || !a.deployedBytecode.object.slice(-106).startsWith('a264697066735822')) problems.push(`${name}: no CBOR/ipfs metadata tail`);
  if (Object.keys(s.libraries ?? {}).length) problems.push(`${name}: needs library linking`);
  if (s.optimizer?.runs !== 1 || s.viaIR !== true || s.evmVersion !== 'cancun' || s.metadata?.bytecodeHash !== 'ipfs') problems.push(`${name}: settings differ from the v7 profile`);
  if (!m.compiler.version.startsWith('0.8.26')) problems.push(`${name}: solc ${m.compiler.version}`);
  out[name] = { runtimeBytes: size, runtimeHash: keccak256(a.deployedBytecode.object), creationHash: keccak256(a.bytecode.object), solc: m.compiler.version };
}
mkdirSync(resolve(ROOT, 'deployments/v7'), { recursive: true });
writeFileSync(resolve(ROOT, 'deployments/v7/build.json'), `${JSON.stringify(out, null, 2)}\n`);
if (problems.length) { console.error(problems.join('\n')); process.exit(1); }
console.log(Object.entries(out).map(([n, v]) => `${n.padEnd(28)} ${String(v.runtimeBytes).padStart(6)} bytes`).join('\n'));
