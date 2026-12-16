#!/usr/bin/env node
/**
 * Checks that every source file named by every v7 artifact's metadata still hashes to the value the metadata recorded, and
 * (with --strict) that none of them has CRLF line endings. A CRLF checkout changes the metadata hash and so the bytecode:
 * a release build and deploy must come from an LF checkout (the CI runner), never a Windows working copy.
 *
 *   node scripts/check-sources.mjs [--strict] [--freeze]
 * --freeze writes deployments/v7/frozen-sources.json (hash of every imported source); without it, an existing file is compared.
 */
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { CONTRACT_NAMES, FROZEN, artifact, metadataOf, sourceReport } from './lib.mjs';

const strict = process.argv.includes('--strict');
const freeze = process.argv.includes('--freeze');
const problems = [];
const frozen = {};
for (const name of CONTRACT_NAMES) {
  for (const s of sourceReport(metadataOf(artifact(name)))) {
    if (s.missing) { problems.push(`${name}: source ${s.key} is missing`); continue; }
    if (s.hash !== s.expected) problems.push(`${name}: ${s.key} no longer hashes to its recorded value (edited since the build)`);
    if (strict && s.crlf && !s.normalised) problems.push(`${name}: ${s.key} has CRLF line endings that the recorded hash does not account for`);
    if (s.key in frozen && frozen[s.key] !== s.expected) {
      problems.push(`${name}: ${s.key} hash conflicts across artifacts`);
    }
    frozen[s.key] = s.expected;
  }
}
if (freeze) {
  writeFileSync(FROZEN, `${JSON.stringify(Object.fromEntries(Object.entries(frozen).sort()), null, 2)}\n`);
  console.log(`froze ${Object.keys(frozen).length} sources to ${FROZEN}`);
} else if (existsSync(FROZEN)) {
  const want = JSON.parse(readFileSync(FROZEN, 'utf8'));
  for (const [k, h] of Object.entries(frozen)) if (want[k] !== h) problems.push(`frozen source changed or new: ${k}`);
  for (const k of Object.keys(want)) if (!(k in frozen)) problems.push(`frozen source no longer imported: ${k}`);
}
if (problems.length) {
  console.error(problems.join('\n'));
  process.exit(1);
}
console.log(`ok: ${Object.keys(frozen).length} sources reproduce their recorded hashes`);
