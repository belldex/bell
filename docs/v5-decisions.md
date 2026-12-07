# BELL v5: decisions, with the evidence

Dated 7 December 2026. Each decision answers an open question in the v5 brief. Every row names what it was read from.

| Question | Decision | Evidence |
| --- | --- | --- |
| Is 10 minutes right for the window? | Yes, the same as Opening Bell. | The live ANT opening auction `0x7d34bc0B5bA6506d98C373681f4ef6F39A110A2a` reads `auctionLead` 600, `settleTimeout` 900, `maxOrders` 25. The deploy script reads these from the live opening auction of each stock, so the two cannot drift. |
| Tighten the floor on Einstein v3 pools during the window? | No. | `CalendarRegistry.queueRoot` rejects a root that starts before the previous root ends (`contracts/src/registries/CalendarRegistry.sol:71`). The ANT and NVDA 2026 roots end on 1 Jan 2027 (`evidence/deploy/calendar-roots-ANT.json`), so a signed closing-window event cannot be added to 2026. It can go into the 2027 root. |
| Who places backup orders? | Team wallets, from `scripts/v5/close-ops.mjs backup`, a buy and a sell from two different wallets a tenth of a percent either side of the reference. | Opening Bell cycle 3 on 27 Nov cleared on two team wallets placed by hand (`docs/STATUS-BRIEF-1-2-3.md`). The proof labels these as team orders. |
| Does Upstairs v1.1 need an audit? | No external audit. | The standing decision for BELL: own review and tests only. The block cap stays fixed at deployment. |

## Decisions the brief did not ask for, forced by what the code does

| Finding | What v5 does | Evidence |
| --- | --- | --- |
| The Opening Bell engine only arms on CLOSED to PRE/OVERNIGHT. | A new contract, `BellClosingAuction`, arms on a REGULAR interval that ends. | `BellOpeningAuction.armNext`, `contracts/src/auction/BellOpeningAuction.sol:167`. |
| A pool can have exactly one auction, written once. | The closing auction is not bound to a pool. It never blocks swaps, which also matches "the floor stays open". | `BellAuctionRegistry.setAuction`: "callable once per pool, by the factory only". |
| The opening auction has no price band; the 150 bps is only a Specialist scoring rule after the fact. | The closing auction enforces the band on every order, around the reference read when the first order of the cycle arrives. | `BellOpeningAuction.submitOrder` checks only that the limit is not zero. `SpecialistRegistry._inBand` scores against the clearing price. |
| The opening auction `settle()` reverts when the pool is halted. | The closing auction records `HALTED`, refunds every order, and writes the print. | `BellOpeningAuction.settle`, `PolicyHalted`. |
| No contract keeps a TWAP, and v4 pools have none. | `FALLBACK_TWAP` is the time-weighted average of at least three pool samples, anyone can take one a minute inside the window. Fewer samples give `NO_CLOSE`, a fourth source added to the brief's three. | `grep -i twap contracts/src` finds only a comment in Upstairs. |
| NVDA's Chainlink feed updates irregularly. | Reference may be at most one hour old. | Measured on 7 Dec 2026: the last 14 rounds had gaps of 120 s to 1,535 s, so a 30 minute limit would sometimes find the feed stale. |
| ANT has no feed. | Reference is the attested price of its adapter, at most one hour old. A fresh report must land before the window or no order is accepted. | `0xcc73fc8265630a7b7873028f77584037273d70c2` `referenceAt` was 1 Dec 2026, six days old on 7 Dec. |
| Upstairs v1 has no reference for ANT. | Upstairs v1.1 uses the latest AUCTION close outside REGULAR when Chainlink has no fresh answer. Never during REGULAR, never a fallback or halted close, never older than four days. | `UpstairsSettlement` header: "an asset with no feed (ANT today) cannot trade here". |
| The opening auction cannot be linked to the previous close. | Not in v5. | It has no band to centre, and it is immutable. A linked open needs a new opening contract. |

## What each piece is

- `contracts/src/auction/CloseRegistry.sol`: the close of every stock, one print per day. Binding is once per asset, then locked.
- `contracts/src/auction/BellClosingAuction.sol`: one immutable contract per stock.
- `contracts/src/upstairs/UpstairsSettlementV11.sol`: Upstairs v1.1. The 38 tests of v1 run unchanged against it, plus 8 new ones.
- `contracts/src/specialist/SpecialistRegistryV2.sol`: D1, D2 and the new D3. The 41 tests of the first registry run unchanged against it, plus 11 for D3.
- `scripts/v5/deploy-closing-bell.mjs`, `deploy-specialist-v2.mjs`, `deploy-upstairs-v11.mjs`: dry run by default, `--broadcast` sends.
- `scripts/v5/close-ops.mjs`: status, arm, sample, settle, refund, order, backup.
- `scripts/v5/verify-v5.mjs`: replays V5-1 to V5-9 and writes `evidence/v5/proof.json`.

## Running it

1. Fund the deployer on Robinhood Chain. The dry run prints the cost and the balance.
2. `node scripts/v5/deploy-closing-bell.mjs --broadcast`, then `deploy-specialist-v2.mjs` and `deploy-upstairs-v11.mjs`.
3. Each trading day, from 15:40 ET: refresh the ANT price with a swap, `arm`, `sample` once a minute in the window, `backup` if no outside order came, `settle` after 16:00 ET.
4. After each day: `node scripts/v5/verify-v5.mjs --rpc <archive RPC> --write`.

The claims that need a specific transaction (V5-2, V5-6, V5-9) read it from `evidence/v5/inputs.json`.
