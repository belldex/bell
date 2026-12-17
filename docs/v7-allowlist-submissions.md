# BELL v7.1 Allowlisting & Aggregator Submission Pack

All contracts deployed on **Robinhood Chain Mainnet (`4663`)** on **16 Dec 2026**, **10/10 Sourcify `exact_match`** ([deployments/v7/mainnet-4663.json](../deployments/v7/mainnet-4663.json)).

**First Official Pool Live (17 Dec 2026):**
- **Pair:** `USDG / NVDA` (`±3%`, tick `227520..228120`)
- **`poolId`:** `0x9d13e95307b27c65bb33224ae33e66e773a8d25dfe367e6926a6ac13ee62b69f`
- **`createAndSeed` tx:** [`0xbf6b4bfa...d5f4af`](https://robinhoodchain.blockscout.com/tx/0xbf6b4bfa8fd6c8a0fa37eee3b86040bfcb08e374a3be410b05e36f0f61d5f4af) (block `140,142,143`, `99.999990 USDG` + `0.782712 NVDA`, NFT `#4519327`)
- **`BellSharedLens.register` tx:** [`0x8ae5d1d0...32147`](https://robinhoodchain.blockscout.com/tx/0x8ae5d1d06d2b5e192f95e6300c5477d4e5fbb9e96cfebe693c3aabb8e7f32147) (block `140,142,147`)
- **First live swap tx (`0.50 USDG -> 0.003894 NVDA`):** [`0xd012111b...434e300`](https://robinhoodchain.blockscout.com/tx/0xd012111b286ed448d98241183fe4cc4fc21b2139d3d98a8d52f6e5281434e300) (block `140,148,516`)
- **Verified 1% depth:** `$33.50 USDG` buy / `$33.84 USDG` sell (`evidence/integrations/depth.json`, block `140,143,598`)

## Core v7.1 Addresses

| Contract | Address | Source |
|---|---|---|
| Canonical Uniswap v4 `PoolManager` | `0x8366a39CC670B4001A1121B8F6A443A643e40951` | Uniswap canonical |
| Canonical `PositionManager` | `0x58daec3116aae6D93017bAAea7749052E8a04fA7` | Uniswap canonical |
| Canonical `StateView` | `0xf3334192d15450cdd385c8b70e03f9a6bd9e673b` | Uniswap canonical |
| `BellSharedHook` (shared, bit mask `0x2cc0`) | `0xD43DaE57533E3623bE30eBe4B5806C3BB8d5eCC0` | [Sourcify exact_match](https://sourcify.dev/server/v2/contract/4663/0xD43DaE57533E3623bE30eBe4B5806C3BB8d5eCC0?fields=all) |
| `BellSharedFactory` | `0x1564ebA555b7a55FFd9A475bdB609fCf21065C84` | [Sourcify exact_match](https://sourcify.dev/server/v2/contract/4663/0x1564ebA555b7a55FFd9A475bdB609fCf21065C84?fields=all) |
| `BellSharedRouter` | `0x388Ca6BCd0CDe4239CD8b9781ba468B1Ced7ABD5` | [Sourcify exact_match](https://sourcify.dev/server/v2/contract/4663/0x388Ca6BCd0CDe4239CD8b9781ba468B1Ced7ABD5?fields=all) |
| `BellSharedLens` | `0x9917d5E200c71Aa979717CB7B4A2B916BCE0d853` | [Sourcify exact_match](https://sourcify.dev/server/v2/contract/4663/0x9917d5E200c71Aa979717CB7B4A2B916BCE0d853?fields=all) |

---

## 1. Uniswap Hooklist (GitHub) — Submitted

- **Status:** Submitted 17 Dec 2026 via [Uniswap/hooklist#12420](https://github.com/Uniswap/hooklist/issues/12420).
- **Hook:** `0xD43DaE57533E3623bE30eBe4B5806C3BB8d5eCC0` (`BellSharedHook`, chain `robinhood` / `4663`).
- **Legacy PRs still open:** [#12388](https://github.com/Uniswap/hooklist/pull/12388) (ANT) & [#12389](https://github.com/Uniswap/hooklist/pull/12389) (NVDA) on legacy `PoolManager` `0x8b26…7B56`.

---

## 2. Uniswap Labs Routing Allowlisting Form — Ready Copy-Paste

Submit now at https://developers.uniswap.org/hook-allowlist (live `NVDA/USDG` v7.1 pool is active on canonical Uniswap v4):

- **Chain:** Robinhood Chain (`4663`)
- **Hook Address:** `0xD43DaE57533E3623bE30eBe4B5806C3BB8d5eCC0`
- **Sample Live Pool ID (`NVDA/USDG`):** `0x9d13e95307b27c65bb33224ae33e66e773a8d25dfe367e6926a6ac13ee62b69f`
- **PoolManager:** Canonical Uniswap v4 `0x8366a39CC670B4001A1121B8F6A443A643e40951`
- **Hook Permission Flags (`0x2cc0`):** `beforeInitialize`, `beforeAddLiquidity`, `afterAddLiquidity`, `beforeSwap`, `afterSwap`. **No** `beforeRemoveLiquidity`, `afterRemoveLiquidity`, `beforeSwapReturnsDelta`, `afterSwapReturnsDelta`, or donate callbacks.
- **Upgradeable / Proxy?** No. Immutable contract, no owner, no admin fee switch, no proxy.
- **Requires custom `hookData` for swaps?** No — standard empty (`0x`) `hookData` works on standard routers (`UniversalRouter`, `PoolSwapTest`, `BellSharedRouter`).
- **Dynamic fee behavior:** LP fee follows US stock market sessions (`0.05%` during Regular US market hours, `0.30%` Pre/Post, `0.50%` Overnight, `1.00%` Closed/fallback). Does not bypass or alter AMM protocol fees.
- **Swap refusal conditions (deterministic & queryable via `BellSharedLens` `0x9917d5E200c71Aa979717CB7B4A2B916BCE0d853`):**
  1. Opening auction window active (`AuctionActive`),
  2. Market halt or stale session (`PolicyBlocked`),
  3. Per-trade / rolling-window gross cap exceeded (`TradeCapExceeded` / `WindowCapExceeded`) — caps scale automatically with 24-hour seasoned active liquidity (`1%` price-move depth per trade).
- **Verified source:** 10/10 Sourcify `exact_match` (manifest in `deployments/v7/mainnet-4663.json`).
- **Audit status (honest):** Not independently audited by a third-party firm; full unit, isolation-invariant, fuzz, differential, and mainnet-fork test suites are public at `https://github.com/belldex/bell`.
- **Single-hook coverage question:** One `BellSharedHook` serves all BELL v7.1 pools on canonical `PoolManager` with strict per-pool storage isolation — does one allowlisting cover all pools sharing this hook address?

---

## 3. 0x Follow-up (Ticket `#10609`) — Ready Copy-Paste

Send now as a follow-up on 0x ticket `#10609`:

> Hi 0x team, following up on ticket #10609 for BELL tokenized stock pools on Robinhood Chain (4663).
>
> We have deployed **BELL v7.1** directly on the **canonical Uniswap v4 `PoolManager`** (`0x8366a39CC670B4001A1121B8F6A443A643e40951`) behind **one shared hook** (`BellSharedHook` `0xD43DaE57533E3623bE30eBe4B5806C3BB8d5eCC0`, Sourcify exact match, zero remove-liquidity callbacks, standard empty `hookData` swaps, and 24-hour dynamic depth-scaled flow caps).
>
> The first live v7.1 pool (`NVDA/USDG`) is active with concentrated `±3%` liquidity:
> - Pool ID: `0x9d13e95307b27c65bb33224ae33e66e773a8d25dfe367e6926a6ac13ee62b69f`
> - Create & seed tx: `https://robinhoodchain.blockscout.com/tx/0xbf6b4bfa8fd6c8a0fa37eee3b86040bfcb08e374a3be410b05e36f0f61d5f4af`
> - Live swap tx: `https://robinhoodchain.blockscout.com/tx/0xd012111b286ed448d98241183fe4cc4fc21b2139d3d98a8d52f6e5281434e300`
> - Read-only preflight / quote Lens (`quoteExactIn`, `listPools`, `maxIn`): `0x9917d5E200c71Aa979717CB7B4A2B916BCE0d853`
> - SDK, refusal selectors, daily depth & 30d volume: `https://bellstocks.tech/integrate`
> - DefiLlama listing: `https://defillama.com/protocol/bell-pools`
> - Audit status: not independently audited.
>
> Let us know if you need anything else for custom hook review on Robinhood Chain.

---

## 4. 1inch (`bd@1inch.com`) — Hold Until Depth & Organic Volume Grow

Per Bruno's replies (14 Dec & 16 Dec 2026):
- Technical review needs nothing further from BELL (1inch reviews each hook on-chain; 1 shared hook `0xD43D…eCC0` covers all v7.1 pools).
- **Do NOT email `bd@1inch.com` yet** until `NVDA/USDG` v7.1 reaches meaningful depth (Stage 1 `500+ USDG` per 1% move with sustained outside volume, ideally Stage 2 `2,500 USDG` per 1% move) and beats competing routes on execution price during US Regular hours (`0.05%` fee).

---

## 5. DefiLlama Adapters Status

- **TVL Adapter (`DefiLlama/DefiLlama-Adapters`):** **PR #22751 OPEN** (17 Dec 2026) — https://github.com/DefiLlama/DefiLlama-Adapters/pull/22751 (adds `BellSharedFactory` `0x1564…5C84` on canonical `PoolManager` `0x8366…0951` + `StateView` `0xf333…673b` with `doublecounted: true`).
- **Fees Adapter (`DefiLlama/dimension-adapters`):** **PR #11921 OPEN** (code updated on branch `add-bell-pools` to index `BellSharedFactory` + canonical `PoolManager` swaps; **do NOT ping `@bheluga` yet** until several days of sustained outside-wallet trading volume accumulate on v7.1).
