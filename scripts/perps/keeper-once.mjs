// Runs the keeper from this machine: once, or every minute with --watch. Mainnet with --mainnet.
import { readFile } from 'node:fs/promises';
import { runKeeper } from '../../workers/perps-keeper/src/keeper.mjs';

const env = Object.fromEntries(
  (await readFile('.env', 'utf8'))
    .split(/\r?\n/)
    .filter((line) => /^[A-Z0-9_]+=/.test(line))
    .map((line) => [line.slice(0, line.indexOf('=')), line.slice(line.indexOf('=') + 1).replace(/^["']|["']$/g, '')]),
);
const mainnet = process.argv.includes('--mainnet');
const deployment = JSON.parse(await readFile(`evidence/deploy/perps-${mainnet ? 'mainnet-4663' : 'testnet-46630'}.json`, 'utf8'));
const net = mainnet ? 'MAINNET' : 'TESTNET';
let state = {};
do {
  try {
    const result = await runKeeper({ deployment, rpc: env[`RH_${net}_RPC_PRIMARY`], logRpc: env[`RH_${net}_RPC_SECONDARY`], privateKey: env.PERPS_KEEPER_PRIVATE_KEY, state });
    state = result.state;
    for (const entry of result.log) console.log(new Date().toISOString().slice(11, 19), entry.status, entry.label, entry.hash ?? '');
  } catch (error) {
    console.log(new Date().toISOString().slice(11, 19), 'retry after:', String(error.shortMessage ?? error.message).slice(0, 200));
  }
  if (!process.argv.includes('--watch')) break;
  await new Promise((done) => setTimeout(done, 60_000));
} while (true);
