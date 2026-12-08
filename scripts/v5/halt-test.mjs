#!/usr/bin/env node
/**
 * The brief's test halt (V5-5): asks the halt workflow to record or lift a halt for a stock, waits for it, and checks the HaltRegistry. The signing
 * happens in GitHub Actions, where the reporter's post-quantum state lives; this needs a logged-in `gh`. A halt expires by itself after two hours.
 *
 *   node scripts/v5/halt-test.mjs halt|resume [--asset NVDA] [--broadcast]     # without --broadcast the workflow only simulates
 */
import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { createPublicClient, http, parseAbi } from 'viem';

const [action] = process.argv.slice(2);
if (!['halt', 'resume'].includes(action)) throw new Error('say halt or resume');
const arg = (n, d) => { const i = process.argv.indexOf(`--${n}`); return i > 0 ? process.argv[i + 1] : d; };
const broadcast = process.argv.includes('--broadcast');
const asset = arg('asset', 'NVDA');
const REPO = 'belldex/bell';
const env = {};
try { for (const l of readFileSync('.env', 'utf8').split(/\r?\n/)) { const m = l.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/); if (m) env[m[1]] = m[2].trim().replace(/^['"]|['"]$/g, ''); } } catch { /* CI */ }
for (const [k, v] of Object.entries(process.env)) if (v) env[k] = v;

const gh = (...args) => {
  const r = spawnSync('gh', args, { encoding: 'utf8', timeout: 300_000 });
  if (r.status !== 0) throw new Error(`gh ${args[0]} ${args[1]}: ${String(r.stderr).split('\n')[0]}`);
  return r.stdout.trim();
};
const latest = () => gh('run', 'list', '--repo', REPO, '--workflow', 'ant-halt-action.yml', '--limit', '1', '--json', 'databaseId', '-q', '.[0].databaseId');

const before = latest();
gh('workflow', 'run', 'ant-halt-action.yml', '--repo', REPO, '-f', `action=${action}`, '-f', `asset=${asset}`, '-f', `dry=${broadcast ? 'false' : 'true'}`);
let id = before;
for (let i = 0; id === before && i < 20; i += 1) { await new Promise((r) => setTimeout(r, 3000)); id = latest(); }
if (id === before) throw new Error('the workflow run did not appear');
console.log(`${action} ${asset}: https://github.com/${REPO}/actions/runs/${id}`);
gh('run', 'watch', id, '--repo', REPO, '--exit-status');

if (!broadcast) { console.log('simulated in the workflow: nothing sent'); process.exit(0); }
const rpc = env.RH_MAINNET_RPC_SECONDARY || env.RH_MAINNET_RPC_PRIMARY;
const pc = createPublicClient({ transport: http(rpc) });
const deploy = JSON.parse(readFileSync('evidence/v5/deploy.json', 'utf8'));
const { haltRegistry, assetId } = deploy.auctions[asset].config;
const phase = await pc.readContract({ address: haltRegistry, abi: parseAbi(['function phase(bytes32) view returns (uint8)']), functionName: 'phase', args: [assetId] });
const names = ['NORMAL', 'HALTED', 'RESUME_AUCTION'];
console.log(`${asset} is now ${names[phase]}`);
if ((action === 'halt') !== (phase === 1)) throw new Error(`the ${action} did not take effect`);
