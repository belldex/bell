<div align="center">

<img src="apps/web/public/og/bell-protocol-banner.png" alt="BELL Protocol — Session-Aware AMM for Stock Tokens" width="100%" />

# BELL PROTOCOL

**Session-Aware AMM for Robinhood Chain Stock Tokens**

*Fees follow the session. Limits hold the line.*

🌊 **Pools:** [`/pools`](<apps/web/app/(app)/pools/page.tsx>) · ➕ **Create:** [`/create`](<apps/web/app/(app)/create/page.tsx>) · 🔄 **Swap:** [`/swap`](<apps/web/app/(app)/swap/page.tsx>) · 💼 **Positions:** [`/positions`](<apps/web/app/(app)/positions/page.tsx>) · 📜 **Protocol:** [`/protocol`](<apps/web/app/(app)/protocol/page.tsx>) · 🔌 **Integrate:** [`/integrate`](apps/web/app/integrate/page.tsx) · 📊 **Revenue:** [`/revenue`](apps/web/app/revenue/page.tsx) · 🦙 **DefiLlama:** [BELL Pools](https://defillama.com/protocol/bell-pools) · 📖 **Brief:** [`docs/BELL-Developer-Brief-Final.md`](docs/BELL-Developer-Brief-Final.md)

*Uniswap v4 pools whose fees and flow limits are set by the exchange session, enforced onchain by an immutable hook. Every limit is a contract check, not a policy promise.*

[![Chain](https://img.shields.io/badge/Chain-Robinhood%20Mainnet%204663-CCFF00?style=flat-square&labelColor=0A081E)](#-live-robinhood-mainnet-deployments-chain-id-4663)
[![Stack](https://img.shields.io/badge/Stack-v7.1%20·%20Canonical%20Uniswap%20v4-10B981?style=flat-square&labelColor=0A081E)](#bell-v71--canonical-uniswap-v4-stack)
[![Runtime](https://img.shields.io/badge/Runtime-Next.js%2016%20·%20React%2019%20·%20TypeScript-7C3AED?style=flat-square&labelColor=0A081E)](#-tech-stack)
[![Contracts](https://img.shields.io/badge/Contracts-Solidity%200.8.26%20·%20Cancun-F59E0B?style=flat-square&labelColor=0A081E)](#-smart-contracts)
[![DefiLlama](https://img.shields.io/badge/DefiLlama-BELL%20Pools%20Live-2172E5?style=flat-square&labelColor=0A081E)](https://defillama.com/protocol/bell-pools)
[![Assets](https://img.shields.io/badge/Assets-AAPL%20·%20ANT%20·%20NVDA%20·%20TSLA-D4AF37?style=flat-square&labelColor=0A081E)](#-admitted-assets)
[![License](https://img.shields.io/badge/License-MIT-blue?style=flat-square&labelColor=0A081E)](#-license)

</div>

---

## ⚡ Overview

**BELL** is a session-aware automated market maker for stock tokens on Robinhood Chain (4663). It is built on Uniswap v4 and ships its entire trading policy as an immutable hook.

BELL currently operates across **two clearly labeled onchain stacks** on Robinhood Chain (`4663`):

- **BELL v7.1 — Canonical Uniswap v4 Stack (current):** A single shared immutable hook (`BellSharedHook`, `0xD43D…eCC0`) deployed directly on the **canonical Uniswap v4 `PoolManager`** (`0x8366…0951`), with **24-hour dynamic depth-scaled flow caps**, standard empty-`hookData` swaps, per-pool storage isolation, and 10/10 Sourcify `exact_match` verification.
- **Legacy Stack — BELL Separate `PoolManager`:** Existing earlier pools deployed on BELL's separate `PoolManager` (`0x8b26…7B56`), where each pool has its own per-pool hook and creation-bound caps. Both stacks remain live and readable through `/pools`, `/swap`, and `/integrate`.

Core protocol behaviors:

1. **Session-priced fees.** The base LP fee is chosen by the verified exchange session: `0.05%` in regular hours, `0.30%` in pre-market and after-hours, `0.50%` overnight, `1.00%` in a planned close. The hook returns that fee via `beforeSwap`, so it applies to the swap itself rather than to a config nobody enforces.
2. **Two-sided flow limits.** Every trade is checked against a per-swap cap, then cumulative gross flow against a rolling window cap. Capacity returns only as older swaps age out; a deposit or a midnight rollover does not reset it. On **BELL v7.1**, caps scale automatically with 24-hour seasoned active pool depth (and drop immediately on liquidity removal to block flash-LP manipulation); on **legacy pools**, caps stay fixed at creation.
3. **Two ways to price a pool.** A **market-price** pool prices from its own liquidity and trades in every session. A **checked** pool follows a live external price while it is healthy and steps aside to its own market when it is not — with a higher fee and the tightest caps while it does.
4. **User-owned liquidity.** Pools are seeded in one atomic `createAndSeed` transaction. The position is an ERC-721 in your wallet, transferable, withdrawable in kind at any time.
5. **Fail-closed, never guessed.** A dependency read that fails is a recorded blocking reason. The hook never substitutes a healthy default for a read it could not complete.

---

## 🏛️ Core Value Proposition

* **The session is the fee schedule.** A single immutable hook reads the committed exchange calendar and returns `lpFeeUnits` per swap. There is no admin call that quietly widens a fee mid-session.
* **Limits are structural, not discretionary.** On **BELL v7.1**, `tradeCap` and `windowCap` are computed onchain by an immutable formula from 24-hour seasoned active liquidity (falling immediately on exit); on **legacy pools**, `tradeCap`, `windowCap` and `closureCap` are bound at pool creation and hashed into the config. A swap that exceeds them reverts; nobody can approve an exception.
* **Closure is a budget, not an outage.** A scheduled close runs against a proven close anchor and a finite episode budget derived from the pool's own principal — never an unbounded window.
* **Market-price pools are always open.** They need no external feed, so they keep trading through every session including overnight and weekends. That is a deliberate product choice, not a fallback.
* **Policy is one STATICCALL away.** `BellPolicyOracle` aggregates every dependency reason into a single answer; the hook cannot diverge between what it displays and what it enforces.
* **Your exit is never gated.** The hook does not take `beforeRemoveLiquidity`. No policy state, pause, or closure can block an in-kind withdrawal.

---

## 🔬 Protocol Architecture

### Which stack a pool is on

| Dimension | BELL v7.1 (Canonical Uniswap v4) | Legacy Stack (BELL PoolManager) |
|---|---|---|
| **PoolManager** | Canonical Uniswap v4 (`0x8366…0951`) | BELL-deployed legacy (`0x8b26…7B56`) |
| **PositionManager** | Canonical Uniswap v4 (`0x58da…4fA7`) | BELL-deployed legacy (`0x84da…662d`) |
| **StateView** | Canonical (`0xf333…673b`) | Legacy (`0x840d…d463`) |
| **Hook model** | **1 shared hook** (`BellSharedHook` `0xD43D…eCC0`, mask `0x2cc0`) | One deployed hook contract per pool |
| **Flow caps** | Dynamic 24h seasoned active depth (instant drop on exit) | Fixed at pool creation (`configHash`) |
| **Swap entry** | `BellSharedRouter` (`0x388C…ABD5`) or standard v4 routers (`hookData = 0x`) | `BellRouter` (`0x178d…16d5`) |
| **Read-only Lens** | `BellSharedLens` (`0x9917…d853`) | Unified Lens (`0xd990…2456`) |
| **Verification** | 10/10 Sourcify `exact_match` (`deployments/v7/mainnet-4663.json`) | Verified manifest (`evidence/deploy/mainnet-4663.json`) |

```mermaid
flowchart LR
    subgraph Input["📅 Market Input"]
        Cal["CalendarRegistry<br/>Merkle-committed sessions"]
        Asset["AssetRegistry<br/>admitted assets + fingerprints"]
        Health["SessionRegistry<br/>price health + close anchors"]
        Pause["SafetyController<br/>governance · guardian · treasury"]
    end

    subgraph Policy["🧠 Policy"]
        Dep["BellPolicyDependencyReader<br/>bounded staticcalls"]
        Ora["BellPolicyOracleV3 / Oracle<br/>one aggregated answer"]
        Mode["BellModeEvaluator<br/>session + flow budgets"]
    end

    subgraph Pool["💧 Pool (v7.1 Canonical / Legacy)"]
        Fac["BellSharedFactory / BellPoolFactory<br/>atomic createAndSeed"]
        Hook["BellSharedHook (v7.1) / BellHook<br/>beforeSwap fee + caps"]
        PM["Canonical Uniswap v4 PoolManager<br/>(or Legacy BELL PoolManager)"]
        NFT["PositionManager NFT<br/>owned by you"]
    end

    subgraph Trade["🔄 Swap & Read"]
        Rtr["BellSharedRouter / BellRouter<br/>simulate · settle · verify"]
        Lens["BellSharedLens / Unified Lens<br/>quoteExactIn · listPools · maxIn"]
    end

    Cal --> Dep
    Asset --> Dep
    Health --> Dep
    Pause --> Dep
    Dep --> Ora
    Ora --> Mode
    Ora --> Hook
    Fac --> Hook
    Fac --> PM
    Fac --> NFT
    Hook --> PM
    Rtr --> Hook
    Rtr --> PM
    Lens --> Hook
    Lens --> PM
```

### Swap pipeline, stage by stage

1. **Stage 1 — Read the market.** The hook reads the calendar leaf, the asset descriptor and the feed timestamp. All three must describe the same supported session, or the swap does not proceed.
2. **Stage 2 — Price for that session.** The verified session selects the base LP fee. Quieter hours carry a higher fee and tighter gross-flow limits.
3. **Stage 3 — Bound the flow.** The trade is checked against its per-swap cap, then cumulative gross flow against the pool's rolling window.
4. **Stage 4 — Execute or block.** The hook applies the fee and every active guard in the same transaction, then settles. One guard short and the swap is blocked; the transaction reverts and nothing moves.

---

## 🔀 Pool Classes

| Feature | Market Price (`poolClass=1`) | Checked Price (`poolClass=0`) |
|---|---|---|
| **Price source** | The pool's own liquidity | Live external reference, in-band check |
| **Feed required** | None | Both legs need a configured adapter |
| **Off-hours** | Trades in every session | Steps aside to own market with 1% fee and tightest caps |
| **Admission** | Stock token + any admitted counterasset | Both legs must have a reference adapter |
| **Creation cost** | Seed + 49 USDG service fee | Seed + 49 USDG service fee |

Both classes are **fixed at creation** and hashed into `configHash`. A pool cannot switch class afterwards.

---

## 🔔 Also live on mainnet

| Product | What it does | Where | Contracts |
| --- | --- | --- | --- |
| **Closing Bell (v5)** | An on-chain closing auction that gives BELL stocks a real close. | [`/v5`](https://bellstocks.tech/v5/) | Close registry [`0x6055…Ea58`](https://robinhoodchain.blockscout.com/address/0x60550cab912Ec7132CeDab638d258F349f4AEa58) |
| **Nest (v6.1)** | Personal, unpooled, non-custodial accounts that buy tokenized stocks at the on-chain close, by the owner's plan. ECDSA + SHRINCS keys. 5 bps on executed buys. | [`/nest`](https://bellstocks.tech/nest/) | Factory [`0xc3E1…B122`](https://robinhoodchain.blockscout.com/address/0xc3E16189A573959CE2Ac9acFc94FB77139d8B122), router [`0x5f81…A61e`](https://robinhoodchain.blockscout.com/address/0x5f81D0E08D276BB0e48B10bA3dC93548E5CfA61e); claims proven on [v6](evidence/nest/deploy.json) |
| **Nest for Machines** | A HEPH robot pays USDG straight into its owner's own Nest. Listed on [HEPH's Bazaar](https://www.hephfleet.tech/bazaar/bell-nest). | [`/nest/machines`](https://bellstocks.tech/nest/machines/) | No new contract |
| **Perps** | Long or short the price of a GPU hour (GRI-H100, B200, 4090). Orders fill at a later price. | [`/perps`](https://bellstocks.tech/perps/) | Clearinghouse [`0xf1d9…aa66`](https://robinhoodchain.blockscout.com/address/0xf1d93a2b2a87a869dc371e692f982242d01faa66), vault [`0x4f0d…af70`](https://robinhoodchain.blockscout.com/address/0x4f0d188391dcfcc40906fcc7e8375606774aaf70) |
| **Activity** | Latest swaps in the BELL pools, read from chain events and refreshed daily. | [`/activity`](https://bellstocks.tech/activity/) | n/a |
| **Outcry** | MCP server for AI agents: market session, quotes, will-it-fill, depth, and unsigned transactions the agent signs itself. It holds no key. | `https://mcp.bellstocks.tech/mcp` · [how to use](https://bellstocks.tech/outcry/skill.md) · `npx -y bell-outcry` | No new contract; [claims 8/8](evidence/outcry/claims.json) |
| **Spice Flow funding** | Add USDG to your own wallet on Robinhood Chain by paying from another chain, up to 500 USDG per funding. Funding is provided by Spicenet; funds in transit are held in Spicenet escrow. Not offered in the U.S. | Swap form and wallet menu on [`/swap`](https://bellstocks.tech/swap/) | Spicenet's contracts |

Nest for Machines has run with a team-owned machine and a team-owned Nest: payments of [2 USDG](https://robinhoodchain.blockscout.com/tx/0x17bb7f4a025559d40cd0ae8dbf1fe0a8d714a4e3453dd591ac2269f3a8f0033e) and [0.25 USDG](https://robinhoodchain.blockscout.com/tx/0xc861fd405bdb83ad32946d5082f5744cd09fd4a22d0b6e59a4c242f461801b9b). The 23 Dec close bought 0.000429 NVDA for 0.06 USDG into that Nest, with a team wallet selling ([`0x856a8f67…421e`](https://robinhoodchain.blockscout.com/tx/0x856a8f67d7e7f922be0ac45277e980db5f40bb37f6769271483217410e60421e)). BELL is independent and not affiliated with HEPH or Robinhood. Stock tokens are not offered to U.S. persons.

---

## 🖥️ Platform Interfaces

### 1. Pool Directory (`/pools`)
Reads live pools across **both stacks** — `BellSharedLens` + canonical Uniswap v4 `StateView` for **BELL v7.1** pools, and factory events + legacy `PoolManager` storage for **legacy** pools — with explicit stack badges (`v7.1 Canonical` vs `Legacy`). A pool whose liquidity was fully withdrawn shows `No liquidity` instead of advertising itself as tradable.

### 2. Pool Details (`/pool`)
Per-pool policy surface: lifecycle, mode, phase, effective caps, rolling room, closure remaining, hook address and pool id, all read from chain.

### 3. Create and Seed (`/create`)
Four steps: pair → pool class → seed → review. Shows the predicted hook address, pool id, tick range and the exact caps that will be bound before you sign. Approvals and the atomic `createAndSeed` are separate wallet confirmations.

### 4. Swap (`/swap`)
Dual-stack exact-input and exact-output quoting and execution — routing v7.1 pools through `BellSharedLens` / `BellSharedRouter` and legacy pools through `BellRouter` — with slippage bounds and allowance-driven approvals. A pool with no liquidity disables the action and says why. The swap form asks for a U.S. persons eligibility confirmation, Bitget Wallet is supported, and missing USDG can be added with Spice Flow.

### 5. Positions (`/positions`)
Your position NFTs, verified against the live pool directory. Add liquidity, remove in kind with a nonzero minimum on both legs, and collect fees — all sent directly from your wallet.

### 6. Protocol (`/protocol`)
The rules the contracts enforce plus the live mainnet contract directory grouped by stack (`BELL v7.1 · Canonical Uniswap v4`, legacy core, auction, registries, admitted tokens, and Chainlink adapters).

### 7. Integrate (`/integrate`)
Integrator surface for aggregators and routers: live unified + v7.1 Lens desk, single-file [`bell-lens.mjs`](apps/web/public/integrate/bell-lens.mjs) SDK (`listPools`, `listV7Pools`, `quoteExactIn`, `quoteExactInV7`), refusal selector map, daily executable depth snapshots, and 30-day outside-wallet volume tracking.

### 8. Revenue & Proof (`/revenue`, `/proof`, `/verify`)
Onchain LP fee and protocol revenue proof, live [DefiLlama (`bell-pools`)](https://defillama.com/protocol/bell-pools) link, and public verification views.

---

## 📁 Repository Structure

```text
bell/
├── apps/web/                          # Next.js 16 App Router frontend (Cloudflare Pages)
│   ├── app/
│   │   ├── (app)/                     # Core product surfaces
│   │   │   ├── pools/                 # Dual-stack live directory (v7.1 + legacy)
│   │   │   ├── pool/                  # Single-pool policy detail
│   │   │   ├── create/                # Four-step create and seed wizard
│   │   │   ├── swap/                  # Dual-stack exact-in / exact-out swap desk
│   │   │   ├── positions/             # NFT positions, add / remove / collect
│   │   │   ├── protocol/              # Policy & deployed mainnet contracts
│   │   │   └── vault/ auction/
│   │   ├── integrate/                 # Lens SDK, v7.1 + legacy quotes, depth & volume
│   │   ├── revenue/ proof/ verify/    # Fee proof, DefiLlama links & verification UI
│   │   ├── nest/ v5/ perps/ einstein/ # Extended protocol surfaces
│   │   └── page.tsx                   # Landing
│   ├── config/mainnet.ts              # Single source for displayed mainnet addresses
│   ├── components/                    # Landing, app shell, integrate desk, flows
│   ├── lib/                           # Browser-safe protocol helpers & dual-stack reads
│   ├── public/integrate/bell-lens.mjs # Single-file viem Lens SDK (legacy + v7.1)
│   └── test/                          # node:test web unit & dual-stack suites
├── contracts/                         # Solidity 0.8.26 (Cancun)
│   ├── src/
│   │   ├── v7/                        # BELL v7.1 canonical Uniswap v4 shared-hook stack
│   │   │   ├── BellSharedHook.sol     # Single shared hook (0x2cc0, 24h dynamic caps)
│   │   │   ├── BellSharedFactory.sol  # Creates & seeds pools on canonical PoolManager
│   │   │   ├── BellSharedRouter.sol   # Single-hop v7.1 swap router
│   │   │   ├── BellSharedLens.sol     # Ownerless read-only quote & maxIn lens
│   │   │   ├── BellSharedValidator.sol
│   │   │   ├── BellSharedAuctionRegistry.sol
│   │   │   ├── BellSharedAuctionModule.sol
│   │   │   └── BellSharedOpeningAuction.sol
│   │   ├── BellPoolFactory.sol        # Legacy atomic create → seed → activate
│   │   ├── BellRouter.sol             # Legacy swap entry point
│   │   ├── BellHook.sol               # Legacy per-pool session hook
│   │   ├── BellPolicyOracle.sol       # Aggregated policy oracle (v1–v3)
│   │   ├── BellModeEvaluator.sol      # Budgets from pool principal / depth
│   │   ├── BellPolicyDependencyReader.sol
│   │   ├── registries/                # Asset · Calendar · Session · Halt
│   │   ├── adapters/                  # Chainlink · Delegated-attested (ANT) · Equity
│   │   └── libraries/                 # ModePolicy · FlowBudget · ClosureBudget
│   ├── script/v7/                     # v7.1 deploy & CreateOfficialPool scripts
│   ├── test/                          # Foundry unit, fuzz, isolation & fork tests
│   └── lib/v4-core, v4-periphery/     # Pinned Uniswap v4
├── deployments/v7/                    # v7.1 mainnet-4663 manifest, build & frozen hashes
├── packages/
│   ├── v7/                            # Reproducible v7.1 build & Sourcify exact-match tool
│   ├── domain/                        # Runtime-neutral domain logic
│   ├── protocol/                      # ABIs, codecs, calendar, swap codec
│   └── test-vectors/                  # Shared fixtures
├── workers/keeper-b/                  # Cloudflare Worker (/pools /auctions /ant-update)
├── scripts/
│   ├── integrations/                  # depth-snapshot.mjs · volume-report.mjs · lens tools
│   ├── deploy/                        # Mainnet + testnet deployment
│   ├── calendar/                      # Session dataset builder
│   ├── evidence/                      # Manifest + ABI generation
│   └── tooling/                       # Compile, salt mining, guards
├── evidence/deploy/                   # Legacy manifests and verification records
├── docs/                              # Specs, runbooks, allowlist pack & submission status
└── tests/reference/                   # Python engineering + infra checks
```

---

## 🛠️ Tech Stack

- **Framework:** Next.js 16.4.3 (App Router) + React 19.3.1 + TypeScript 7.0.2
- **Styling:** Tailwind CSS v4 + Three.js 0.186 + GSAP 3.15 + Lenis smooth scroll
- **Web3 client:** Viem 2.57 + Wagmi 2.19 + RainbowKit 2.2
- **AMM:** Uniswap v4 Core + v4 Periphery (pinned submodules)
- **Contracts:** Solidity `0.8.26` (Cancun), Foundry for tests, native `solc` for artifacts
- **Oracle:** Chainlink AggregatorV3 onchain feeds (AAPL, NVDA, TSLA) and delegated-attested signed updates (ANT)
- **Runtime:** Cloudflare Pages (frontend) + Cloudflare Workers (keeper), Durable Object state
- **Testing & Verification:** Foundry (`forge`), `node:test`, Vitest, reproducible v7.1 build checks (`@bell/v7`), and Sourcify `exact_match`

---

## 🚀 Quickstart & Local Development

### Prerequisites

- **Node.js** `v24.x` · **pnpm** `9.15` · **Foundry** (for contract tests)

### 1. Install

```bash
pnpm install
```

### 2. Compile contracts

```bash
pnpm compile:solidity
```

Compiles with the Cancun EVM target, enforces EIP-170 code size, and regenerates TypeScript / ESM artifacts.

### 3. Generate and check ABI + policy constants

```bash
pnpm abi:generate && pnpm abi:check
pnpm policy:generate && pnpm policy:check
```

### 4. Run the frontend

```bash
pnpm --filter @bell/web dev
```

Serves on `http://localhost:3100`, pointed at Robinhood Chain mainnet 4663.

#### Fund a wallet with Spice Flow

BELL’s stock-token products are not offered to U.S. persons. To start a new transfer from either entry point, users outside the United States must confirm they are not U.S. persons and are eligible in their jurisdiction. The confirmation applies to the connected wallet for this dialog only. The check expires after five minutes.

The static web app needs the repository’s Cloudflare Pages Functions. Run the web build and then Pages from the repository root for local checks on Spicenet’s approved localhost origin.

```bash
pnpm --filter @bell/web build
./workers/keeper-b/node_modules/.bin/wrangler pages dev apps/web/out --port 5173
```

`POST /funding-region` uses Cloudflare’s `request.cf.country` and returns a non-cacheable decision without the visitor’s IP or country. Local emulation can supply synthetic location data. A static server alone cannot verify location. Missing, restricted or expired eligibility blocks new funding. **Check previous funding** remains available without a declaration. The app checks the region again before submission. This applies to BELL’s funding interface only and does not verify a user’s legal status or change onchain access.

Connect your wallet and choose **Add USDG with Spice Flow** in the wallet menu or on the swap form when paying in USDG. The swap form suggests the gap between your USDG balance and the selected input or estimated maximum. Review the amount, source wallet, fees and any gas purchase. External funding first transfers the maximum debit to the linked Spicenet wallet. Unused funds may remain there.

The destination is the connected BELL wallet on Robinhood Chain (4663). Eligible balances on Ethereum, Base, Arbitrum One, BNB Smart Chain, Polygon, Monad, Citrea and Elysium depend on available routes. On Robinhood Chain, USDG held in the linked Spicenet wallet can be delivered to the BELL wallet. USDG already in the BELL wallet is available to trade directly.

Funding verifies the USDG transfer receipt and refreshes BELL's balance. Any swap needs its own quote, approval when required, and confirmation. Keep ETH on Robinhood Chain for the trade if the quote includes no gas. Closing a pending funding dialog preserves the original action for status checks. Reconnect the same accounts to resume.

Spicenet manages the shared Privy app and its allowed origins. The approved production origins are `https://bellstocks.tech` and `https://www.bellstocks.tech`. No Privy secret belongs in the web app. The integration uses the public SDK and requires no changes to BELL contracts.

### 5. Run the worker locally

```bash
pnpm --filter @bell/keeper-b dev
```

### 6. Run tests & v7.1 verification

```bash
pnpm test:contracts      # Foundry contract suites (core + v7.1)
pnpm test:unit           # node:test unit suites (domain, protocol, web, scripts)
pnpm test:workers        # Vitest worker suites
pnpm v7:check            # Reproducible v7.1 source & bytecode hash check
pnpm check               # Full workspace gate, including reference checks
```

### 7. Build

```bash
pnpm build
```

---

## 📜 Smart Contracts

BELL contracts are built for verifiability: the hook never custodies funds, the router verifies what actually moved, and every limit is a contract check.

### BELL v7.1 shared-hook stack (canonical Uniswap v4)

* **`BellSharedHook.sol`** — Single immutable shared hook for all v7.1 pools on the canonical Uniswap v4 `PoolManager` (`0x8366…0951`), permission mask `0x2cc0` (`beforeInitialize`, `beforeAddLiquidity`, `afterAddLiquidity`, `beforeSwap`, `afterSwap`, **no** remove-liquidity callbacks). Scales per-trade and rolling-window caps dynamically with 24-hour seasoned active liquidity (dropping immediately on exit to block flash-LP manipulation) and works with standard empty `hookData`.
* **`BellSharedFactory.sol`** — Validates token pairs via `BellSharedValidator`, initializes the pool on canonical `PoolManager`, seeds liquidity through canonical `PositionManager`, and binds an opening auction in one transaction (`49 USDG` service fee).
* **`BellSharedRouter.sol`** — Single-hop exact-in / exact-out swap router for v7.1 pools on canonical `PoolManager`, wired to canonical `WETH9`.
* **`BellSharedLens.sol`** — Ownerless read-only aggregator lens returning `listPools`, `quoteExactIn`, `getSwapStatus`, `maxIn`, session state, and deterministic refusal selectors for every registered v7.1 pool.
* **`BellSharedAuctionRegistry.sol` / `BellSharedAuctionModule.sol`** — Maps each v7.1 pool id to its Opening Bell auction contract with `HaltRegistry` resume arming.
* **`BellPolicyOracleV3.sol`** — Session, calendar, and halt-aware policy oracle serving the v7.1 stack.

### Core & legacy contracts

* **`BellPoolFactory.sol`** — Legacy factory on BELL's separate `PoolManager` (`0x8b26…7B56`): deploys a per-pool hook at a mined address, initialises, seeds and activates in one atomic transaction.
* **`BellRouter.sol`** — Legacy swap entry point on BELL's separate `PoolManager`.
* **`BellHook.sol`** — Legacy immutable per-pool hook with creation-bound caps and no `beforeRemoveLiquidity` permission.
* **`BellPolicyOracle.sol`** — Aggregates every dependency reason into one `Output`. STATICCALL only: it can answer, never mutate or authorise.
* **`BellModeEvaluator.sol`** — Derives trade, window and closure budgets from pool principal / depth.
* **`BellPolicyDependencyReader.sol`** — Every external read is bounded and every failure becomes a recorded `ReasonBits` entry rather than a healthy default.
* **`CalendarRegistry.sol`** — Merkle-committed market sessions. Advances only with a valid proof; `currentInterval` returns zero rather than a stale leaf.
* **`AssetRegistry.sol`** — Admitted assets with code fingerprints, capability masks and evidence hashes. A descriptor change is a new admission, not an edit.
* **`SessionRegistry.sol`** — Price health, close anchors and per-asset observation state.
* **`SafetyController.sol`** — Pause authority split across governance, guardian and treasury, three distinct addresses.

---

## 🌐 Live Robinhood Mainnet Deployments (Chain ID: 4663)

### BELL v7.1 — Canonical Uniswap v4 Stack

**Deployed:** 16 Dec 2026 · **Verification:** 10/10 Sourcify `exact_match` · **Manifest:** [`deployments/v7/mainnet-4663.json`](deployments/v7/mainnet-4663.json)

`BellSharedHook` was deployed via `CREATE2` (`salt = 0xf1db`, permission mask `0x2cc0`, `22,548` runtime bytes) directly against the **canonical Uniswap v4 `PoolManager`**.

| Contract | Address | Bytes | Sourcify |
|---|---|---|---|
| **BellSharedHook** | [`0xD43DaE57533E3623bE30eBe4B5806C3BB8d5eCC0`](https://robinhoodchain.blockscout.com/address/0xD43DaE57533E3623bE30eBe4B5806C3BB8d5eCC0) | 22,548 | `exact_match` |
| **BellSharedFactory** | [`0x1564ebA555b7a55FFd9A475bdB609fCf21065C84`](https://robinhoodchain.blockscout.com/address/0x1564ebA555b7a55FFd9A475bdB609fCf21065C84) | 14,153 | `exact_match` |
| **BellSharedRouter** | [`0x388Ca6BCd0CDe4239CD8b9781ba468B1Ced7ABD5`](https://robinhoodchain.blockscout.com/address/0x388Ca6BCd0CDe4239CD8b9781ba468B1Ced7ABD5) | 6,307 | `exact_match` |
| **BellSharedLens** | [`0x9917d5E200c71Aa979717CB7B4A2B916BCE0d853`](https://robinhoodchain.blockscout.com/address/0x9917d5E200c71Aa979717CB7B4A2B916BCE0d853) | 23,439 | `exact_match` |
| **BellSharedValidator** | [`0xe1990d87a71003A777c85764be867838126EB387`](https://robinhoodchain.blockscout.com/address/0xe1990d87a71003A777c85764be867838126EB387) | 1,849 | `exact_match` |
| **BellSharedAuctionRegistry** | [`0x2131ad19F02EF4b305C6691a664cEa18034f67f1`](https://robinhoodchain.blockscout.com/address/0x2131ad19F02EF4b305C6691a664cEa18034f67f1) | 859 | `exact_match` |
| **BellSharedAuctionModule** | [`0xbb5Fb4DDF718606F48362829E75a144F1225e5e4`](https://robinhoodchain.blockscout.com/address/0xbb5Fb4DDF718606F48362829E75a144F1225e5e4) | 18,900 | `exact_match` |
| **BellPolicyOracleV3** | [`0x6512b7cA61aa473E67DaD16144c15DAC22270b0A`](https://robinhoodchain.blockscout.com/address/0x6512b7cA61aa473E67DaD16144c15DAC22270b0A) | 19,616 | `exact_match` |
| **BellPolicyDependencyReader (v7.1)** | [`0x899440830FB46c8869b9C1E122ed35bac32bCa54`](https://robinhoodchain.blockscout.com/address/0x899440830FB46c8869b9C1E122ed35bac32bCa54) | 9,344 | `exact_match` |
| **BellModeEvaluator (v7.1)** | [`0xce8E686FA34A85aee5135f004986675ea923fB92`](https://robinhoodchain.blockscout.com/address/0xce8E686FA34A85aee5135f004986675ea923fB92) | 14,071 | `exact_match` |

### Canonical dependencies (Robinhood Chain 4663)

External canonical contracts used by **BELL v7.1** (not BELL-deployed):

| Contract | Address |
|---|---|
| **Canonical Uniswap v4 PoolManager** | [`0x8366a39CC670B4001A1121B8F6A443A643e40951`](https://robinhoodchain.blockscout.com/address/0x8366a39CC670B4001A1121B8F6A443A643e40951) |
| **Canonical Uniswap v4 PositionManager** | [`0x58daec3116aae6D93017bAAea7749052E8a04fA7`](https://robinhoodchain.blockscout.com/address/0x58daec3116aae6D93017bAAea7749052E8a04fA7) |
| **Canonical Uniswap v4 StateView** | [`0xf3334192d15450cdd385c8b70e03f9a6bd9e673b`](https://robinhoodchain.blockscout.com/address/0xf3334192d15450cdd385c8b70e03f9a6bd9e673b) |
| **Permit2** | [`0x000000000022D473030F116dDEE9F6B43aC78BA3`](https://robinhoodchain.blockscout.com/address/0x000000000022D473030F116dDEE9F6B43aC78BA3) |
| **WETH** | [`0x0Bd7D308f8E1639FAb988df18A8011f41EAcAD73`](https://robinhoodchain.blockscout.com/address/0x0Bd7D308f8E1639FAb988df18A8011f41EAcAD73) |
| **USDG** (6 decimals, fee token) | [`0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168`](https://robinhoodchain.blockscout.com/address/0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168) |

### Legacy Core Deployment (BELL Separate PoolManager)

Existing earlier pools run on BELL's separate Uniswap v4 `PoolManager` deployment (shared registries `SafetyController`, `AssetRegistry`, `CalendarRegistry`, and `SessionRegistry` are reused across both stacks):

**Legacy core deployment range:** blocks 103,948,123–103,948,148 · **verified at block** 103,948,602

| Contract | Address | Bytes |
|---|---|---|
| **Legacy BELL PoolManager** *(not canonical)* | [`0x8b26FEfa276860592D45114Cb30B335DdDd87B56`](https://robinhoodchain.blockscout.com/address/0x8b26FEfa276860592D45114Cb30B335DdDd87B56) | — |
| **Legacy BELL PositionManager** *(not canonical)* | [`0x84da249Aafa359886C6A2Ae1ebDC78a6059B662D`](https://robinhoodchain.blockscout.com/address/0x84da249Aafa359886C6A2Ae1ebDC78a6059B662D) | — |
| **Legacy Unified Lens** | [`0xd9903a30447aab0a1c5fbdaffeb2568d98a42456`](https://robinhoodchain.blockscout.com/address/0xd9903a30447aab0a1c5fbdaffeb2568d98a42456) | — |
| **BellPoolFactory** | [`0xf677edc6346be53686E6DD42374A744cab9d0A5B`](https://robinhoodchain.blockscout.com/address/0xf677edc6346be53686E6DD42374A744cab9d0A5B) | 22,652 |
| **BellRouter** | [`0x178d78419e8b7cd1f5e1e4a65f71d86c7f6516d5`](https://robinhoodchain.blockscout.com/address/0x178d78419e8b7cd1f5e1e4a65f71d86c7f6516d5) | 9,505 |
| **BellHookDeployer** | [`0x3e5cEBb068ac71D742f700Db918908a15B8c45C5`](https://robinhoodchain.blockscout.com/address/0x3e5cEBb068ac71D742f700Db918908a15B8c45C5) | 3,305 |
| **BellPolicyOracle** | [`0x908bea5cd3C5297Ad69aCb19279c413d594cd335`](https://robinhoodchain.blockscout.com/address/0x908bea5cd3C5297Ad69aCb19279c413d594cd335) | 18,807 |
| **BellModeEvaluator** | [`0xEBDb2291f07F10490E7f34a5cD5C37dF95F877F4`](https://robinhoodchain.blockscout.com/address/0xEBDb2291f07F10490E7f34a5cD5C37dF95F877F4) | 15,254 |
| **BellPolicyDependencyReader** | [`0x2354D314c1Dbd9fc7BE9a4b568D6024C6A05408f`](https://robinhoodchain.blockscout.com/address/0x2354D314c1Dbd9fc7BE9a4b568D6024C6A05408f) | 10,064 |
| **SafetyController** *(shared)* | [`0x7243cf13f0308edd4a0397551042fea3cf9da179`](https://robinhoodchain.blockscout.com/address/0x7243cf13f0308edd4a0397551042fea3cf9da179) | 5,292 |
| **AssetRegistry** *(shared)* | [`0x0d9c0c8b2065b08a8ad4abc861eb128385ef18c6`](https://robinhoodchain.blockscout.com/address/0x0d9c0c8b2065b08a8ad4abc861eb128385ef18c6) | 12,798 |
| **CalendarRegistry** *(shared)* | [`0x394983bff2715d57197389f323d807b0d61c05a3`](https://robinhoodchain.blockscout.com/address/0x394983bff2715d57197389f323d807b0d61c05a3) | 10,849 |
| **SessionRegistry** *(shared)* | [`0x5f1b0212dc6167cbc1883f910640a685b1243795`](https://robinhoodchain.blockscout.com/address/0x5f1b0212dc6167cbc1883f910640a685b1243795) | 23,800 |

### Legacy deploy transactions (core range)

| Contract | Deploy Tx | Block |
|---|---|---|
| BellPolicyOracle | [`0xcb958a22…ec6a`](https://robinhoodchain.blockscout.com/tx/0xcb958a22707a7492c374a2f41f6e481c821836466e471cf73baa21601657ec6a) | 103,948,123 |
| BellModeEvaluator | [`0x4c6a3a0e…d1b4`](https://robinhoodchain.blockscout.com/tx/0x4c6a3a0e3ea4d67b34ea37b4a9333ee6aab07c5df402b48b0f864ba9dbbfd1b4) | 103,948,132 |
| BellHookDeployer | [`0xeb656b64…beb7`](https://robinhoodchain.blockscout.com/tx/0xeb656b64ee49cb4664bbdd45386f3aece09d2b5b83b1180b2918282bf531beb7) | 103,948,141 |
| BellPoolFactory | [`0x5d0a42cd…b99f`](https://robinhoodchain.blockscout.com/tx/0x5d0a42cd499c2a08da3a04f1173432c8f698a300118a4030b282c0e871fbb99f) | 103,948,148 |

> Legacy router, dependency reader and the four registries are reused from the earlier deployment and therefore have no creation transaction inside this block range. Full live contract inventory is also published at [`/protocol`](https://bellstocks.tech/protocol) and [`apps/web/config/mainnet.ts`](apps/web/config/mainnet.ts).

### Roles

Governance, guardian and treasury are three distinct addresses.

| Role | Address |
|---|---|
| Governance | `0x6C3659988bd5f9E94F927B3FD7d0Ee3746f8d399` |
| Guardian | `0x072f9d4165DccBD9172023601d07bCE2FCF37072` |
| Treasury | `0xF6e272FBF862AE055949C61BC41E6395dfE20841` |
| Service recipient | `0x58Cd82a008cB9a6c0c605991b40a09BD6aa1a6fC` |

Service fee: **49 USDG** per pool creation, paid to the service recipient, separate from the seed.

---

## 🪙 Admitted Assets

| Asset | Token | Decimals | Capability mask | Calendar |
|---|---|---|---|---|
| **AAPL** | [`0xaF3D76f1834A1d425780943C99Ea8A608f8a93f9`](https://robinhoodchain.blockscout.com/address/0xaF3D76f1834A1d425780943C99Ea8A608f8a93f9) | 18 | 30 | PRE · REGULAR · POST · OVERNIGHT |
| **ANT** | [`0xbbB6c29bCc3a1028A2B54310DF73F4F7A3bcB373`](https://robinhoodchain.blockscout.com/address/0xbbB6c29bCc3a1028A2B54310DF73F4F7A3bcB373) | 18 | 30 | PRE · REGULAR · POST · OVERNIGHT |
| **NVDA** | [`0xd0601CE157Db5bdC3162BbaC2a2C8aF5320D9EEC`](https://robinhoodchain.blockscout.com/address/0xd0601CE157Db5bdC3162BbaC2a2C8aF5320D9EEC) | 18 | 30 | PRE · REGULAR · POST · OVERNIGHT |
| **TSLA** | [`0x322F0929c4625eD5bAd873c95208D54E1c003b2d`](https://robinhoodchain.blockscout.com/address/0x322F0929c4625eD5bAd873c95208D54E1c003b2d) | 18 | 30 | PRE · REGULAR · POST · OVERNIGHT |
| **MEME** | [`0x385F4f8ae47651ce5F58F5265395a669f8281e18`](https://robinhoodchain.blockscout.com/address/0x385F4f8ae47651ce5F58F5265395a669f8281e18) | 18 | 0 | none (own-market) |
| **USDG** | [`0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168`](https://robinhoodchain.blockscout.com/address/0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168) | 6 | 0 | none |
| **WETH** | [`0x0Bd7D308f8E1639FAb988df18A8011f41EAcAD73`](https://robinhoodchain.blockscout.com/address/0x0Bd7D308f8E1639FAb988df18A8011f41EAcAD73) | 18 | 0 | none |

### Asset descriptor IDs

```
AAPL  0x846db71c8d321ca12d7708c8158112a62f5c770799bbb1e9786beb977c0e6746
ANT   0x20c51040b2883238f3a070778b4fafe3f42bf072e07d762511ffe4380643ecea
NVDA  0x8be195d306480811443a54e01bb2e8dc85444fa62a7addc55c347ca50ee3fe8b
TSLA  0x9bd48cfd4fa29ebe281de6e1ec774a799d39a914d380ac07bf9a3119eaeb7ae8
MEME  0x13c864074b482dc9f85395e5f47f0a9464dd3444ea3784e8bfc19ef578403a03
USDG  0xcbb99b58d6eec6885449965262a1f4372f95e2b26ca874ca5ae3a30a277dd864
WETH  0x97ee8f8dffff3c09ee5b72aeabc111f64385e66e447d860bd9b9677c788b5d58
```

### Price adapters

AAPL, NVDA and TSLA each carry four adapters — direct, regular, extended and overnight — reading Chainlink AggregatorV3 feeds. ANT carries four delegated-attestation adapters (`DelegatedAttestedSourceAdapter`) authorized via post-quantum hybrid governance (`docs/einstein-ant-launch.md`). MEME, USDG and WETH carry none: they are admitted without an external price source and price from pool liquidity only.

---

## 🧪 Testing & Verification

| Suite | Scope | Command |
|---|---|---|
| Contract tests (Foundry) | Core, auction, v7.1 shared-hook, isolation, fuzz & fork tests | `pnpm test:contracts` |
| Unit tests (`node:test`) | Domain, protocol, web (including `v7-dual-stack.test.mjs`) & scripts | `pnpm test:unit` |
| Worker tests (Vitest) | Cloudflare Worker routes, session crons & calendar proofs | `pnpm test:workers` |
| v7.1 reproducible build | Frozen source hashes & exact-match bytecode checks | `pnpm v7:check` |
| Full gate | All workspace suites + reference, ABI & policy checks | `pnpm check` |

### Loss-of-funds audit

`contracts/test/integration/factory/LossOfFundsIndex.t.sol` indexes 27 loss-of-funds scenarios — double-spend, reentrancy, settlement mismatch, cap bypass, closure overrun, refund shortfall — each with the test that proves it cannot occur.

### Deployment verification

- **BELL v7.1:** [`deployments/v7/mainnet-4663.json`](deployments/v7/mainnet-4663.json), [`deployments/v7/build.json`](deployments/v7/build.json), and [`deployments/v7/frozen-sources.json`](deployments/v7/frozen-sources.json) pin all 10 deployed addresses, runtime bytecode hashes, and source hashes (`10/10` Sourcify `exact_match`).
- **Legacy stack:** `evidence/deploy/mainnet-4663-verification.json` records address, deployed bytecode size, bytecode hash, and wiring pointers read back from chain.

### Responsive audit

Every product surface was rendered at 375, 393, 430, 768, 1024, 1280, 1440 and 1920 px and checked for horizontal overflow. `documentElement.scrollWidth` equals `clientWidth` at every size.

---

## 🔐 Security Model

**What the contracts guarantee**

- The hook never holds funds. `createAndSeed` funds, mints, verifies and refunds in one transaction.
- The router verifies the pool is clean after settlement; a swap that leaves residue reverts.
- Withdrawals cannot be blocked. Neither `BellSharedHook` (v7.1) nor legacy `BellHook` takes `beforeRemoveLiquidity`, so no policy state can gate an exit.
- A failed dependency read is a blocking reason, never a healthy default.
- On **BELL v7.1**, flow caps are computed by an immutable onchain formula from 24-hour seasoned active liquidity (dropping immediately on exit) with no admin override; on **legacy pools**, flow caps are bound at creation and hashed into `configHash`.

**What this repository does not claim**

- Neither pool class guarantees a fixed or maximum loss. AMM liquidity, price divergence, arbitrage and market depth remain economic risks.
- The deployed profile is `PUBLIC` only. The treasury-only liquidity path has no live deployment.
- A pool still requires admitted assets, a valid calendar, seed funds and available swap liquidity before it can trade.
- Aggregator routing (1inch Pathfinder, 0x, Uniswap Labs routing) is subject to third-party review, live depth, and organic volume — deploying on the canonical `PoolManager` does not automatically enable aggregator routing.
- An independent third-party security review has not been completed. The contract suite and the 27-scenario loss-of-funds index are internal evidence, not a substitute for one.

---

## 🌊 Session Model

| Session | Code | Base LP fee | Flow limits |
|---|---|---|---|
| Pre-market | `PRE` | 0.30% | Tightest |
| Regular | `REGULAR` | 0.05% | Widest |
| After-hours | `POST` | 0.30% | Tight |
| Overnight | `OVERNIGHT` | 0.50% | Tight |
| Scheduled close | `CLOSED` | 1.00% | Finite episode budget |

A market-price pool trades in every session and needs no external feed. A checked pool follows a live external price while it is healthy and steps aside to its own market when it is not, with a 1% fee and the strictest caps while it does.

---

## 📚 Documentation & Ecosystem

| Document / Link | Contents |
|---|---|
| [`deployments/v7/mainnet-4663.json`](deployments/v7/mainnet-4663.json) | Live BELL v7.1 canonical Uniswap v4 manifest (10/10 Sourcify `exact_match`) |
| [`docs/v7-allowlist-submissions.md`](docs/v7-allowlist-submissions.md) | Uniswap Hooklist, Labs allowlist, 0x, 1inch & DefiLlama integration status |
| [`docs/integrations/submission-status.md`](docs/integrations/submission-status.md) | Ecosystem tracker (Uniswap Hooklist [`#12420`](https://github.com/Uniswap/hooklist/issues/12420), DefiLlama [`bell-pools`](https://defillama.com/protocol/bell-pools)) |
| [`docs/BELL-Developer-Brief-Final.md`](docs/BELL-Developer-Brief-Final.md) | Normative specification (hash-pinned) |
| [`docs/BELL-Implementation-Plan-Final.md`](docs/BELL-Implementation-Plan-Final.md) | Milestone and task plan (hash-pinned) |
| [`docs/CURRENT-STATE.md`](docs/CURRENT-STATE.md) | Historical mainnet snapshot, deployment notes, and evidence |
| [`docs/MAINNET-DEPLOY.md`](docs/MAINNET-DEPLOY.md) | Mainnet deployment runbook |
| [`docs/einstein-ant-launch.md`](docs/einstein-ant-launch.md) | ANT delegated-attestation launch & post-quantum renewal path |
| [`docs/runbooks/keeper.md`](docs/runbooks/keeper.md) | Worker design, crons and session windows |
| [`docs/runbooks/indexer.md`](docs/runbooks/indexer.md) | Directory indexing and subrequest budget |
| [`docs/runbooks/recovery.md`](docs/runbooks/recovery.md) | Recovery and closure procedures |
| [`evidence/deploy/`](evidence/deploy/) | Legacy manifests and verification records |

Live web surfaces: [bellstocks.tech](https://bellstocks.tech) · [Integrate & Lens SDK](https://bellstocks.tech/integrate) · [Protocol Contracts](https://bellstocks.tech/protocol) · [DefiLlama (`bell-pools`)](https://defillama.com/protocol/bell-pools)

## 🔎 Verify BELL onchain

Run the public, read-only verifiers from the repository root:

```bash
pnpm v7:check                                           # Verify v7.1 frozen source hashes
pnpm v7:verify-exact                                    # Verify v7.1 Sourcify exact_match onchain
node scripts/integrations/depth-snapshot.mjs --verify   # Reproduce live executable depth snapshot (legacy + v7.1)
pnpm verify:bell                                        # Legacy pool & session-fee onchain verifier
```

It reads Robinhood Chain Mainnet events and the rule-test ledger, checks each pool's hook permission bits, reports the latest observed swap fee by session, and writes a block-stamped `verify-output.json`. A missing rule-test receipt or a permission mismatch is reported as incomplete/failed; the script does not submit transactions.

The RPC must support historical `eth_getLogs` over the BELL factory and PoolManager history. Set `RH_MAINNET_RPC_SECONDARY` or `RH_MAINNET_ARCHIVE_RPC` if the public endpoint restricts log ranges. `INCOMPLETE` reports outstanding evidence without treating it as a pass; use `pnpm verify:bell -- --require-complete` when a nonzero exit is required for pending evidence.

---

## 🤝 Contributing

1. Read `docs/CURRENT-STATE.md` first — it is the source of truth for what is deployed.
2. Every change to policy constants must pass `pnpm policy:check`; the generated file is checked in.
3. Every ABI change must pass `pnpm abi:check`.
4. Contract changes require a test in `contracts/test/` and, for anything touching value movement, an entry in `LossOfFundsIndex.t.sol`.
5. Run `pnpm check` before opening a pull request.

---

## 📄 License

MIT

---

<div align="center">

**BELL Protocol** · Robinhood Chain Mainnet 4663

*Fees follow the session. Limits hold the line.*

</div>
