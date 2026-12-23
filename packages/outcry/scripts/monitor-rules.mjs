/**
 * Why a pool that refuses swaps is a fault, or null when the refusal is expected: the market is closed, trading is halted on purpose, or the opening
 * auction holds the pool. `pool` is one entry of outcry_session.
 */
export function refusalFault(pool) {
  if (pool.swaps_accepted !== false) return null;
  if (pool.session === 'CLOSED' || pool.halt !== 'NONE') return null;
  if (pool.opening_auction_collecting_orders || pool.blocked_reason?.name === 'AuctionActive') return null;
  const why = pool.session === 'UNKNOWN' ? 'the on-chain calendar has no active interval' : pool.blocked_reason?.name ?? 'no reason given';
  return `${pool.pair} refuses swaps in the ${pool.session} session: ${why}`;
}
