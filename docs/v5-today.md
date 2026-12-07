# Closing Bell on mainnet: tonight's run

Deployed on 7 December 2026 (block 131,935,298 to 131,935,355), bound and locked, Sourcify match:

| Contract | Address |
| --- | --- |
| CloseRegistry | `0x60550cab912Ec7132CeDab638d258F349f4AEa58` |
| BellClosingAuction NVDA | `0xeeD1b85802a020037c0F96140a27C545F3e0ed3e` |
| BellClosingAuction ANT | `0x28e46AA4aF42ceAee09ED48Ddf86819Fa7A22cc9` |

Monday 7 December is a trading day, so the first close is tonight. The REGULAR session ends at 16:00 ET, which is **04:00 WIB on Tuesday 8 December**; the window opens at 03:50 WIB.

## What tonight can prove, and what it cannot

| Claim | Tonight | How |
| --- | --- | --- |
| V5-1 contracts cannot be changed | Partly: Sourcify says match, not exact (no metadata hash in the build) | done |
| V5-2 the window follows the calendar | Yes | probes at 03:49 and 04:01 WIB |
| V5-3 a real close cleared | Yes, on team orders | the backup orders |
| V5-4 an empty book is flagged | Yes, on ANT | samples, no orders |
| V5-5 halts are respected | No: a test halt needs the halt registry's signed call | another day |
| V5-6 an out-of-band order fails | Yes | probe inside the window |
| V5-7 the Specialist answers for the close | No: needs Specialist registry V2 deployed and a Specialist assigned | another day |
| V5-8 Upstairs reads the close | No: needs an ANT AUCTION close, and ANT has no fresh price | another day |
| V5-9 exits stay open | Yes | liquidity exit inside the window |

Tonight is day one of three. ANT cannot take orders: its attested price was last published on 1 December, and no window opens without a price from the last hour. It is still sampled, which gives V5-4.

## The whole night in three commands

1. The one transfer before the night. The buyer must be a different wallet from the seller, so send 2 USDG from the deployer to the Specialist test wallet:

```
node scripts/v5/close-ops.mjs transfer --stock NVDA --token usdg --amount 2 --to 0xbF7D95961719e9dD20079E1929218aff6d69376e --key RH_MAINNET_DEPLOYER_PRIVATE_KEY --broadcast
```

2. Check the balances and read the schedule. This sends nothing and waits for nothing:

```
node scripts/v5/run-close-day.mjs --plan
```

3. Start the night and leave the terminal open and the computer awake until about 04:05 WIB. It arms both auctions when the market opens at 21:30 WIB, then does every step at its second:

```
node scripts/v5/run-close-day.mjs --broadcast --fund
```

It sends: arm, three probes that must revert, the buy and the sell from two wallets, a pool sample a minute on NVDA and ANT, the liquidity exit of position 7 through the PositionManager, settle, claim. At the end it rebuilds `evidence/v5/proof.json`. A step that fails is logged and the rest still run. Afterwards, commit `evidence/v5` and `apps/web/components/v5/v5-proof.json`.

The orders are team orders, and the proof says so. Without `--no-burn` the script removes all liquidity of position 7 (the NVDA test registry's position); add `--no-burn` to keep it and leave V5-9 for another day.

If the computer sleeps, settle has to be sent by hand within 15 minutes of 04:00 WIB: `node scripts/v5/close-ops.mjs settle --stock NVDA --key RH_MAINNET_DEPLOYER_PRIVATE_KEY --broadcast`. After that, `refund` opens full refunds and records the day as NO_CLOSE.

## By hand instead

`node scripts/v5/close-ops.mjs` has `status`, `arm`, `sample`, `settle`, `refund`, `order`, `backup`, `claim`, `transfer` and `probe`. Each sends only with `--broadcast`.
