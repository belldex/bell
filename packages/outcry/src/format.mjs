import { formatUnits, getAddress, isAddress } from 'viem';
import { OutcryError } from './errors.mjs';

export const amount = (raw, decimals) => ({ raw: String(raw), decimals, value: formatUnits(BigInt(raw), decimals) });

/** A decimal string to the token's smallest unit, with nothing rounded away. */
export function parseAmount(text, decimals, field = 'amount_in') {
  const match = /^(\d{1,30})(?:\.(\d+))?$/.exec(String(text).trim());
  if (!match) throw new OutcryError('INVALID_INPUT', `${field} must be a plain decimal number, such as "5" or "0.25".`);
  const fraction = match[2] ?? '';
  if (fraction.length > decimals) throw new OutcryError('INVALID_INPUT', `This token has ${decimals} decimals; ${field} has ${fraction.length}.`);
  const raw = BigInt(match[1] + fraction.padEnd(decimals, '0'));
  if (raw === 0n) throw new OutcryError('INVALID_INPUT', `${field} must be more than zero.`);
  if (raw >= 1n << 127n) throw new OutcryError('INVALID_INPUT', `${field} is too large.`);
  return raw;
}

export function parseAddress(value, field) {
  if (typeof value !== 'string' || !isAddress(value, { strict: false })) {
    throw new OutcryError('INVALID_INPUT', `${field} must be a 0x address.`);
  }
  return getAddress(value.toLowerCase());
}

export const bps = (pips) => Number(pips) / 100;

export const easternTime = (unix) =>
  `${new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/New_York', weekday: 'short', year: 'numeric', month: 'short', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).format(new Date(unix * 1000))} ET`;
