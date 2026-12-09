# BELL v6: Nest — Long-Term Accounts at the Close (Design Spec)

Date: 2026-12-09  
Status: Approved for end-to-end build (local + fork verification + dry-run deploy; mainnet broadcast gated on explicit sign-off)

## 1. Purpose and Scope

Nest is a personal, non-custodial, unpooled long-term account for tokenized stocks on Robinhood Chain (`chainId = 4663`). Each owner deploys their own immutable smart account (`NestAccount`), sets a recurring contribution and target allocation plan, funds it with USDG, executes buys and drift-triggered rebalances exclusively through BELL's official on-chain closing auction (`BellClosingAuction` / `CloseRegistry`), and protects all withdrawals with two-key post-quantum security (ECDSA wallet + SHRINCS hash-based signature, plus a 72-hour SHRINCS-only escape hatch).

### Explicit Non-Goals & Compliance Guardrails
- **Unpooled & non-custodial:** One `NestAccount` per wallet. BELL never custodies or mixes resting user funds.
- **User-directed only:** No model portfolios, recommendations, or default stock weights.
- **Eligibility:** Not offered to U.S. persons or jurisdictions excluded by the stock token issuer.
- **Naming:** Never label Nest as a pension, retirement plan, or 401(k).
- **Disclosures:** Explicitly state unaudited status until audited, pricing sourced strictly from BELL's on-chain close, and past values do not promise future values.

## 2. Smart Contract Architecture

All three contracts live under `contracts/src/nest/` and compile under an isolated Foundry profile `[profile.nest]` with `solc_version = "0.8.26"`, `bytecode_hash = "ipfs"`, `cbor_metadata = true` so every deployed contract achieves **Sourcify exact match** (`N1`) without altering legacy build profiles. None of the contracts have an owner, admin, pause switch, or proxy slot.

### 2.1 `ShrincsTwoKey.sol` (Abstract Reusable Module)
Extracted cleanly from the battle-tested two-key logic of `EinsteinVault.sol` (without modifying the deployed `EinsteinVault.sol`):
- Consumes the live `HashSigVerifier` (`0x0A02a186b905C9905DbA5Bba53882199821F794e`, pointing to SHRINCS `0x0491db4e64856e94e1ad3c33f49c351530b83107`).
- Stores a single owner's `Key { commitment, recovery, maxLeaves, nextLeaf, version, nonce }`, `Escape { to, readyAt, keyVersion }`, and `Change { commitment, recovery, maxLeaves, readyAt }`.
- Preserves all safety invariants:
  - `MIN_LEAVES = 32`, `MAX_LEAVES = 4096`, `RESERVED_LEAVES = 16`.
  - `ESCAPE_DELAY = 72 hours`, `CHANGE_DELAY = 48 hours`.
  - One-time sequential leaves (`leaf >= nextLeaf`), forward skipping permitted, `commitmentUsed` replay protection.
  - `startEscape` (SHRINCS alone, permissionless relay) → `finalizeEscape` after 72h to fixed `recovery`.
  - `startExhaustedEscape` (no signature needed once `nextLeaf > maxLeaves`) so funds can never be locked.
  - `cancelEscape`, `queueKeyChange`, `cancelKeyChange` require both keys (ECDSA owner + SHRINCS).
  - EIP-712 domain bound to `("BELL Nest", "1", block.chainid, address(this))`.

### 2.2 `NestFactory.sol`
Immutable factory deploying one `NestAccount` per wallet:
- Constructor pins immutable `USDG`, `CLOSE_REGISTRY`, `ASSET_REGISTRY`, `VERIFIER`, `ROUTER`, `ACCOUNT_CAP_USDG` (`5_000_000_000` = 5,000 USDG in 6 decimals).
- `create(bytes32 pqKeyCommitment, address recoveryAddress, uint32 maxLeaves) external returns (address account)`:
  - Reverts `NestAlreadyExists` if `nestOf[msg.sender] != address(0)`.
  - Deploys a fresh `NestAccount` bound to `msg.sender`, `ROUTER`, and the owner's SHRINCS key.
  - Records `nestOf[msg.sender] = account`, `isNest[account] = true`, appends to `allNests`.
  - Emits `NestCreated(owner, account, pqKeyCommitment, recoveryAddress, maxLeaves)`.
- Note: To break the circular dependency between `NestFactory` and `NestCloseRouter` while keeping both 100% immutable and ownerless, `NestFactory` deploys `NestCloseRouter` inside its own constructor (passing `address(this)` as `FACTORY`), exposing `NestCloseRouter public immutable ROUTER`. Zero post-deploy setter, zero owner!

### 2.3 `NestAccount.sol`
Personal, unpooled smart account holding one user's USDG and stock tokens:
- Inherits `ShrincsTwoKey`.
- Immutable links: `OWNER`, `FACTORY`, `ROUTER`, `USDG`, `CLOSE_REGISTRY`, `ASSET_REGISTRY`, `ACCOUNT_CAP_USDG`.
- **Plan management (ECDSA wallet alone, 24-hour timelock):**
  ```solidity
  struct Plan {
      uint256 contributionUsdg; // spent per scheduled execution (USDG 6 decimals)
      uint8   cadence;          // 1 = WEEKLY (first trading day of ET week), 2 = DAILY (every trading day)
      address[] assets;         // 1..5 unique assets, each admitted in AssetRegistry & bound in CloseRegistry
      uint16[]  weightsBps;     // sum == 10_000, each > 0
      uint16  driftBps;         // rebalance threshold in bps (0 = disabled, suggested 500, max 5_000)
  }
  ```
  - `queuePlan(Plan calldata plan)` validates: `1 <= assets.length <= 5`, unique assets, each `ASSET_REGISTRY.descriptorIdForToken(asset) != bytes32(0)` and `CLOSE_REGISTRY.auctionOf(asset) != address(0)`, `weightsBps.length == assets.length`, sum `== 10_000`, `cadence` in `{1, 2}`, `driftBps <= 5_000`.
  - First plan or updates take effect after `PLAN_DELAY = 24 hours` via permissionless `activatePlan()` (prevents a stolen ECDSA key from instantly redirecting contributions).
- **Deposits (wallet alone, enforces 5,000 USDG cap):**
  - `depositUsdg(uint256 amount)` pulls USDG from `OWNER` (or anyone? Spec says owner deposits USDG; restrict to `OWNER` so nobody can grief-fill someone's cap).
  - Computes `accountValueUsdg()` = `usdgBalance + sum_i(tokenBalance_i * closePrice_i / 10^decimals_i)` where `closePrice_i` is `latestAuctionClose(asset).price` (falling back to `latestClose(asset).price` if no auction print yet, scaled to USDG 6 decimals).
  - Reverts `AboveCap(newValue, ACCOUNT_CAP_USDG)` if `newValue > ACCOUNT_CAP_USDG`.
  - Emits `UsdgDeposited(amount, newValue)`.
- **Router-only close execution hooks (cannot move funds anywhere except back to `NestAccount` via `ROUTER`):**
  - `pullForClose(address token, uint256 amount)` callable ONLY by `ROUTER`: transfers `token` to `ROUTER` for immediate submission to `BellClosingAuction`.
  - `recordCloseSettlement(uint32 tradingDay, address asset, bool isBuy, uint256 spentAmount, uint256 receivedAmount, uint256 feeUsdg, uint256 clearingPrice18)` callable ONLY by `ROUTER`: updates `lastExecutedDay` / `lastExecutedWeek` and emits `CloseExecuted(...)`.
  - `recordSkip(uint32 tradingDay, address asset, uint8 reason)` callable ONLY by `ROUTER`: emits `ExecutionSkipped(tradingDay, asset, reason)`.
- **Withdrawals (Two keys: ECDSA owner + SHRINCS signature):**
  - `withdraw(address asset, uint256 amount, address to, uint256 deadline, bytes calldata pqSignature)` transfers `amount` of `asset` (USDG or any held stock token) to `to`.
  - Reverts if caller != `OWNER` or SHRINCS verification fails (`N7`, `N8`).
  - Emits `Withdrawn(asset, amount, to, leaf)`.
- **Escape hatch (SHRINCS alone after 72h, or exhausted-leaf escape):**
  - `finalizeEscape(address[] calldata assets)` sweeps full balances of `USDG` + all specified/plan assets strictly to `escape.to` (`recovery`).

### 2.4 `NestCloseRouter.sol`
Immutable, ownerless, zero-resting-balance close aggregator:
- Immutable links: `FACTORY`, `USDG`, `CLOSE_REGISTRY`, `FEE_RECIPIENT`, `FEE_BPS` (`5` = 0.05%).
- **Batching without pooling or internal netting (`N2`, `N3`, `N4`, `N5`, `N6`):**
  - `submitBatch(address asset, address[] calldata accounts, uint160 buyLimitX96, uint160 sellLimitX96)`:
    1. Resolves `BellClosingAuction auction = BellClosingAuction(CLOSE_REGISTRY.auctionOf(asset))`.
    2. Verifies `auction.currentStage() == OPEN` and cycle has not already been submitted by this router.
    3. For each unique `NestAccount` (verified `FACTORY.isNest(account)`):
       - Checks active plan, cadence eligibility (`WEEKLY`: new ET week vs `lastExecutedWeek`, `DAILY`: new `tradingDay` vs `lastExecutedDay`), and `asset` membership in plan.
       - Computes deterministic per-account leg for `asset`:
         - Valuates all plan assets at `CloseRegistry.latestAuctionClose(a).price` (skipping cleanly with `REASON_NO_CLOSE_PRICE` if a rebalance needs a price that doesn't exist yet).
         - Checks drift: if any asset `|currentWeightBps - targetWeightBps| > driftBps`, computes cash-flow-aware target delta for each asset: `targetUsdg = (portfolioUsdg + contributionUsdg) * weightBps / 10_000`; positive delta → BUY USDG amount, negative delta → SELL base token amount.
         - If no drift breach: pure contribution buy `contributionUsdg * weightBps / 10_000`.
         - If account lacks USDG for scheduled contribution → calls `account.recordSkip(day, asset, REASON_LOW_BALANCE)` and skips cleanly.
       - Accumulates buy USDG amounts into `buyShares[]` and sell base amounts into `sellShares[]`.
       - Pulls exact tokens from each participating `NestAccount` via `pullForClose`.
    4. If `totalBuyUsdg >= auction.MIN_ORDER_SIZE_QUOTE`: approves and submits **1 aggregated BUY order** to `auction.submitOrder(true, totalBuyUsdg, buyLimitX96)`. (If below minimum, immediately returns pulled USDG to each `NestAccount` and records `REASON_BELOW_MIN_ORDER`.)
    5. If `totalSellBase >= auction.MIN_ORDER_SIZE_BASE`: approves and submits **1 aggregated SELL order** to `auction.submitOrder(false, totalSellBase, sellLimitX96)`. (If below minimum, immediately returns pulled base tokens and records `REASON_BELOW_MIN_ORDER`.)
    6. Stores immutable per-`(asset, cycleId)` batch ledger (`buyOrderId`, `sellOrderId`, `tradingDay`, participant shares).
  - `distributeBatch(address asset, uint64 cycleId)` (permissionless, callable once `auction` cycle is finalized/settled/refunded):
    1. Calls `auction.claimUnfilled(cycleId, orderId)` for submitted buy and/or sell orders (idempotent if already claimed).
    2. Reads `ClosePrint memory cp = CLOSE_REGISTRY.closeOn(asset, batch.tradingDay)`.
    3. **Non-auction close guard (`N4`):** If `cp.source != SOURCE_AUCTION` (`FALLBACK_TWAP`, `HALTED`, or `NO_CLOSE`), asserts zero fill, charges **0 fee**, refunds 100% of every participant's exact input directly back to their `NestAccount`, and calls `account.recordSkip(tradingDay, asset, reason)` (`REASON_FALLBACK_CLOSE` or `REASON_HALTED_CLOSE`).
    4. **Auction close settlement (`N3`, `N5`, `N6`):**
       - Reads `(baseFill, quotePayout, quoteRefund)` from `auction.allocation(cycleId, orderId)`.
       - **Buy side:** Pro-rata split of `baseFill` and unfilled `quoteRefund` across `buyShares[]` (last participant absorbs 1–N wei rounding remainder so `sum == total`, zero dust trapped in router).
         - Protocol fee (`5 bps`): computed on filled USDG value (`filledQuote = inputUsdg - refundedUsdg`); collected in base token (`baseFee = baseFill * FEE_BPS / 10_000`, sent to `FEE_RECIPIENT`) OR in USDG?
         - **Clean improvement:** Collect the 5 bps fee in **USDG** so `/revenue` (which tracks USDG inflows to `FEE_RECIPIENT`) counts Nest revenue cleanly with zero token-conversion noise!
           - On BUY: reserve `maxFee = buyAmount * 5 / 10_000` (or deduct 5 bps from the Nest's `contributionUsdg` *only on the filled proportion* when settling; hold the tiny 5 bps USDG buffer alongside the batch, send `filledUsdg * 5 / 10_000` to `FEE_RECIPIENT`, and refund any unused fee buffer back to each `NestAccount`!).
           - On SELL: deduct `quotePayout * 5 / 10_000` directly from the received USDG `quotePayout`, send to `FEE_RECIPIENT`, and split net `quotePayout - fee` + unfilled `baseRefund` pro-rata back to each `NestAccount`!
           - Result: **100% of protocol fees arrive in USDG at `FEE_RECIPIENT`**, **0 fee on refunded/unfilled/fallback/halted orders**, and **exact zero resting balance in `NestCloseRouter`** after `distributeBatch()`!
       - Calls `account.recordCloseSettlement(...)` for each participant and marks batch distributed.

## 3. Proof Package (`N1`–`N9`) & Statement Verifier

- `scripts/nest/verify-nest.mjs`:
  - Pure read-only replay script over any public RPC (or local Anvil / fork) that scans `NestFactory`, `NestAccount`, `NestCloseRouter`, `CloseRegistry`, and `BellClosingAuction` logs.
  - Rebuilds per-account daily JSON statements (`evidence/nest/statements/<address>.json`): holdings per asset valued at official close, total USDG value, day-over-day change, contributions/buys/sells/rebalances with tx hashes, fees paid, and skipped executions with reasons.
  - Verifies all 9 claims `N1`–`N9` and outputs `evidence/nest/proof.json` (plus copies summary JSON for web app rendering).
- `scripts/nest/deploy-nest.mjs`: dry-run by default (verifies live `CloseRegistry`, `AssetRegistry`, `HashSigVerifier`, `USDG`, estimates gas); requires `--broadcast` to deploy.
- `scripts/nest/nest-ops.mjs`: CLI for creating a Nest with real SHRINCS keys, queuing/activating plans, depositing USDG, submitting/distributing close batches, and executing 2-key withdrawals / escapes.

## 4. Web Application (`apps/web`)

Compatible with Next.js static export (`output: 'export'`, `trailingSlash: true`), matching BELL's dark editorial control-room aesthetic (`v5` / `einstein` CSS system):
- `/nest` (`apps/web/app/nest/page.tsx`):
  - Product overview ("Long-term accounts at the close"), 1-week lifecycle diagram, architecture & fee schedule, live **N1–N9 Proof Scoreboard**, interactive Nest planner / live RPC statement lookup input, and all 5 compliance disclosures.
- `/nest/[address]` (`apps/web/app/nest/[address]/page.tsx`):
  - Daily statement ledger rebuilt from verified JSON / live RPC: holdings at official close, NAV in USDG & delta, fills/rebalances with Blockscout tx links, fees paid, skipped execution reasons, and raw JSON export.
  - `generateStaticParams()` pre-renders sample/verified Nest statement routes so static export builds cleanly, plus client-side RPC hydration for any valid `0x` Nest address.

## 5. Verification Strategy

1. **Solidity TDD (`forge test --profile nest`):**
   - Unit tests for `ShrincsTwoKey`, `NestFactory`, `NestAccount`, `NestCloseRouter` covering every error path, timelock (24h plan, 48h key change, 72h escape), cap (5,000 USDG), pro-rata rounding dust, partial fills, fallback/halt refunds, drift rebalance, and zero-resting-balance invariant.
   - Multi-week stateful test: 2+ Nests across **4 weekly contributions** on **2 stocks (NVDA & ANT)** with drift-triggered rebalance, fallback day, halted day, and 2-key withdrawal.
   - Mainnet fork test against live Robinhood Chain (`4663`) verifying real `CloseRegistry`, `AssetRegistry`, `HashSigVerifier`, and `BellClosingAuction` compatibility.
2. **Verifier & Dry-Run Checks:**
   - Run `verify-nest.mjs` against a real local Anvil simulation executing the full 4-week lifecycle and assert **N1–N9** logic and exact statement rebuild.
   - Run `deploy-nest.mjs` (dry-run, zero broadcast) against live Robinhood Chain RPC to verify constructor bindings and gas estimate.
3. **Web Build Verification:**
   - `pnpm --filter @bell/web build` succeeds cleanly with zero TypeScript or static-export errors.
