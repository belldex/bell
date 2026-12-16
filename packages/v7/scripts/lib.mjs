import { readFileSync, existsSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { keccak256, toBytes } from 'viem';

export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
export const CONTRACTS = resolve(ROOT, 'contracts');
export const OUT = resolve(CONTRACTS, 'out-v7');
export const MANIFEST = resolve(ROOT, 'deployments/v7/mainnet-4663.json');
export const FROZEN = resolve(ROOT, 'deployments/v7/frozen-sources.json');

/** Contracts the v7 stack deploys (artifact name = contract name). Per-pool auctions are added from the registry at verify time. */
export const CONTRACT_NAMES = [
  'BellSharedHook', 'BellSharedFactory', 'BellSharedValidator', 'BellSharedRouter', 'BellSharedLens',
  'BellSharedAuctionRegistry', 'BellSharedAuctionModule', 'BellSharedOpeningAuction',
  'BellPolicyOracleV3', 'BellPolicyDependencyReader', 'BellModeEvaluator',
];

/** The runtime limit is 24,576 bytes (EIP-170); the project gate is 24,000, measured with the metadata included. */
export const SIZE_GATE = 24_000;

export function artifact(name) {
  const p = resolve(OUT, `${name}.sol`, `${name}.json`);
  if (!existsSync(p)) throw new Error(`missing artifact ${p}; run the v7 build first`);
  return JSON.parse(readFileSync(p, 'utf8'));
}

export const metadataOf = (a) => JSON.parse(a.rawMetadata);
export const runtimeSize = (a) => (a.deployedBytecode.object.length - 2) / 2;
export const hashText = (t) => keccak256(toBytes(t));

/** Source files named by a metadata, read from the working tree under contracts/. Returns [{key, path, hash, expected, crlf}] */
export function sourceReport(meta) {
  return Object.entries(meta.sources).map(([key, info]) => {
    const path = resolve(CONTRACTS, key);
    if (!existsSync(path)) return { key, path, missing: true, expected: info.keccak256 };
    const raw = readFileSync(path, 'utf8');
    const lf = raw.replace(/\r\n/g, '\n');
    // solc records the hash of the LF-normalised text, so a CRLF working copy still reproduces it (checked on this repo).
    const hash = [hashText(raw), hashText(lf)].find((h) => h === info.keccak256) ?? hashText(lf);
    return { key, path, hash, expected: info.keccak256, crlf: raw.includes('\r\n'), normalised: hashText(raw) !== info.keccak256 && hashText(lf) === info.keccak256 };
  });
}
