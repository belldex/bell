import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { CLAIMS } from '../../../scripts/vault/verify-vault.mjs';
import { createKeyFile, parseKeyFile, signDigest } from '../lib/vault/key-file.mjs';

const read = async (path) => (await readFile(new URL(path, import.meta.url), 'utf8')).replace(/\r\n/g, '\n');
const lib = await import('../node_modules/@quip.network/hashsigs-wasm/dist/profiles/256s-keccak/index.js');
const proof = JSON.parse(await read('../../../evidence/vault/proof.json'));

test('the page reads an exact copy of the vault proof', async () => {
  assert.equal(await read('../components/vault/vault-proof.json'), await read('../../../evidence/vault/proof.json'));
});

test('the proof lists the nine claims of the brief, in order', () => {
  const ids = ['EV1', 'EV2', 'EV3', 'EV4', 'EV5', 'EV6', 'EV7', 'EV8', 'EV9'];
  assert.deepEqual(proof.claims.map((c) => c.id), ids);
  assert.deepEqual(CLAIMS.map((c) => c.id), ids);
  assert.deepEqual(Object.keys(proof.replay), ids);
  for (const r of Object.values(proof.replay)) assert.ok(['PASS', 'PARTIAL', 'PENDING', 'FAIL'].includes(r.verdict));
});

test('a key file signs once per leaf and never goes backwards', async () => {
  const password = 'a long test password';
  const file = await createKeyFile(lib, password, 32);
  assert.equal(file.nextLeaf, 1);
  assert.ok(!JSON.stringify(file).includes(password));
  const digest = `0x${'11'.repeat(32)}`;
  const first = await signDigest(lib, file, password, digest, 1);
  assert.equal(first.leaf, 1);
  assert.equal(first.file.nextLeaf, 2);
  const ahead = await signDigest(lib, file, password, digest, 7); // the chain is further than an old backup
  assert.equal(ahead.leaf, 7);
  assert.equal(parseKeyFile(JSON.stringify(ahead.file)).nextLeaf, 8);
  await assert.rejects(() => signDigest(lib, file, 'the wrong password!!', digest, 1), /Wrong password/);
  await assert.rejects(() => signDigest(lib, { ...file, nextLeaf: 33 }, password, digest, 1), /no signatures left/);
  await assert.rejects(() => createKeyFile(lib, 'short', 32), /12 characters/);
});

test('the page states the limits and claims no audit', async () => {
  const page = await read('../components/vault/vault-panel.tsx');
  assert.match(page, /Not independently audited/);
  assert.match(page, /If you lose both keys the position is lost/);
  assert.match(page, /5,000 USDG/);
  assert.match(page, /No practical attack on ECDSA has been demonstrated/);
  assert.doesNotMatch(page, /quantum[- ]proof|fully audited|guarantee|risk-free/i);
});

test('the browser keeps the counter before it hands out a signature', async () => {
  const browser = await read('../lib/vault/browser.ts');
  const signing = browser.slice(browser.indexOf('export async function signWithKey'));
  assert.ok(signing.indexOf('localStorage.setItem') < signing.indexOf('return out'));
  assert.ok(signing.indexOf('downloadKeyFile') < signing.indexOf('return out'));
  assert.doesNotMatch(browser, /fetch\(|XMLHttpRequest|sendBeacon/);
});

test('the mainnet scripts send nothing unless told to', async () => {
  for (const name of ['deploy-vault', 'vault-ops']) {
    const text = await read(`../../../scripts/vault/${name}.mjs`);
    assert.match(text, /process\.argv\.includes\('--broadcast'\)/);
  }
});
