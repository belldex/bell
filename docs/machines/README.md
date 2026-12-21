# Nest for Machines (in build)

Status on 21 Dec 2026: contracts, tests, keeper script and deploy script are in the repository. Nothing is deployed, nothing is live, and
HEPH has not been contacted. BELL is independent and not affiliated with HEPH or Robinhood. Stock tokens are not offered to U.S. persons.

## What it does

A HEPH machine pays plain USDG to a deposit address. Anyone may call `sweep()` on that address; it moves the USDG into the machine
owner's own BELL Nest account, and Nest buys the owner's planned stock at the closing auction. The stock lands only in the owner's Nest,
never with the machine, and only the owner can withdraw (Nest's two-key withdraw).

## Contracts (`contracts/src/machines`)

| Contract | Job |
| --- | --- |
| `MachineDepositFactory` | Pilot list, registration, deposit-address prediction, pilot total, `sweepMany` for keepers. |
| `MachineDeposit` | One minimal proxy per (owner, machine). Holds the machine's USDG until swept, refunded or withdrawn. |

Registration (`registerMachine(machine)`) needs: the owner is on the pilot list, `HephAccount.owner()` is the caller, the HEPH
`MachineRegistry` lists that account with the same address as operator, and the owner already has a Nest. The deposit address is
`depositAddressOf(owner, machine)` and is known before registering.

## Where money can go

From a deposit address USDG can only reach: the owner's Nest (`sweep`), the machine account it came from (`refundToMachine`), or the
owner (`withdraw`). The admin has one power: add or remove owners on the pilot list. Removing an owner lets anyone refund that owner's
deposits to the machines; it never moves money by itself.

## Limits (pilot, set at deployment and immutable)

- Minimum sweep 1 USDG; at most 25 USDG per machine per UTC day; 1,000 USDG swept in total.
- `sweep` also stops at Nest's own 5,000 USDG account cap, because a plain transfer into a Nest skips that check.

## If the machine changes hands on HEPH

`HephAccountV3.transferOwnership` exists. After a transfer the deposit stops sweeping (`OwnerChanged`), anyone can refund its USDG to
the machine account, and the old owner can no longer withdraw USDG from it (found in review on 21 Dec, fixed and tested). Other stray
tokens stay withdrawable by the old owner. The new owner registers their own deposit address. HEPH's `pay` also stops working until the
new owner is registered as operator in the HEPH registry.

## Tests

`FOUNDRY_PROFILE=machines forge test --root contracts` (CI: `.github/workflows/machines.yml`): 32 unit and fuzz tests, 8 tests through the
real Nest contracts. The two fork tests (`MachineFork.t.sol`) need a live RPC: add `--rpc-url`.

## Keeper

`scripts/machines/sweep-keeper.mjs` plans by default; `--key MACHINES_KEEPER_PRIVATE_KEY --broadcast` sends `sweepMany`. The workflow
`.github/workflows/machines-keeper.yml` stays off until the repository variable `MACHINES_FACTORY` is set.

## Deploy (not done)

`contracts/script/machines/DeployMachines.s.sol` refuses to run without `MACHINES_BROADCAST=yes` and a typed confirmation sentence. Fork
simulation: about 2.16M gas. After deployment: Sourcify exact match, then fill the factory address and block in the repository variables.
Build is reproducible: two clean builds give the same runtime bytecode (checked 21 Dec).

## Not claimed

No external audit. The review above was done by the BELL team.
