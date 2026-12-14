# BELL Perps end-to-end test, testnet (14 Dec 2026)

| Track | Where | Driven by |
| --- | --- | --- |
| Everyday use | main instance (`evidence/deploy/perps-testnet-46630.json`), mirrored mainnet prices, keeper Worker | the `/perps` page with a test wallet, and `scripts/perps/testnet-lifecycle.mjs` |
| Edge cases | fast copy (`e2e-deployment.json`), scripted prices | `scripts/perps/e2e-scenario.mjs`, results in `e2e.json` |

The fast copy (`scripts/perps/build-fast.mjs`) differs from the real contracts only in its waits: prints every
5 minutes, vault withdrawal after 10 minutes, stale after 15 minutes, settlement after 1 hour. The real values
are 1 hour, 24 hours, 3 hours and 7 days. It is not deployed to mainnet.

## Passed on chain

- Fast copy: 24 of 24 checks, books balanced on all 147 checks. Deposit, caps, leverage limit, pause,
  cancel, limit refund, breaker refund, breaker blocking liquidation, liquidations (long and short),
  increase, partial close, profit cap, add and remove margin, full close, LP withdrawal (refused while
  reserved, paid later), quiet oracle, settlement.
- Main instance, 13 Dec: LP deposit, long, short, both closes.
- `/perps`: connect, faucet, approve, open long and short, cancel, LP deposit, add margin, close,
  remove margin. All orders filled by the keeper Worker without a local script.
- Unit, invariant, replay and fork tests: 34 passed.

## Found and fixed while testing

- The page had no way to remove margin.
- Pending orders did not say which market or side, and LP deposits and withdrawals were not listed.
- "Liquidation near" showed a near-zero price when no price can liquidate the position.
- The card bracket turned into white slabs seen from the side.
- The keeper only settled markets listed in its deployment file; it now asks the chain.

## Behaviour to remember before mainnet

- While a market with open positions has no print, vault deposits and withdrawals wait. If the index
  never returns, they clear after settlement (7 days), or the order expires after 24 silent slots.
- A withdrawal is refused (shares returned) while open positions need the funds.

## Not covered on chain

- The claimable path for a recipient that cannot receive USDG: unit tests only.
- The 24-hour withdrawal delay itself on the main instance: order #10 matures 15 Dec, about 04:00 UTC.
- Funding and borrow amounts were not checked against the formula on chain (the test suite does).
