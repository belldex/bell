#!/usr/bin/env node
/**
 * Deploys Clock Relay: receiver on the destination chain, sender on Robinhood Chain, then sets the 2 DVN config on both sides and
 * gives up the config delegate. Dry run unless --broadcast. Each step is skipped when the chain already shows it done.
 *
 *   node scripts/clock-relay/deploy.mjs [--dst base] [--max-age 900] [--confirmations 15] [--broadcast]
 *
 * Needs CLOCK_RELAY_PRIVATE_KEY in .env (a wallet used only for this), ETH on Robinhood (gas) and on the destination chain (gas),
 * and run `forge build` in contracts/ first.
 */
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { createPublicClient, createWalletClient, http, parseAbi, encodeAbiParameters, getContractAddress, getAddress, formatEther } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';

const arg = (n, d) => { const i = process.argv.indexOf(`--${n}`); return i > 0 ? process.argv[i + 1] : d; };
const broadcast = process.argv.includes('--broadcast');
const env = {};
for (const l of readFileSync('.env', 'utf8').split(/\r?\n/)) { const m = l.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/); if (m) env[m[1]] = m[2].trim().replace(/^['"]|['"]$/g, ''); }
const key = env.CLOCK_RELAY_PRIVATE_KEY; if (!key) { console.error('CLOCK_RELAY_PRIVATE_KEY missing in .env'); process.exit(1); }
const acct = privateKeyToAccount(key.startsWith('0x') ? key : `0x${key}`);

// Facts read from the chain and LayerZero's docs and metadata on 30 Nov 2026.
const RH = { eid: 30416, chainId: 4663, rpc: env.RH_MAINNET_RPC_SECONDARY, endpoint: '0x6F475642a6e85809B1c36Fa62763669b1b48DD5B', sendLib: '0xC39161c743D0307EB9BCc9FEF03eeb9Dc4802de7', calendar: '0x77813F7A761bfa5722DC5ee1a6E5b4B849D49003', halts: '0xc7cD9dd031989536EfFB999BcA4cCc92e03F6A1B',
  dvns: ['0xd01ae6905d48315f7be10c7330aecf8360ef5b12' /* LayerZero Labs */, '0x2832b240200c13d02250ec39bd0c20c199757891' /* Paxos */] };
const DST = { base: { eid: 30184, chainId: 8453, rpc: 'https://base-rpc.publicnode.com', endpoint: '0x1a44076050125825900e736c501f859c50fE728c', receiveLib: '0xc70AB6f32772f59fBfc23889Caf4Ba3376C84bAf',
  dvns: ['0x9e059a54699a285714207b43b055483e78faac25' /* LayerZero Labs */, '0x4fb4d1a9d7197248bce8954dd9d3427b944fb97f' /* Paxos */] } }[arg('dst', 'base')];
const maxAge = BigInt(arg('max-age', '900')); const conf = BigInt(arg('confirmations', '15')); const receiveGas = BigInt(arg('receive-gas', '300000')); // lzReceive measured at about 199k gas on Base, so 120k ran out of gas
const sortAsc = (a) => a.map((x) => x.toLowerCase()).sort((x, y) => (BigInt(x) < BigInt(y) ? -1 : 1));

const art = (n) => JSON.parse(readFileSync(`contracts/out/${n}.sol/${n}.json`, 'utf8'));
const S = art('ClockRelaySender'); const R = art('ClockRelayReceiver');
const pcR = createPublicClient({ transport: http(RH.rpc) }); const pcD = createPublicClient({ transport: http(DST.rpc) });
const wcR = createWalletClient({ account: acct, transport: http(RH.rpc) }); const wcD = createWalletClient({ account: acct, transport: http(DST.rpc) });
const epAbi = parseAbi(['function setConfig(address oapp,address lib,(uint32 eid,uint32 configType,bytes config)[] params)', 'function getConfig(address oapp,address lib,uint32 eid,uint32 configType) view returns (bytes)', 'function delegates(address) view returns (address)']);
const ulnT = 'tuple(uint64 confirmations,uint8 requiredDVNCount,uint8 optionalDVNCount,uint8 optionalDVNThreshold,address[] requiredDVNs,address[] optionalDVNs)';
const ulnEnc = (dvns) => encodeAbiParameters([{ type: 'tuple', components: [{ name: 'confirmations', type: 'uint64' }, { name: 'requiredDVNCount', type: 'uint8' }, { name: 'optionalDVNCount', type: 'uint8' }, { name: 'optionalDVNThreshold', type: 'uint8' }, { name: 'requiredDVNs', type: 'address[]' }, { name: 'optionalDVNs', type: 'address[]' }] }], [{ confirmations: conf, requiredDVNCount: 2, optionalDVNCount: 0, optionalDVNThreshold: 0, requiredDVNs: sortAsc(dvns), optionalDVNs: [] }]);
const renounceAbi = parseAbi(['function renounceDelegate()', 'function configDelegate() view returns (address)']);

const stateFile = 'evidence/clock-relay/deploy.json';
let st = {}; try { st = JSON.parse(readFileSync(stateFile, 'utf8')); } catch {}
const save = () => { mkdirSync('evidence/clock-relay', { recursive: true }); writeFileSync(stateFile, JSON.stringify(st, null, 2) + '\n'); };
const wait = async (pc, hash, what) => { const r = await pc.waitForTransactionReceipt({ hash }); if (r.status !== 'success') throw new Error(`${what} reverted ${hash}`); console.log(what, hash); return r; };
const b32 = (a) => `0x${a.slice(2).toLowerCase().padStart(64, '0')}`;

const rhNonce = await pcR.getTransactionCount({ address: acct.address });
const dstNonce = await pcD.getTransactionCount({ address: acct.address });
console.log(`wallet ${acct.address}\n  Robinhood ${formatEther(await pcR.getBalance({ address: acct.address }))} ETH (nonce ${rhNonce}), destination ${formatEther(await pcD.getBalance({ address: acct.address }))} ETH (nonce ${dstNonce})`);
if (!st.sender) { st.senderNonce = rhNonce; st.sender = getContractAddress({ from: acct.address, nonce: BigInt(rhNonce) }); }
if (!st.receiver) { st.receiverNonce = dstNonce; st.receiver = getContractAddress({ from: acct.address, nonce: BigInt(dstNonce) }); }
console.log(`plan: receiver ${st.receiver} on eid ${DST.eid}, sender ${st.sender} on eid ${RH.eid}, DVNs ${sortAsc(RH.dvns).join(' + ')} (Robinhood) and ${sortAsc(DST.dvns).join(' + ')} (destination), ${conf} confirmations, max age ${maxAge}s`);
if (!broadcast) { console.log('DRY RUN OK. Add --broadcast.'); process.exit(0); }

const code = async (pc, a) => ((await pc.getCode({ address: a })) || '0x') !== '0x';
// 1. receiver on the destination chain, pointing at the sender address that step 2 will produce
if (!(await code(pcD, st.receiver))) {
  if (dstNonce !== st.receiverNonce) throw new Error('destination nonce moved, reset evidence/clock-relay/deploy.json');
  const data = (R.bytecode.object) + encodeAbiParameters([{ type: 'address' }, { type: 'uint32' }, { type: 'bytes32' }, { type: 'uint64' }, { type: 'address' }], [DST.endpoint, RH.eid, b32(st.sender), maxAge, acct.address]).slice(2);
  st.receiverTx = (await wait(pcD, await wcD.sendTransaction({ data, chain: null }), 'deploy receiver')).transactionHash; save();
}
// 2. sender on Robinhood
if (!(await code(pcR, st.sender))) {
  if (rhNonce !== st.senderNonce) throw new Error('Robinhood nonce moved, reset evidence/clock-relay/deploy.json');
  const data = (S.bytecode.object) + encodeAbiParameters([{ type: 'address' }, { type: 'address' }, { type: 'address' }, { type: 'uint32' }, { type: 'bytes32' }, { type: 'uint128' }, { type: 'address' }], [RH.endpoint, RH.calendar, RH.halts, DST.eid, b32(st.receiver), receiveGas, acct.address]).slice(2);
  st.senderTx = (await wait(pcR, await wcR.sendTransaction({ data, chain: null }), 'deploy sender')).transactionHash; save();
}
// 3. DVN config, only while this wallet is still the delegate
const isDelegate = async (pc, ep, oapp) => (await pc.readContract({ address: ep, abi: epAbi, functionName: 'delegates', args: [oapp] })).toLowerCase() === acct.address.toLowerCase();
if (await isDelegate(pcR, RH.endpoint, st.sender)) {
  st.sendConfigTx = (await wait(pcR, await wcR.writeContract({ address: RH.endpoint, abi: epAbi, functionName: 'setConfig', args: [st.sender, RH.sendLib, [{ eid: DST.eid, configType: 2, config: ulnEnc(RH.dvns) }]] }), 'set send config')).transactionHash; save();
}
if (await isDelegate(pcD, DST.endpoint, st.receiver)) {
  st.receiveConfigTx = (await wait(pcD, await wcD.writeContract({ address: DST.endpoint, abi: epAbi, functionName: 'setConfig', args: [st.receiver, DST.receiveLib, [{ eid: RH.eid, configType: 2, config: ulnEnc(DST.dvns) }]] }), 'set receive config')).transactionHash; save();
}
// 4. read both configs back, then give up the delegate on both sides
const back = async (pc, ep, oapp, lib, eid) => { const raw = await pc.readContract({ address: ep, abi: epAbi, functionName: 'getConfig', args: [oapp, lib, eid, 2] }); return raw; };
const want = (dvns) => ulnEnc(dvns).toLowerCase();
if ((await back(pcR, RH.endpoint, st.sender, RH.sendLib, DST.eid)).toLowerCase() !== want(RH.dvns)) throw new Error('send config does not read back as written');
if ((await back(pcD, DST.endpoint, st.receiver, DST.receiveLib, RH.eid)).toLowerCase() !== want(DST.dvns)) throw new Error('receive config does not read back as written');
if (await isDelegate(pcR, RH.endpoint, st.sender)) { st.senderRenounceTx = (await wait(pcR, await wcR.writeContract({ address: st.sender, abi: renounceAbi, functionName: 'renounceDelegate' }), 'sender renounce delegate')).transactionHash; save(); }
if (await isDelegate(pcD, DST.endpoint, st.receiver)) { st.receiverRenounceTx = (await wait(pcD, await wcD.writeContract({ address: st.receiver, abi: renounceAbi, functionName: 'renounceDelegate' }), 'receiver renounce delegate')).transactionHash; save(); }
console.log('done', JSON.stringify(st, null, 2));
