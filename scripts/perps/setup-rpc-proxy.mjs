// Run once by the owner: gives the /rpc proxy its upstream from .env, then redeploys the site so it applies.
// Usage (from the repository root): node scripts/perps/setup-rpc-proxy.mjs
import { readFile } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';

const env = Object.fromEntries(
  (await readFile('.env', 'utf8'))
    .split(/\r?\n/)
    .filter((line) => /^[A-Z0-9_]+=/.test(line))
    .map((line) => [line.slice(0, line.indexOf('=')), line.slice(line.indexOf('=') + 1).replace(/^["']|["']$/g, '')]),
);
const upstream = env.RH_MAINNET_RPC_SECONDARY;
if (!upstream) throw new Error('RH_MAINNET_RPC_SECONDARY has no value in .env');

function run(command, input) {
  const result = spawnSync(command, {
    shell: true,
    input,
    stdio: [input ? 'pipe' : 'inherit', 'inherit', 'inherit'],
    env: { ...process.env, CLOUDFLARE_API_TOKEN: env.CLOUDFLARE_API_TOKEN, CLOUDFLARE_ACCOUNT_ID: env.CLOUDFLARE_ACCOUNT_ID },
  });
  if (result.status !== 0) process.exit(result.status ?? 1);
}

run('npx wrangler pages secret put PERPS_RPC_UPSTREAM --project-name bell-web', upstream);
run('gh workflow run pages-deploy.yml');
console.log('Upstream set. The site redeploys in about five minutes.');
