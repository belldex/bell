# Aggregator outreach: 0x and 1inch

**Status: sent on 13 December 2026, no reply yet.** (0x through its v4 hook request form, 1inch by email.) These pools are on BELL's own PoolManager, so neither aggregator can route to them without adding it as a source.

Channels: 0x custom v4 hook request form (https://docs.0x.org/liquidity-integration/liquidity-integrations); 1inch partner/developer support.

## Message

Subject: BELL POOLS on Robinhood Chain: a pre-trade Lens for market-hours v4 hooks

Hello,

BELL runs stock-token pools on Robinhood Chain (4663) with Uniswap v4 hooks whose fee and flow limits follow US market hours. We would like to ask whether you would consider them as a liquidity source.

- One Lens quotes every listed pool and says in advance when a swap would be refused, and why: 0xd9903a30447aab0a1c5fbdaffeb2568d98a42456 (Sourcify exact match)
- SDK and notes: https://bellstocks.tech/integrate
- Fork test: 1,000 Lens quotes compared with the same swaps executed, all matching

What you should know first:

- The pools are on a PoolManager BELL deployed, 0x8b26FEfa276860592D45114Cb30B335DdDd87B56, not the canonical one.
- Liquidity is very small today: only the NVDA/USDG pool has any at the current price.
- Each trade has a size limit, the fee is higher outside regular hours, and a pool can hold swaps until refreshState() is called after a session change.
- The contracts are not audited.

Is a separate PoolManager something you would integrate? If not, we would like to know that too.
