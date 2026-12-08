#!/usr/bin/env node
/**
 * Gives the Cloudflare Closing Bell runner its three secrets from the local .env: the RPC address, the deployer key and the buyer test key. The values
 * go straight to Cloudflare through wrangler's input and are never printed or written to a file. Running this is what switches the runner on; it acts
 * only on the dates in workers/keeper-b/wrangler.close.jsonc.
 *
 *   node scripts/ops/set-close-secrets.mjs            # set them
 *   node scripts/ops/set-close-secrets.mjs --off      # remove them, so the runner does nothing again
 */
import { existsSync, readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(fileURLToPath(new URL('../../', import.meta.url)));
const envFile = [path.join(root, '.env'), path.resolve(root, '../../../.env')].find((p) => existsSync(p));
const cwd = path.join(root, 'workers/keeper-b');
const wrangler = (args, input) => spawnSync(`npx --no-install wrangler ${args} -c wrangler.close.jsonc`, { cwd, input, shell: true, encoding: 'utf8', timeout: 180_000 });

if (process.argv.includes('--off')) {
  for (const name of ['RPC_URL', 'DEPLOYER_KEY', 'BUYER_KEY']) {
    const r = wrangler(`secret delete ${name}`, 'y\n');
    console.log(`${name}: ${r.status === 0 ? 'removed' : 'not removed'}`);
  }
  process.exit(0);
}
if (!envFile) throw new Error('no .env found');
const env = {};
for (const l of readFileSync(envFile, 'utf8').split(/\r?\n/)) {
  const m = l.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/);
  if (m) env[m[1]] = m[2].trim().replace(/^['"]|['"]$/g, '');
}
const secrets = { RPC_URL: env.RH_MAINNET_RPC_SECONDARY || env.RH_MAINNET_RPC_PRIMARY, DEPLOYER_KEY: env.RH_MAINNET_DEPLOYER_PRIVATE_KEY, BUYER_KEY: env.SPECIALIST_2_PRIVATE_KEY };
const missing = Object.entries(secrets).filter(([, v]) => !v).map(([k]) => k);
if (missing.length) throw new Error(`missing in .env: ${missing.join(', ')}`);
const r = wrangler('secret bulk', JSON.stringify(secrets));
console.log(r.status === 0 ? 'done: the runner has its secrets and will act on its dates' : `failed:\n${String(r.stderr || r.stdout).split('\n').slice(-6).join('\n')}`);
process.exit(r.status === 0 ? 0 : 1);
