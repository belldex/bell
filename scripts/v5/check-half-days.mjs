#!/usr/bin/env node
/**
 * The v5 brief asks to check that the published calendar roots hold every half day. For each stock this rebuilds the leaf live on each early-close date
 * from the root's own configuration and reports when the regular session ends. Reads files only; sends nothing.
 *
 *   node scripts/v5/check-half-days.mjs
 */
import { readFileSync } from 'node:fs';
import { buildCalendarActivation } from '../../workers/keeper-b/src/calendar-maintenance.mjs';

const HALF_DAYS = ['2026-12-24', '2027-11-26'];
let bad = 0;
for (const symbol of ['NVDA', 'ANT']) {
  const file = JSON.parse(readFileSync(`evidence/deploy/calendar-roots-${symbol}.json`, 'utf8'));
  for (const day of HALF_DAYS) {
    const nowSeconds = Math.floor(Date.parse(`${day}T16:00:00Z`) / 1000); // 11:00 ET, inside the regular session
    const config = file.roots.find((r) => nowSeconds >= r.coverageStart && nowSeconds < r.coverageEnd);
    if (!config) { bad += 1; console.log(`${symbol} ${day}: NO ROOT covers this date`); continue; }
    try {
      const a = buildCalendarActivation({ config, chainId: 4663, calendarRegistry: file.calendarRegistry, assetId: file.assetId, nowSeconds });
      const end = new Date(Number(a.current.end) * 1000).toISOString().slice(11, 16);
      const ok = Number(a.current.phase) === 2 && end === '18:00'; // 13:00 ET
      if (!ok) bad += 1;
      console.log(`${symbol} ${day}: regular session ends ${end} UTC ${ok ? '(13:00 ET, a half day)' : '(NOT a half day)'}`);
    } catch (e) { bad += 1; console.log(`${symbol} ${day}: ${String(e.message).slice(0, 120)}`); }
  }
}
process.exitCode = bad ? 1 : 0;
