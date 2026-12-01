#!/usr/bin/env node
/**
 * Draws two 1200 by 675 images for Clock Relay from evidence/clock-relay/progress.json and deploy.json:
 *   clock-relay.png       the route: Robinhood Chain, LayerZero with two DVNs, Base, and the three facts that were measured
 *   clock-relay-halt.png  the halt: five real transactions, from the halt on Robinhood to the contract on Base refusing and then accepting
 *
 *   node scripts/og/clock-relay-banner.mjs
 */
import { mkdirSync, readFileSync, writeFileSync, existsSync, statSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import path from 'node:path';
import os from 'node:os';

const root = path.resolve(new URL('../../', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'));
const assets = path.join(root, 'apps/web/public/assets');
const prog = JSON.parse(readFileSync(path.join(root, 'evidence/clock-relay/progress.json'), 'utf8'));
const dep = JSON.parse(readFileSync(path.join(root, 'evidence/clock-relay/deploy.json'), 'utf8'));
const short = (h) => `${h.slice(0, 8)}…${h.slice(-4)}`;
const tx = prog.claims.C6.txs;
const need = [tx.halt, tx.relayHalted, tx.resume, tx.relayResumeAuction, tx.relayNormal, prog.claims.C7.tx, prog.claims.C3.relayTx, dep.sender, dep.receiver];
if (need.some((x) => !x)) throw new Error('evidence is missing a transaction or address');

const font = (name, file, weight) => `@font-face{font-family:"${name}";src:url("${pathToFileURL(path.join(assets, file)).href}") format("woff2");font-weight:${weight};font-style:normal}`;
const css = `
${font('Instrument Sans', 'instrument-sans-v4.woff2', '400 700')}
${font('Geist Mono', 'geist-mono-v4.woff2', '400 600')}
*{box-sizing:border-box;margin:0;padding:0}
html,body{width:1200px;height:675px;background:#171717;color:#EEECE5;font-family:"Instrument Sans",system-ui,sans-serif;overflow:hidden;position:relative}
.tag{position:absolute;left:68px;top:52px;display:flex;gap:14px;align-items:center;font:500 15px/1 "Geist Mono",monospace;letter-spacing:.16em;text-transform:uppercase;color:#B7B4AD}
.tag b{padding:9px 13px;border:2px solid #C7444F;color:#E27478;font-weight:500}
h1{position:absolute;left:68px;top:104px;width:1000px;font:650 60px/1.02 "Instrument Sans",sans-serif;letter-spacing:-.045em}
h1 em{color:#E27478;font-style:normal}
.cap{position:absolute;left:68px;top:200px;width:900px;color:#B7B4AD;font:400 19px/1.4 "Instrument Sans",sans-serif}
.url{position:absolute;left:68px;bottom:40px;font:500 21px/1 "Instrument Sans",sans-serif}
.note{position:absolute;right:68px;bottom:38px;color:#858177;font:500 12px/1.5 "Geist Mono",monospace;letter-spacing:.07em;text-transform:uppercase;text-align:right;width:520px}
.list{position:absolute;left:68px;top:300px;width:1064px;list-style:none}
.list li{display:grid;grid-template-columns:190px 1fr auto;gap:18px;align-items:baseline;padding:12px 0;border-top:1px solid #34322f}
.list li:last-child{border-bottom:1px solid #34322f}
.list i{font:500 14px/1 "Geist Mono",monospace;font-style:normal;color:#858177;text-transform:uppercase;letter-spacing:.1em}
.list b{font:600 21px/1 "Instrument Sans",sans-serif}
.list b span{font:600 21px/1 "Instrument Sans",sans-serif;color:#E27478;margin-left:10px}
.list code{font:500 14px/1 "Geist Mono",monospace;color:#B7B4AD}
.route{position:absolute;left:68px;top:268px;width:1064px;display:grid;grid-template-columns:1fr 70px 1fr 70px 1fr;align-items:stretch}
.node{border:1.5px solid #3a3835;padding:20px 22px;background:#1d1c1b}
.node.mid{border-color:#C7444F}
.node small{display:block;font:500 12px/1 "Geist Mono",monospace;letter-spacing:.14em;text-transform:uppercase;color:#858177;margin-bottom:12px}
.node b{display:block;font:650 26px/1.1 "Instrument Sans",sans-serif;letter-spacing:-.02em;margin-bottom:10px}
.node p{font:400 15px/1.4 "Instrument Sans",sans-serif;color:#B7B4AD}
.node code{display:block;margin-top:12px;font:500 12.5px/1 "Geist Mono",monospace;color:#858177}
.arrow{display:flex;align-items:center;justify-content:center;color:#E27478;font:500 28px/1 "Geist Mono",monospace}
.facts{position:absolute;left:68px;top:488px;width:1064px;display:grid;grid-template-columns:repeat(3,1fr);gap:0}
.fact{padding:14px 22px 0 0;border-top:1px solid #34322f}
.fact strong{display:block;font:650 34px/1 "Instrument Sans",sans-serif;letter-spacing:-.03em;color:#EEECE5}
.fact strong em{font-style:normal;color:#E27478}
.fact span{display:block;margin-top:8px;font:400 14.5px/1.4 "Instrument Sans",sans-serif;color:#B7B4AD}
`;

const page = (body) => `<!doctype html><html><head><meta charset="utf-8"><style>${css}</style></head><body>${body}</body></html>`;

const route = page(`
<div class="tag"><b>Clock Relay</b><span>Live on mainnet</span></div>
<h1>The market clock, <em>on two chains.</em></h1>
<p class="cap">Session, halt and resume for ANT and NVDA, from Robinhood Chain to Base. Immutable, no owner.</p>
<div class="route">
  <div class="node"><small>Robinhood Chain</small><b>Sender</b><p>Reads the calendar and the halt registry, then sends one message.</p><code>${dep.sender.slice(0, 10)}…${dep.sender.slice(-6)}</code></div>
  <div class="arrow">→</div>
  <div class="node mid"><small>LayerZero</small><b>2 DVNs</b><p>LayerZero Labs and Paxos both verify. 15 confirmations.</p><code>endpoint config read back, delegate renounced</code></div>
  <div class="arrow">→</div>
  <div class="node"><small>Base</small><b>Receiver</b><p>Stores the clock. After 15 minutes without a refresh it reads CLOSED.</p><code>${dep.receiver.slice(0, 10)}…${dep.receiver.slice(-6)}</code></div>
</div>
<div class="facts">
  <div class="fact"><strong>~1 <em>min</em></strong><span>from the Robinhood transaction to the state on Base</span></div>
  <div class="fact"><strong>0.00016 <em>ETH</em></strong><span>per message, paid only when something changes</span></div>
  <div class="fact"><strong>3 <em>of 3</em></strong><span>contracts matched on Sourcify: sender, receiver, consumer</span></div>
</div>
<p class="url">bellstocks.tech/clock-relay</p>
<p class="note">Matched on Sourcify, not exact. Not audited.<br>The consumer is a test contract written by the team.</p>`);

const rows = [
  ['1 · Robinhood', 'A halt is recorded', 'halt', tx.halt],
  ['2 · Base', 'Clock reads halted', 'phase 1', tx.relayHalted],
  ['3 · Robinhood', 'The halt is resumed', 'resume', tx.resume],
  ['4 · Base', 'Clock reads resume auction', 'phase 2', tx.relayResumeAuction],
  ['5 · Base', 'Test contract accepts, after it refused', 'executed', prog.claims.C7.tx],
];
const halt = page(`
<div class="tag"><b>Clock Relay</b><span>Halt proof, ANT</span></div>
<h1>A halt on Robinhood <em>reached Base.</em></h1>
<p class="cap">A test contract on Base refused to run during the halt and the resume auction, then accepted once a fresh relay read normal.</p>
<ul class="list" style="top:318px">${rows.map((r) => `<li><i>${r[0]}</i><b>${r[1]}<span>${r[2]}</span></b><code>${short(r[3])}</code></li>`).join('')}</ul>
<p class="url">bellstocks.tech/clock-relay</p>
<p class="note">Every transaction is public. The halt was a test<br>(reason RELAYTEST) on the ANT asset.</p>`);

const chrome = ['C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', '/usr/bin/google-chrome', '/usr/bin/chromium'].find((p) => existsSync(p));
if (!chrome) { console.error('no Chrome or Edge found'); process.exit(1); }
mkdirSync(path.join(root, 'apps/web/public/og'), { recursive: true });
for (const [name, html] of [['clock-relay', route], ['clock-relay-halt', halt]]) {
  const out = path.join(root, `apps/web/public/og/${name}.png`);
  const htmlPath = path.join(os.tmpdir(), `${name}-banner.html`);
  writeFileSync(htmlPath, html);
  const r = spawnSync(chrome, ['--headless=new', '--disable-gpu', '--hide-scrollbars', '--force-device-scale-factor=1', '--window-size=1200,675', '--virtual-time-budget=4000', `--screenshot=${out}`, pathToFileURL(htmlPath).href], { encoding: 'utf8', timeout: 60000 });
  if (r.status !== 0 || !existsSync(out)) { console.error('render failed', r.stderr?.slice(0, 200)); process.exit(1); }
  console.log(`wrote ${path.relative(root, out)} (${statSync(out).size} bytes)`);
}
