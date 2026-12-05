# Protocol revenue: how it is counted

Page: `bellstocks.tech/revenue`. Source of every number: `evidence/revenue/proof.json`.

```
node scripts/revenue/verify-revenue.mjs            # rebuild the committed snapshot from the public RPC and compare
node scripts/revenue/verify-revenue.mjs --write    # take a new snapshot
```

The script has no dependencies and uses no keys. The public RPC limits the request rate, so a run takes several minutes. Some Indonesian internet providers redirect the public RPC host to a filter page; use a VPN or `--rpc` with another endpoint there. The workflow `Revenue daily snapshot` takes a new snapshot every day at 02:23 UTC and deploys the page.

## Counted

- Pool service fee: a `ServiceFeePaid` event of a listed BellPoolFactory with the matching USDG transfer in the same transaction.
- Upstairs block fee: a `BlockPrint` with `feeUsdg` and the matching transfer.

Everything else into a fee address is listed as unclassified. Specialist slashes and burned BELL are listed apart and are not revenue. Swap fees go to LPs.

## Answers to the brief's open questions

- The 49 USDG service fee goes to `0x58Cd82a008cB9a6c0c605991b40a09BD6aa1a6fC` in all eleven factory versions listed in `config/revenue/config.json`.
- No pool created through those factories skipped the fee: every `PoolCreated` has a `ServiceFeePaid` in the same transaction.
- Upstairs fees go to the deployer `0x6C3659988bd5f9E94F927B3FD7d0Ee3746f8d399`, set immutably at deployment.
- The team wallet list is `teamWallets` in `config/revenue/config.json`. A wallet not on it is tagged outside.

## Open

- `0x9DD870c897eed485DD030E5C2082437354D15fb0` received part of what left the service fee address. It is not on the team list because its owner has not confirmed it. It is not a payer, so no revenue figure depends on it.
- Money received is counted even when it was later sent out again; the outgoing transfers are listed on the page.
