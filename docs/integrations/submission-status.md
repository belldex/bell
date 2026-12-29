# Indexer, Terminal, and Aggregator Submission Status

Updated 29 December 2026 UTC. Each status records the last observed response. Only the destination can confirm routing approval.

| Target | Official path / current requirement | Status | Next evidence |
| --- | --- | --- | --- |
| DEX Screener | [NVDA/USDG v7.1](https://dexscreener.com/robinhood/0x9d13e95307b27c65bb33224ae33e66e773a8d25dfe367e6926a6ac13ee62b69f) on Robinhood Chain | INDEXED | The [pair API](https://api.dexscreener.com/latest/dex/pairs/robinhood/0x9d13e95307b27c65bb33224ae33e66e773a8d25dfe367e6926a6ac13ee62b69f) returned the exact pool ID and both token contracts. The November BELL token query below is separate. |
| GeckoTerminal | [NVDA/USDG v7.1](https://www.geckoterminal.com/robinhood/pools/0x9d13e95307b27c65bb33224ae33e66e773a8d25dfe367e6926a6ac13ee62b69f) on Robinhood Chain | INDEXED | The [pool API](https://api.geckoterminal.com/api/v2/networks/robinhood/pools/0x9d13e95307b27c65bb33224ae33e66e773a8d25dfe367e6926a6ac13ee62b69f) returned the exact pool ID, both tokens and DEX ID `uniswap-v4-robinhood`. |
| fomo | Submission/contact route not yet confirmed. | PREPARED | Identify an official project-integration form/contact before sending the pack. |
| GMGN | Official site exposes listing/social workflows, but suitability for a Robinhood Chain v4 pool is not established. | PREPARED | Confirm the exact official integration route and requested fields. |
| 1inch | `bd@1inch.com` + support thread with Bruno | SUBMITTED (18 DEC), UPDATED (21 DEC) | Sent full BELL v7.1 canonical pool details (`BellSharedHook`, `NVDA/USDG`, `BellSharedLens`, live depth/volume, DefiLlama/DEX Screener/GeckoTerminal links) to `bd@1inch.com` and updated Bruno's thread on 18 Dec 2026 UTC. On 21 Dec a short update with the rebalanced depth went to `bd@1inch.com`, repeating the question about the depth or volume level at which Pathfinder schedules a review. A note about Outcry went to Bruno on 23 Dec. Awaiting reply. |
| 0x | [Custom v4 hook request](https://0x.portal.usepylon.com/forms/custom-uniswap-v4-hook-request) · ticket `#10609` | V7.1 FOLLOW-UP SENT (17 DEC), UPDATED (23 DEC) | Await a reply on the existing ticket about the shared hook, future pools and Outcry. |
| KyberSwap | Official integration route and support status not yet confirmed. | PREPARED | Confirm supported chain and custom-hook requirements before submission. |
| Odos | Official integration route and support status not yet confirmed. | PREPARED | Confirm supported chain and custom-hook requirements before submission. |
| Uniswap v4 Hook Routing Allowlist | [Uniswap Labs form](https://developers.uniswap.org/hook-allowlist) | IN REVIEW (18 DEC), UPDATED (21 DEC) | Uniswap Labs confirmed the review of `BellSharedHook` (reference `70007869080`; review can take several weeks). A factual update with the 21 Dec rebalance went to Uniswap Labs on 21 Dec 2026. Await next steps. [Hooklist metadata](https://github.com/Uniswap/hooklist/issues/12420) is a separate process. |
| Uniswap Hooklist | [ANT PR #12388](https://github.com/Uniswap/hooklist/pull/12388), [NVDA PR #12389](https://github.com/Uniswap/hooklist/pull/12389), [v7.1 issue #12420](https://github.com/Uniswap/hooklist/issues/12420) | OPEN (checked 29 Dec) | Await maintainer review. |
| DefiLlama | [BELL Pools](https://defillama.com/protocol/bell-pools): TVL adapters #22686 and #22751, fees and revenue #11921 | MERGED (fees on 23 Dec) | None required. |
| MCP Registry and npm | `tech.bellstocks/outcry` and `bell-outcry` | LISTED (23 Dec) | None required. |
| HEPH Bazaar | [BELL Nest](https://www.hephfleet.tech/bazaar/bell-nest) | LISTED (22 Dec) | Listing update for the v6.1 Nest. |
| Bitget Wallet | dApp listing and `$BELL` token listing | SUBMITTED (28 Dec), UNDER REVIEW | Await Bitget's review. |

Official references used for this status: [DEX Screener automatic token listing](https://docs.dexscreener.com/token-listing), [GeckoTerminal token-information form](https://www.geckoterminal.com/update-token-info), [GeckoTerminal API](https://api.geckoterminal.com/docs/index.html), [1inch custom-hook routing explanation](https://help.1inch.com/en/articles/16881967-why-1inch-may-not-route-through-certain-liquidity-pools), [0x custom v4 hook request](https://docs.0x.org/liquidity-integration/liquidity-integrations), and [Uniswap hook routing allowlist](https://developers.uniswap.org/hook-allowlist). DEX Screener documents that tokens become listed automatically when a pool exists and has at least one transaction; check the live API before filing a manual request.

## Evidence to attach

- [Integration pack](./README.md), including live `/pools`, receipt, and status endpoints.
- `apps/web/content/mainnet-pool-lenses.json` with observed block/time and each Lens address.
- `apps/web/content/mainnet-verification.json` with pool initialization, hook mask, fee receipts and rule-test status.
- Successful Universal Router transaction with empty hook data, **if and when one exists**; otherwise include the actual failure and requirements.
- Verified source links and exact `audit-v1` commit when frozen.

## Submission log

Append one row per actual attempt: UTC date, official destination, exact packet URL/hash, requester/account, acknowledgement or response, and any follow-up. Do not mark an item `SUBMITTED` without a real confirmation or receipt from the destination.

Read-only check: [DEX Screener BELL token query](https://api.dexscreener.com/latest/dex/tokens/0xc5d6c1d90c8a87a07e2670b99b1556e818803228), checked 10 November 2026, returned `{"schemaVersion":"1.0.0","pairs":null}`. No support request was sent.

- 12 Dec 2026 · Uniswap hooklist · ANT/USDG hook: issue https://github.com/Uniswap/hooklist/issues/12386, PR https://github.com/Uniswap/hooklist/pull/12388 (open, separate PoolManager disclosed in a comment).
- 12 Dec 2026 · Uniswap hooklist · NVDA/USDG hook: issue https://github.com/Uniswap/hooklist/issues/12387, PR https://github.com/Uniswap/hooklist/pull/12389 (open, same disclosure).
- 12 Dec 2026 · DefiLlama TVL: PR https://github.com/DefiLlama/DefiLlama-Adapters/pull/22686 (open, not merged).
- 13 Dec 2026 · DefiLlama fees and revenue: PR https://github.com/DefiLlama/dimension-adapters/pull/11921 (open, not merged).
- 13 Dec 2026 · 0x · The original custom v4 hook request for the legacy deployment received ticket `#10609`. Support acknowledged receipt and said it would review the request.
- 13 Dec 2026 · 1inch · email to support@1inch.com asking for Pathfinder support: sent. No reply yet.
- 14–16 Dec 2026 · 1inch: Bruno confirmed Pathfinder reviews hooks one-by-one and nothing further is needed for technical review beyond live depth, volume, and execution price.
- 17 Dec 2026 · Uniswap hooklist · v7.1 `BellSharedHook` (`0xD43DaE57533E3623bE30eBe4B5806C3BB8d5eCC0`) on canonical `PoolManager`: issue https://github.com/Uniswap/hooklist/issues/12420 (open).
- 17 Dec 2026 · First live BELL v7.1 `NVDA/USDG` pool created (`0x9d13e95307b27c65bb33224ae33e66e773a8d25dfe367e6926a6ac13ee62b69f`, `createAndSeed` tx `0xbf6b4bfa8fd6c8a0fa37eee3b86040bfcb08e374a3be410b05e36f0f61d5f4af`) and test-swapped (`0xd012111b286ed448d98241183fe4cc4fc21b2139d3d98a8d52f6e5281434e300`).
- 17 Dec 2026 · DefiLlama TVL v7.1 update: PR https://github.com/DefiLlama/DefiLlama-Adapters/pull/22751 (merged 17 Dec after #22686 on 12 Dec).
- 17 Dec 2026 · DefiLlama fees PR #11921 updated on branch `add-bell-pools` to index BELL v7.1 canonical swaps and `BellSharedFactory`; awaiting multi-day outside trading activity before pinging maintainer `@bheluga`.
- 17 Dec 2026 UTC · BELL · [Uniswap Labs routing form](https://developers.uniswap.org/hook-allowlist) · The confirmation page displayed “Submission successful” for `BellSharedHook` on chain 4663. Uniswap will email when review begins. [Submission details](../v7-allowlist-submissions.md#uniswap-labs-routing).
- 17 Dec 2026 UTC · BELL · 0x ticket `#10609` · Gmail displayed “Message sent” for the reply to 0x Support. The [v7.1 follow-up](../v7-allowlist-submissions.md#0x-ticket-10609) identifies the canonical manager and NVDA/USDG pool. No new ticket was opened.
- 17 Dec 2026 14:17 UTC · `0xsiff` · [Hooklist comment on #12420](https://github.com/Uniswap/hooklist/issues/12420#issuecomment-7808844691) · Published the active pool ID, seed and swap receipts, verified source, and routing submission status. GitHub returned comment ID `7808844691`.
- 17 Dec 2026 UTC · [DefiLlama TVL PR #22751](https://github.com/DefiLlama/DefiLlama-Adapters/pull/22751) · At head `65e8ee59b716b9b44b88a07317c74ae20280e76e`, the only reported check was [CodeRabbit](https://github.com/DefiLlama/DefiLlama-Adapters/pull/22751#issuecomment-7799097363) (success). GitHub initially required a maintainer review.
- 17 Dec 2026 14:42:04 UTC · DefiLlama merged [the v7.1 adapter](https://github.com/DefiLlama/DefiLlama-Adapters/commit/92f2363626d7d6cb09eb67a78a85249844a4993e). The [local copy](./defillama/tvl-index-v7.js) and upstream `projects/bell-pools/index.js` had identical blob SHA `7d8202a3f40c56762dde454cfaa4afb3f6ade2ef`. The [public data](https://api.llama.fi/protocol/bell-pools) still showed 13:18:59 UTC at the 15:04 UTC check. That snapshot predates the merge. Confirm a later token breakdown on the [dashboard](https://defillama.com/protocol/bell-pools) before claiming v7.1 TVL appears there.
- 17 Dec 2026 UTC · [Fees PR #11921](https://github.com/DefiLlama/dimension-adapters/pull/11921) · [Updated the fee breakdown](https://github.com/0xsiff/dimension-adapters/commit/2c4f8299dcd3ed6a6ade5dab2868a3bc6bf6c305) in response to the [overlap review](https://github.com/DefiLlama/dimension-adapters/pull/11921#discussion_r4959079201). Only eligible canonical swap fees overlap with Uniswap v4. Legacy swap fees, pool creation and Upstairs fees remain distinct. The [maintainer](https://github.com/DefiLlama/dimension-adapters/pull/11921#issuecomment-7796783432) requested several days of regular outside trading.
- 18 Dec 2026 UTC · BELL v7.1 LP rebalance (`#4519327 -> #4528257`): withdrew 100% of out-of-range NFT `#4519327` (`0xcc1d6e3aafaf081701e416fc5f954d94412ed097fc3d6a718301327e20d39c9d`), rebalanced via `UniversalRouter` (`0x759e9893ea230a65bb3f43b0fdc674248054c19287f1f0f73c4ea6c471fcb458`), snapped tick to `227271` (`0x167ea1a67dd9e70d19511a3986e775f154556a988bd3f54e01d2bc10c96c4b7e`), and minted balanced `±6%` NFT `#4528257` (`226680..227880`, `L = 293,309,937,091,213`, tx `0xb39389a2393a4894c8449da534759b5ac6dd1b68192d7d942c684c1c2f181488`).
- 18 Dec 2026 UTC · 1inch (`bd@1inch.com` & Bruno support thread): sent full v7.1 canonical `NVDA/USDG` pool details and live indexer/depth figures to `bd@1inch.com` and replied to Bruno's thread confirming the migration from the legacy `0.03 USDG` pool.
- 18 Dec 2026 UTC · Repository & operations consolidation: retired `v7/shared-hook` and `ci/canonical-pm-test` onto `main` (`0803259`, with `BELL v7 shared hook` fork CI passing on `main` run `50262102510`) and deployed v7.1 lean-gas keeper mode (`306881e`, pausing legacy/ANT/Base crons while keeping `NVDA` v7.1 calendar + `refreshSharedPools` active).

- 21 Dec 2026 UTC · Rebalance of the v7.1 `NVDA/USDG` pool: old NFT `#4528257` burned, 100 USDG bought 0.711 NVDA in the Uniswap v3 NVDA/USDG pool (0.05%, about 140.70 average), new balanced `±6%` NFT `#4549286` (`226200..227460`, `L = 341,706,883,882,785`, 117% of the previous liquidity). Transactions: burn [`0xcc56d205…58b4`](https://robinhoodchain.blockscout.com/tx/0xcc56d20590d654d942cfd51aba1c8d37532d82612c02673bfca2aa4a37fd58b4), buy [`0x235d6742…724e`](https://robinhoodchain.blockscout.com/tx/0x235d67429cde0156b767e81260c42543a9f7eb1edd96470b88ad6ea8e320724e), mint [`0x61871e3a…0f19`](https://robinhoodchain.blockscout.com/tx/0x61871e3ad97e25a7a3f283b7fda11deb16cab6d0d2883c06dd0bc6d284480f19). Depth right after: 1% about 20.3 buy / 20.5 sell USDG, 5% about 100.4 buy / 105.6 sell USDG. No swaps in the pool since 18 Dec 2026 at the time of the rebalance. Updates sent to Uniswap Labs and `bd@1inch.com`.

## Canonical pool verification

### 18 Dec 2026 UTC read-only checks

- [DefiLlama public API](https://api.llama.fi/protocol/bell-pools) now describes the v7.1 canonical pools in its methodology. Its latest aggregate Robinhood Chain snapshot was approximately $204.07, including 203.01847 USDG and 0.00799 NVDA, dated 17 Dec 05:44 UTC. That snapshot predates the adapter merge and does not establish separate v7.1 TVL. A fresh snapshot is still needed.
- [Fees PR #11921](https://github.com/DefiLlama/dimension-adapters/pull/11921) remains open. GitHub reports an approved review and a successful CodeRabbit check. Merge remains pending. The maintainer previously requested sustained outside trading before another ping.
- At [block 140,928,040](https://robinhoodchain.blockscout.com/block/140928040), canonical NVDA/USDG had zero active liquidity at tick -887272. [NFT #4519327](https://robinhoodchain.blockscout.com/token/0x58daec3116aae6D93017bAAea7749052E8a04fA7/instance/4519327) still had 594270939675306 liquidity units, with range 227520–228120. Its estimated principal was 201.511210 USDG and 0 NVDA, excluding fees. A direct PositionManager removal simulation succeeded at block 140,928,217 using a 0.5% minimum buffer. No transaction was sent.
- The position UI now supports one-sided removal when the position holds one token. The application requires a positive minimum for each token currently held and simulates the transaction before wallet confirmation. Active liquidity and position balances are separate measurements.

### 19 Dec 2026 UTC read-only checks

- At [block 141,546,819](https://robinhoodchain.blockscout.com/block/141546819) (`00:52 UTC`, Saturday weekend close), canonical `NVDA/USDG` held full in-range `activeLiquidity` (`293,309,937,091,213`) at `tick 226788` (inside `±6%` NFT `#4528257` range `226680..227880`) in `CLOSED` mode (`phase: 5`, `mode: 2`, `1.00%` fee, `reasonBits: 0`).
- [DefiLlama public API](https://api.llama.fi/protocol/bell-pools) confirmed live post-merge v7.1 TVL on Robinhood Chain at `$206.87` with updated token composition (`USDG: $186.94`, `NVDA: $19.93`).
- [DEX Screener](https://api.dexscreener.com/latest/dex/pairs/robinhood/0x9d13e95307b27c65bb33224ae33e66e773a8d25dfe367e6926a6ac13ee62b69f) and [GeckoTerminal](https://api.geckoterminal.com/api/v2/networks/robinhood/pools/0x9d13e95307b27c65bb33224ae33e66e773a8d25dfe367e6926a6ac13ee62b69f) recorded `$184.71` / `$184.51` in 24h organic volume across `22 buys / 8 sells` (`11` unique traders, price `~$141.64`, liquidity `$204.28` / `$207.72`).
- [DefiLlama Fees PR #11921](https://github.com/DefiLlama/dimension-adapters/pull/11921) (`APPROVED`) and [Uniswap Hooklist #12420](https://github.com/Uniswap/hooklist/issues/12420) remain open with no new maintainer replies yet.
- Lean-gas keeper verification: across ~9 hours overnight (`REGULAR -> POST -> CLOSED`), keeper `0x14B7...0079` executed only `4` transactions (`nonce 1671 -> 1675`) spending `0.0000183 ETH` (`0.00008273 ETH` remaining). All scheduled `main` CI workflows (`Calendar autorenew`, `Cloudflare Pages`, `exit-liveness`, `ANT health`) passed.

The [BELL v7.1 deployment packet](https://github.com/belldex/bell/blob/0cea25d8de0c6163b723ea2be2ca59a96b20797c/docs/v7-allowlist-submissions.md) identifies NVDA/USDG pool `0x9d13e95307b27c65bb33224ae33e66e773a8d25dfe367e6926a6ac13ee62b69f` and hook `0xD43DaE57533E3623bE30eBe4B5806C3BB8d5eCC0`. Both public indexers returned the same pair on Robinhood Chain. These checks used the full 32-byte v4 pool ID. No manual listing request was made.

[Production depth and volume](https://bellstocks.tech/integrate/#depth) · R1 and R7 in the depth and volume brief.

| Snapshot | Evidence |
| --- | --- |
| [Depth at 140,339,152](../../evidence/integrations/depth.json) | 1% buy / sell of 33.504556 / 33.842137 USDG. At 5%, 101.013720 / 102.023794 USDG are the amounts before liquidity runs out. Neither side reaches 5%. Session and flow caps apply separately. |
| [30 days through 140,339,159](https://github.com/belldex/bell/blob/df88ca5b9560daa78307b7e040940de2accd9113/evidence/integrations/volume.json) | The aggregate covers legacy NVDA/USDG, ANT/USDG and v7.1 NVDA/USDG. It includes one [v7.1 swap](https://robinhoodchain.blockscout.com/tx/0xd012111b286ed448d98241183fe4cc4fc21b2139d3d98a8d52f6e5281434e300) for 0.50 USDG. Across all three pools there were 11 team/linked swaps for 0.69 USDG and one outside-classified swap for 0.02 USDG. |
| [30 days through 140,395,382](../../evidence/integrations/volume.json) | The 15:01:29 UTC snapshot reports 20 v7.1 swaps for 101.261526 USDG, including 19 outside-classified swaps for 100.761526 USDG. Across all three pools, 31 swaps totaled 101.471526 USDG. Classification checks direct token transfers only. |

### Regular session on 17 Dec 2026

[Swap](https://bellstocks.tech/swap/) and [Lens](https://bellstocks.tech/integrate/) used the same canonical pool. During PRE at block 140,373,724, the fee was 0.30% and the USDG input limit was 4.999999. At 14:30:34 UTC (block 140,377,055), Lens reported REGULAR with a 0.05% fee, `PolicyBlocked` and zero `maxIn`. The hook reported `RECOVERING` with reason bit 4096. The swap panel initially retained its PRE reading and then showed the blocked state after refreshing.

The scheduled keeper [started recovery](https://robinhoodchain.blockscout.com/tx/0xff4bbe889d50022ead492f191c8f784067460077a4127fbff767d19917f8bc24) at 14:33:08 UTC and [confirmed recovery](https://robinhoodchain.blockscout.com/tx/0x9fa92d1c228a5f5aca514c6731d1f007f981646c4c3d99dd3c4992efb52e3778) at 14:34:10 UTC. The swap panel then showed Active / Regular and TRADABLE. With no token allowance, the panel required approval before router simulation. All verification calls were read-only.

At [block 140,379,523](https://robinhoodchain.blockscout.com/block/140379523) (14:34:41 UTC), the integration page returned CLEAR. `BellSharedLens` and the [canonical Uniswap Quoter](https://robinhoodchain.blockscout.com/address/0x8dc178efb8111bb0973dd9d722ebeff267c98f94) both quoted 0.000076483814348730 NVDA for 0.01 USDG and 0.013061 USDG for 0.0001 NVDA. The REGULAR fee was 0.05%. Lens accepted its USDG `maxIn` of 1.305974 and rejected 1.305975 with `WindowCapExceeded` (`0x13b6ae8d`). The per-trade cap was 9.999999 USDG. The remaining rolling allowance varies by block.
- 22 Dec 2026 · DefiLlama fees and revenue: follow-up comment on PR #11921 after the maintainer asked (17 Dec) to be pinged once outside trading ran for several days: 92 swaps in 7 days, 89 from 31 wallets not on the team list and without direct transfers with team wallets (506.8 USDG), on three trading days (17, 18 and 21 Dec); wallet funding is not traced, so independence is not claimed. https://github.com/DefiLlama/dimension-adapters/pull/11921#issuecomment-7934370461
- 22 Dec 2026 · HEPH · Bazaar application (BELL Nest, `/nest/machines/`) and a follow-up message with the pilot proof transaction. No reply yet.
- 22 Dec 2026 · HEPH · BELL Nest listed on the Bazaar (https://www.hephfleet.tech/bazaar/bell-nest) after a 0.25 USDG payment through the listing from the team's machine: https://robinhoodchain.blockscout.com/tx/0xc861fd405bdb83ad32946d5082f5744cd09fd4a22d0b6e59a4c242f461801b9b
- 23 Dec 2026 · DefiLlama merged the fees and revenue adapter, PR https://github.com/DefiLlama/dimension-adapters/pull/11921.
- 23 Dec 2026 · Outcry: published to npm (`bell-outcry@1.0.0`) and the MCP Registry (`tech.bellstocks/outcry`). Notes about it went to 1inch (reply to Bruno), 0x (ticket `#10609`), HEPH and Harmonic.
- 28 Dec 2026 · Bitget Wallet: dApp listing and `$BELL` token listing submitted; both show "Under review".
- 29 Dec 2026 · Read-only check: hooklist PRs #12388 and #12389 and issue #12420 are still open.
