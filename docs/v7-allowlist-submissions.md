# BELL v7.1 Allowlisting & Aggregator Submission Pack

All contracts deployed on **Robinhood Chain Mainnet (`4663`)** on **16 Dec 2026**, **10/10 Sourcify `exact_match`** ([deployments/v7/mainnet-4663.json](../deployments/v7/mainnet-4663.json)).

**First Official Pool Live (17 Dec 2026, rebalanced 18 Dec 2026):**
- **Pair:** `USDG / NVDA` (current active LP range `±6%`, NFT `#4549286`, ticks `226200..227460`, ~$132.44 to $150.23, `L = 341,706,883,882,785`, rebalanced 21 Dec 2026; previous range `226680..227880` held NFT `#4528257`)
- **`poolId`:** `0x9d13e95307b27c65bb33224ae33e66e773a8d25dfe367e6926a6ac13ee62b69f`
- **`createAndSeed` tx (17 Dec):** [`0xbf6b4bfa...d5f4af`](https://robinhoodchain.blockscout.com/tx/0xbf6b4bfa8fd6c8a0fa37eee3b86040bfcb08e374a3be410b05e36f0f61d5f4af) (block `140,142,143`, initial tight `±3%` range `227520..228120`, NFT `#4519327`)
- **`BellSharedLens.register` tx:** [`0x8ae5d1d0...32147`](https://robinhoodchain.blockscout.com/tx/0x8ae5d1d06d2b5e192f95e6300c5477d4e5fbb9e96cfebe693c3aabb8e7f32147) (block `140,142,147`)
- **First live swap tx (`0.50 USDG -> 0.003894 NVDA`):** [`0xd012111b...434e300`](https://robinhoodchain.blockscout.com/tx/0xd012111b286ed448d98241183fe4cc4fc21b2139d3d98a8d52f6e5281434e300) (block `140,148,516`)
- **Unblocked 100% exit + `±6%` rebalance (18 Dec):** full removal of out-of-range NFT `#4519327` ([`0xcc1d6e3a...d39c9d`](https://robinhoodchain.blockscout.com/tx/0xcc1d6e3aafaf081701e416fc5f954d94412ed097fc3d6a718301327e20d39c9d), block `140,991,486`), UniversalRouter rebalance ([`0x759e9893...cb458`](https://robinhoodchain.blockscout.com/tx/0x759e9893ea230a65bb3f43b0fdc674248054c19287f1f0f73c4ea6c471fcb458)), and new balanced `±6%` NFT `#4528257` ([`0xb39389a2...81488`](https://robinhoodchain.blockscout.com/tx/0xb39389a2393a4894c8449da534759b5ac6dd1b68192d7d942c684c1c2f181488), block `140,992,198`).
- **Latest depth & 24h volume:** at block `140,995,777`, 1% depth was `16.995532` buy / `17.166774` sell USDG and 5% depth was `84.150525` buy / `88.523393` sell USDG (`9.999999 USDG` per-trade cap). By `19 Dec 2026 00:52 UTC` (block `141,546,819`), DEX Screener / GeckoTerminal recorded `$184.71` 24h volume across `22 buys / 8 sells` (`11` unique traders). See [dated depth and volume checks](./integrations/submission-status.md#canonical-pool-verification).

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

## Uniswap Hooklist (GitHub) — Submitted

- **Status** · [Issue #12420](https://github.com/Uniswap/hooklist/issues/12420) opened on 17 Dec 2026. On the same day at 14:17 UTC, `0xsiff` [posted the pool update](https://github.com/Uniswap/hooklist/issues/12420#issuecomment-7808844691) with the two mainnet receipts and the routing form status.
- **Hook:** `0xD43DaE57533E3623bE30eBe4B5806C3BB8d5eCC0` (`BellSharedHook`, chain `robinhood` / `4663`).
- **Legacy PRs still open:** [#12388](https://github.com/Uniswap/hooklist/pull/12388) (ANT) & [#12389](https://github.com/Uniswap/hooklist/pull/12389) (NVDA) on legacy `PoolManager` `0x8b26…7B56`.

---

## Uniswap Labs routing

**Submitted on 17 Dec 2026 UTC.** The [official form](https://developers.uniswap.org/hook-allowlist) displayed “Submission successful”. Uniswap Labs said the team would email when review begins. Routing approval remains pending. The form did not display a public receipt ID.

BELL supplied the [Solidity source](https://github.com/belldex/bell/blob/main/contracts/src/v7/BellSharedHook.sol), [Blockscout exact match](https://robinhoodchain.blockscout.com/address/0xD43DaE57533E3623bE30eBe4B5806C3BB8d5eCC0?tab=contract), and [integration page](https://bellstocks.tech/integrate/). The form described the shared hook, empty swap data, dynamic fees, flow limits and possible swap refusals. The independent audit field was left empty and the description disclosed the absence of an independent audit.

### Technical reference

- **Chain:** Robinhood Chain (`4663`)
- **Hook Address:** `0xD43DaE57533E3623bE30eBe4B5806C3BB8d5eCC0`
- **Sample Live Pool ID (`NVDA/USDG`):** `0x9d13e95307b27c65bb33224ae33e66e773a8d25dfe367e6926a6ac13ee62b69f`
- **PoolManager:** Canonical Uniswap v4 `0x8366a39CC670B4001A1121B8F6A443A643e40951`
- **Hook Permission Flags (`0x2cc0`):** `beforeInitialize`, `beforeAddLiquidity`, `afterAddLiquidity`, `beforeSwap`, `afterSwap`. **No** `beforeRemoveLiquidity`, `afterRemoveLiquidity`, `beforeSwapReturnsDelta`, `afterSwapReturnsDelta`, or donate callbacks.
- **Upgradeable / Proxy?** No. Immutable contract, no owner, no admin fee switch, no proxy.
- **Swap data** · `_beforeSwap` requires empty `hookData` (`0x`). The mainnet test above used `BellSharedRouter`. No Universal Router execution is claimed.
- **Dynamic fee behavior:** LP fee follows US stock market sessions (`0.05%` during Regular US market hours, `0.30%` Pre/Post, `0.50%` Overnight, `1.00%` Closed/fallback). Does not bypass or alter AMM protocol fees.
- **Swap refusal conditions (deterministic & queryable via `BellSharedLens` `0x9917d5E200c71Aa979717CB7B4A2B916BCE0d853`):**
  1. Opening auction window active (`AuctionActive`),
  2. Market halt or stale session (`PolicyBlocked`),
  3. Per-trade / rolling-window gross cap exceeded (`TradeCapExceeded` / `WindowCapExceeded`) — caps scale automatically with 24-hour seasoned active liquidity (`1%` price-move depth per trade).
- **Verified source:** 10/10 Sourcify `exact_match` (manifest in `deployments/v7/mainnet-4663.json`).
- **Audit status (honest):** Not independently audited by a third-party firm; full unit, isolation-invariant, fuzz, differential, and mainnet-fork test suites are public at `https://github.com/belldex/bell`.
- **Scope** · The submitted example was NVDA/USDG. Any future-pool coverage remains unconfirmed.

---

## 0x ticket 10609

**Follow-up sent on 17 Dec 2026 UTC.** BELL replied to 0x Support in the [custom v4 hook request](https://0x.portal.usepylon.com/forms/custom-uniswap-v4-hook-request) thread for ticket `#10609`. Support had acknowledged the original legacy request on 13 Dec. Gmail displayed “Message sent” for the v7.1 reply. A separate acknowledgement for v7.1 is still pending.

The reply identified the canonical PoolManager, shared hook, Lens, and NVDA/USDG pool from the [deployment packet](https://github.com/belldex/bell/blob/0cea25d8de0c6163b723ea2be2ca59a96b20797c/docs/v7-allowlist-submissions.md). It linked the verified source, creation and test-swap transactions, and integration page. It described empty swap data, session fees, limits and refusal conditions, and disclosed the lack of an independent audit. BELL asked whether the same review covers future pool IDs sharing this hook.

## Public indexing

On 17 Dec 2026, [DEX Screener](https://dexscreener.com/robinhood/0x9d13e95307b27c65bb33224ae33e66e773a8d25dfe367e6926a6ac13ee62b69f) and the [GeckoTerminal pool API](https://api.geckoterminal.com/api/v2/networks/robinhood/pools/0x9d13e95307b27c65bb33224ae33e66e773a8d25dfe367e6926a6ac13ee62b69f) both returned the exact NVDA/USDG pool ID on Robinhood Chain. The [submission log](./integrations/submission-status.md) records the checks separately from routing approval.

---

## 1inch (`bd@1inch.com`): Submitted (18 Dec 2026 UTC)

Per Bruno's replies (14 Dec & 16 Dec 2026), Pathfinder reviews custom hooks one by one on-chain and evaluates pools by liquidity, volume, and execution price.
- **Submitted on 18 Dec 2026 UTC:** Sent the full BELL v7.1 canonical Uniswap v4 pool details (`BellSharedHook`, `NVDA/USDG` pool ID, `BellSharedLens`, 10/10 Sourcify `exact_match`, DefiLlama/DEX Screener/GeckoTerminal links, and honest early depth/volume figures) to `bd@1inch.com`, and replied to Bruno's support thread confirming the v7.1 migration from the legacy `0.03 USDG` pool.
- **Next milestone:** Await BD reply while continuing to grow live depth and sustained organic volume.

---

## DefiLlama Adapters Status

- **TVL** · [PR #22751](https://github.com/DefiLlama/DefiLlama-Adapters/pull/22751) merged on 17 Dec 2026 at 14:42:04 UTC. Confirmed live on the [public API](https://api.llama.fi/protocol/bell-pools) as of `19 Dec 2026 00:52 UTC`: Robinhood Chain TVL is `$206.87` with updated v7.1 token breakdown (`USDG: $186.94`, `NVDA: $19.93`). See [the 19 Dec read-only checks](./integrations/submission-status.md#19-dec-2026-utc-read-only-checks).
- **Fees** · [PR #11921](https://github.com/DefiLlama/dimension-adapters/pull/11921) remains open with an approved review and a successful CodeRabbit check as of 19 Dec. [Commit 2c4f829](https://github.com/0xsiff/dimension-adapters/commit/2c4f8299dcd3ed6a6ade5dab2868a3bc6bf6c305) discloses the partial overlap with Uniswap v4 swap fees. Organic outside trading has now spanned consecutive sessions (17 Dec and 18 Dec, reaching `$184.71` 24h volume across `11` unique traders) before the next follow-up to `@bheluga`.
