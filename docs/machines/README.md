# Nest for Machines

Status on 22 Dec 2026: the direct path (a machine pays straight into its owner's Nest, see "Primary path") is live and listed on HEPH's
Bazaar as BELL Nest: https://www.hephfleet.tech/bazaar/bell-nest. It has run with a team-owned machine and a team-owned Nest. The
deposit-address contracts are built and tested but not deployed. BELL is independent and not affiliated with HEPH or Robinhood. Stock tokens are not offered to U.S. persons.

## Deposit-address layer: what it does (optional, not deployed)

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

## Primary path (decision of 21 Dec, later): the machine pays straight into the owner's own Nest, no contract of ours

Re-thought before any deployment. The deposit-address layer below mostly repeats controls that HEPH and Nest already have: HEPH enforces
per-payment and daily limits per vendor and lets the owner switch a vendor off at once; Nest already refuses U.S. persons on its own page,
holds the money only in the owner's own account, and buys by the owner's plan. A plain USDG transfer into a NestAccount is what the sweep
did anyway. So the owner signs two calls on their own HEPH account (`setVendor`, `setVendorRecipient`, any non-zero vendor id) and the
machine's `pay()` sends USDG into the Nest: `node scripts/machines/owner-setup.mjs --machine <HEPH account> --nest <your Nest account>`
prints them (it sends nothing). Checked on a fork with the real machine and the real Nest (`test_fork_directPaymentFromRealMachineIntoRealNest`):
the Nest receives and values the payment, and HEPH still refuses a payment above the per-payment limit or to an unlisted address.
No deployment, no keeper, no admin key, and BELL never holds the money.

The robot side is `scripts/machines/machine-save.mjs`: the machine's session key signs `pay(Nest, amount)`, a relayer submits it through
the ERC-4337 EntryPoint and HEPH's paymaster takes the gas from the machine's USDG credit (the same operation as HEPH's own
`PayFromMachine` script). It checks every condition first and simulates before sending. `node scripts/machines/e2e-fork.mjs` rehearses the
whole path on a local fork with the real HEPH account, EntryPoint, paymaster and Nest (passes). The step-by-step for a real pilot is
`docs/machines/PILOT-RUNBOOK.md`.

What this gives up, stated plainly: no BELL-side pilot cap or pause (the pilot is limited by who we guide, and by the limits the owner sets
in HEPH); Nest's 5,000 USDG account cap is not checked on a plain transfer (anyone can already send USDG into a Nest that way, the owner's
HEPH daily limit is the practical bound); no on-chain statement hash. Fleet Pro shows Bazaar vendors only, so the two calls are signed
outside its vendor screen, and the robot software must be told to pay that address. A Bazaar listing is not needed.

## Optional layer: deposit address per machine (built, not deployed)

Use it only if a BELL-side cap, pilot list, pause or per-machine address is wanted. The sections above and below describe it.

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

## Bazaar, from HEPH's own code (read 21 Dec 2026)

Listed on 22 Dec 2026: https://www.hephfleet.tech/bazaar/bell-nest. Payment through the listing:
`0xc861fd405bdb83ad32946d5082f5744cd09fd4a22d0b6e59a4c242f461801b9b`. The notes below were written before applying.

- The listing categories are fixed (`compute`, `inference`, `voice`, `data`, `energy`, `other`); `other` exists, so a savings service has a place.
  Nothing in HEPH's repo, docs or application form forbids or mentions investment or savings services. The team reviews each application.
- A listing goes LIVE only with a proof transaction: a payment made by a machine's own account. The pilot produces exactly that.
- Their three live vendors (Texel, OffRouter, TensorGrid) are services a robot consumes, each with one payment address. Ours pays into the
  owner's own account, so a Bazaar listing would be unusual, and is optional. Fleet Pro keys a vendor as its id in text, 32 bytes; the tools here
  use `"bell-nest"` in that form, so machines set up for the pilot stay compatible with a later listing.
