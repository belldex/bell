# BELL v7.1 Allowlisting & Aggregator Submission Pack

All contracts deployed on **Robinhood Chain Mainnet (`4663`)** on **16 Dec 2026**, **10/10 Sourcify `exact_match`** ([deployments/v7/mainnet-4663.json](../deployments/v7/mainnet-4663.json)).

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

Submit once the first `NVDA/USDG` pool on v7.1 is live with initial depth:

- **Chain:** Robinhood Chain (`4663`)
- **Hook Address:** `0xD43DaE57533E3623bE30eBe4B5806C3BB8d5eCC0`
- **PoolManager:** Canonical Uniswap v4 `0x8366a39CC670B4001A1121B8F6A443A643e40951`
- **Hook Permission Flags (`0x2cc0`):** `beforeInitialize`, `beforeAddLiquidity`, `afterAddLiquidity`, `beforeSwap`, `afterSwap`. **No** `beforeRemoveLiquidity`, `afterRemoveLiquidity`, `beforeSwapReturnsDelta`, `afterSwapReturnsDelta`, or donate callbacks.
- **Upgradeable / Proxy?** No. Immutable contract, no owner, no admin fee switch, no proxy.
- **Requires custom `hookData` for swaps?** No — standard `empty` (`0x`) `hookData` works on standard routers (`UniversalRouter`, `PoolSwapTest`, `BellSharedRouter`).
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

Send once the first v7.1 `NVDA/USDG` pool is live on canonical Uniswap v4:

> Hi 0x team, following up on ticket #10609 for BELL tokenized stock pools on Robinhood Chain (4663).
>
> We have deployed **BELL v7.1** directly on the **canonical Uniswap v4 `PoolManager`** (`0x8366a39CC670B4001A1121B8F6A443A643e40951`) behind **one shared hook** (`BellSharedHook` `0xD43DaE57533E3623bE30eBe4B5806C3BB8d5eCC0`, Sourcify exact match, zero remove-liquidity callbacks, standard empty `hookData` swaps, and 24-hour dynamic depth-scaled flow caps).
>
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

## 5. DefiLlama TVL Adapter Update (`projects/bell-pools/index.js`) — Ready After First v7.1 Pool

Checked `DefiLlama/DefiLlama-Adapters/projects/uniswap-v4/index.js` on 17 Dec 2026:
- DefiLlama's `uniswap-v4` adapter **already indexes the canonical Robinhood Chain `PoolManager` (`0x8366a39CC670B4001A1121B8F6A443A643e40951`, `fromBlock: 9070`)**.
- Therefore, when opening the follow-up PR adding `BellSharedFactory` (`0x1564ebA555b7a55FFd9A475bdB609fCf21065C84`) to `projects/bell-pools/index.js` after the first v7.1 pool is live:
  1. Keep scanning legacy `FACTORIES` against `POOL_MANAGER` (`0x8b26…7B56`) + `STATE_VIEW` (`0x840d…d463`).
  2. Add a second pass scanning `BellSharedFactory` (`0x1564ebA555b7a55FFd9A475bdB609fCf21065C84`, `fromBlock: 139650000`) against canonical `PoolManager` (`0x8366a39CC670B4001A1121B8F6A443A643e40951`) + canonical `StateView` (`0xf3334192d15450cdd385c8b70e03f9a6bd9e673b`) using `addUniV4PoolReserves`.
  3. Set `doublecounted: true` (standard for Uniswap v4 hook protocols on DefiLlama whose liquidity sits inside the canonical Uniswap v4 `PoolManager`) and note clearly in `methodology` that legacy pools sit on BELL's separate `PoolManager` while v7.1 pools sit on canonical Uniswap v4.
