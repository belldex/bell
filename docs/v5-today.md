# Closing Bell on mainnet: tonight's run

Monday 7 December 2026 is a trading day, so the first close can happen tonight. The REGULAR session ends at 16:00 ET, which is **04:00 WIB on Tuesday 8 December**. The window opens at 03:50 WIB. Everything below is a command for you to run from the BELL folder: nothing here is sent by a script on its own, and each command that sends is a dry run until you add `--broadcast`.

## What tonight can prove, and what it cannot

| Claim | Tonight | How |
| --- | --- | --- |
| V5-1 contracts cannot be changed | Yes, as a match; exact only if Sourcify reproduces the build | step 3 |
| V5-2 the window follows the calendar | Yes | two probes, 03:49 and 04:01 WIB |
| V5-3 a real close cleared | Yes, on team orders | step 5 |
| V5-4 an empty book is flagged | Yes, on ANT | three samples, no orders |
| V5-5 halts are respected | No: a test halt needs the halt registry's signed call | another day |
| V5-6 an out-of-band order fails | Yes | one probe inside the window |
| V5-7 the Specialist answers for the close | No: it needs the Specialist registry V2 deployed and a Specialist assigned | another day |
| V5-8 Upstairs reads the close | No: it needs an ANT AUCTION close, and ANT has no fresh price | another day |
| V5-9 exits stay open | Yes | step 5 |

The brief's "three trading days in a row" cannot be met tonight: tonight is day one. Repeat steps 4 to 6 on Tuesday and Wednesday.

ANT cannot take orders tonight: its attested price was last published on 1 December, and no window opens without a price from the last hour. It can still be sampled, and that gives V5-4.

## 1. Fund the deployer

Send about 0.0005 ETH on Robinhood Chain to `0x6C3659988bd5f9E94F927B3FD7d0Ee3746f8d399`. Check:

```
node scripts/v5/deploy-closing-bell.mjs
```

It prints the cost, the balance and `dry run: nothing sent`. Go on when the balance is above the cost plus 30 percent.

## 2. Deploy

```
node scripts/v5/deploy-closing-bell.mjs --broadcast
```

Six transactions: the registry, two auctions, two bindings, one lock. It writes `evidence/v5/deploy.json`.

## 3. Verify on Sourcify

For each address in `evidence/v5/deploy.json`:

```
node scripts/einstein/verify-exact.mjs <registry address> contracts/out/CloseRegistry.sol/CloseRegistry.json
node scripts/einstein/verify-exact.mjs <NVDA auction address> contracts/out/BellClosingAuction.sol/BellClosingAuction.json
node scripts/einstein/verify-exact.mjs <ANT auction address> contracts/out/BellClosingAuction.sol/BellClosingAuction.json
```

## 4. Put the tokens where the orders will come from

The deployer holds the USDG and the NVDA. A second wallet must hold the USDG for the buy, so two different wallets place the two orders. Send 2 USDG to the Specialist test wallet:

```
node scripts/v5/close-ops.mjs transfer --stock NVDA --token usdg --amount 2 --to 0xbF7D95961719e9dD20079E1929218aff6d69376e --key RH_MAINNET_DEPLOYER_PRIVATE_KEY --broadcast
```

## 5. The night, in WIB

The market opens at 21:30. After that `arm` works (anyone can call it, any time before 04:00):

| Time | Command |
| --- | --- |
| from 21:30 | `node scripts/v5/close-ops.mjs arm --stock NVDA --key RH_MAINNET_DEPLOYER_PRIVATE_KEY --broadcast` and the same with `--stock ANT` |
| 03:49 | `node scripts/v5/close-ops.mjs probe --stock NVDA --kind tooEarly --key RH_MAINNET_DEPLOYER_PRIVATE_KEY --broadcast` |
| 03:50 | `node scripts/v5/close-ops.mjs status --stock NVDA`, then `backup`: `node scripts/v5/close-ops.mjs backup --stock NVDA --buy-key SPECIALIST_2_PRIVATE_KEY --sell-key RH_MAINNET_DEPLOYER_PRIVATE_KEY --usdg 1 --broadcast` |
| 03:50, 03:51, 03:52 | `node scripts/v5/close-ops.mjs sample --stock ANT --key RH_MAINNET_DEPLOYER_PRIVATE_KEY --broadcast`, one a minute, and the same for NVDA |
| 03:53 | `node scripts/v5/close-ops.mjs probe --stock NVDA --kind outOfBand --key RH_MAINNET_DEPLOYER_PRIVATE_KEY --broadcast` |
| 03:56 | `node scripts/ops/burn-position.mjs --token 7 --key LP_TEST_PRIVATE_KEY --broadcast` (takes the liquidity out through the PositionManager, no hook call: V5-9, then put its hash in `evidence/v5/inputs.json` as `removeLiquidityTx`) |
| 04:00 | the market closes |
| 04:01 | `node scripts/v5/close-ops.mjs probe --stock NVDA --kind tooLate --key RH_MAINNET_DEPLOYER_PRIVATE_KEY --broadcast` |
| 04:02 | `node scripts/v5/close-ops.mjs settle --stock NVDA --key RH_MAINNET_DEPLOYER_PRIVATE_KEY --broadcast` and the same with `--stock ANT`. Settle has to be sent within 15 minutes of the close. |
| 04:05 | `node scripts/v5/close-ops.mjs claim --stock NVDA --key RH_MAINNET_DEPLOYER_PRIVATE_KEY --broadcast` |

If the orders do not clear, check `status` before the close. The two limits sit a tenth of a percent either side of the reference, so they cross.

## 6. The proof

```
node scripts/v5/verify-v5.mjs --rpc <your archive RPC URL> --write
```

Commit `evidence/v5/` and `apps/web/components/v5/v5-proof.json`, and the page shows what the chain holds. A claim that is not there stays pending.
