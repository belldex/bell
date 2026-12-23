// The market session, read from the on-chain calendar, so it stays right when a pool is paused or waiting for its checkpoint.
import { CALENDAR_ABI, HALT_ABI, HOOK_ABI } from './abi.mjs';
import { HALT_REGISTRY, HOOK } from './addresses.mjs';
import { SESSIONS } from './bell-lens.mjs';

const HALT_PHASES = ['NONE', 'HALTED', 'RESUME_AUCTION'];

export async function readSession(client, assetId, block) {
  const calendar = await client.readContract({ address: HOOK, abi: HOOK_ABI, functionName: 'calendarRegistry', blockNumber: block.number });
  const read = (functionName) => client.readContract({ address: calendar, abi: CALENDAR_ABI, functionName, args: [assetId], blockNumber: block.number })
    .catch(() => null);
  const [current, next] = await Promise.all([read('currentInterval'), read('nextInterval')]);
  // Right after a session change the registry may not have been advanced yet; the next interval then already covers now.
  const leaf = [current, next].find((l) => l && l.assetId === assetId && l.start <= block.timestamp && block.timestamp < l.end);
  if (!leaf) return { session: 'UNKNOWN', start: null, end: null };
  return { session: SESSIONS[leaf.phase] ?? 'UNKNOWN', start: Number(leaf.start), end: Number(leaf.end) };
}

export async function readHalt(client, assetId, block) {
  const phase = await client.readContract({ address: HALT_REGISTRY, abi: HALT_ABI, functionName: 'phase', args: [assetId], blockNumber: block.number });
  return HALT_PHASES[phase] ?? 'UNKNOWN';
}
