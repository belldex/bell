// Run once by the owner: hands the deployed mainnet keeper its three secrets from .env, then wakes it.
// Usage (from the repository root): node scripts/perps/setup-mainnet-keeper.mjs
import { readFile } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';

const env = Object.fromEntries(
  (await readFile('.env', 'utf8'))
    .split(/\r?\n/)
    .filter((line) => /^[A-Z0-9_]+=/.test(line))
    .map((line) => [line.slice(0, line.indexOf('=')), line.slice(line.indexOf('=') + 1).replace(/^["']|["']$/g, '')]),
);
const secrets = {
  RPC_URL: env.RH_MAINNET_RPC_PRIMARY,
  LOG_RPC_URL: env.RH_MAINNET_RPC_SECONDARY,
  PERPS_KEEPER_PRIVATE_KEY: env.PERPS_KEEPER_PRIVATE_KEY,
};
for (const [name, value] of Object.entries(secrets)) if (!value) throw new Error(`${name} has no value in .env`);

const result = spawnSync('npx wrangler secret bulk -c wrangler.mainnet.jsonc', {
  cwd: 'workers/perps-keeper',
  shell: true,
  input: JSON.stringify(secrets),
  encoding: 'utf8',
  env: { ...process.env, CLOUDFLARE_API_TOKEN: env.CLOUDFLARE_API_TOKEN, CLOUDFLARE_ACCOUNT_ID: env.CLOUDFLARE_ACCOUNT_ID },
});
console.log(result.stdout, result.stderr);
if (result.status !== 0) process.exit(result.status ?? 1);
console.log('Secrets set. Open the keeper URL once (printed by the deploy) to start it.');
