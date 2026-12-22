#!/usr/bin/env node
// Nest for Machines, owner side. Prints the two calls a machine's owner signs on their own HEPH account so the machine may pay straight into
// the owner's own Nest account (no contract of ours in the path; --deposit also works for the optional deposit-address layer). Prints only: nothing is sent and no key is read. The owner sends them from the wallet that owns the account.
//
//   node scripts/machines/owner-setup.mjs --machine 0xHEPHACCOUNT --nest 0xOWNERNEST --per-payment 5 --daily 25
//   --per-payment / --daily   USDG limits HEPH enforces on the machine's payments to your Nest (the owner's own cap)
//
// Why this works without a Bazaar listing: HephAccountV3 lets its owner pick any non-zero vendor id and add any address to it
// (setVendor, setVendorRecipient). The vendor's limits count against the account's daily limit, and an address belongs to one vendor only.
// Fleet Pro lists Bazaar vendors only, so these two calls are signed outside its vendor screen.
import { encodeFunctionData, stringToHex, parseAbi, isAddress, parseUnits } from 'viem';

const arg = (n, d) => { const i = process.argv.indexOf(`--${n}`); return i > 0 ? process.argv[i + 1] : d; };
const machine = arg('machine');
const deposit = arg('nest') ?? arg('deposit');
if (!isAddress(machine ?? '') || !isAddress(deposit ?? '')) throw new Error('--machine (HEPH account) and --nest (your own Nest account) must be addresses');
const perPayment = parseUnits(arg('per-payment', '5'), 6);
const daily = parseUnits(arg('daily', '25'), 6);
if (perPayment === 0n || perPayment > daily) throw new Error('need 0 < per-payment <= daily');

const VENDOR_ID = stringToHex('bell-nest', { size: 32 });
const abi = parseAbi([
  'function setVendor(bytes32 vendorId, uint256 perPayment, uint256 daily)',
  'function setVendorRecipient(bytes32 vendorId, address recipient, bool allowed)',
]);
const calls = [
  { name: 'setVendor', data: encodeFunctionData({ abi, functionName: 'setVendor', args: [VENDOR_ID, perPayment, daily] }) },
  { name: 'setVendorRecipient', data: encodeFunctionData({ abi, functionName: 'setVendorRecipient', args: [VENDOR_ID, deposit, true] }) },
];

console.log(`HEPH account (to):  ${machine}`);
console.log(`Nest (recipient):   ${deposit}`);
console.log(`vendor id:          ${VENDOR_ID}  ("bell-nest" as 32-byte text, the way HEPH Fleet Pro keys a vendor)`);
console.log(`limits:             ${arg('per-payment', '5')} USDG per payment, ${arg('daily', '25')} USDG per day`);
console.log('\nSign both from the account owner wallet, in this order:\n');
for (const c of calls) console.log(`${c.name}\n  to: ${machine}\n  data: ${c.data}\n`);
console.log('Or with cast (owner key on your own machine, never shared):');
console.log(`  cast send ${machine} "setVendor(bytes32,uint256,uint256)" ${VENDOR_ID} ${perPayment} ${daily} --rpc-url <robinhood-chain-rpc> --account <owner>`);
console.log(`  cast send ${machine} "setVendorRecipient(bytes32,address,bool)" ${VENDOR_ID} ${deposit} true --rpc-url <robinhood-chain-rpc> --account <owner>`);
console.log('\nSetVendor fails if the vendor limits would pass the account daily limit (AllocationExceedsDailyLimit): raise setDailyLimit first, or lower --daily.');
console.log('The machine then pays the deposit with its normal pay(); nothing else changes in HEPH. The robot software must be told to send those payments.');
