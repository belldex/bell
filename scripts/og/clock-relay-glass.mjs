#!/usr/bin/env node
/**
 * Three 1600 by 900 images for the Clock Relay X post, in the glass style of the Specialist post. Every address and transaction comes from
 * evidence/clock-relay/progress.json and deploy.json; the UTC times are the block times of those transactions.
 *   node scripts/og/clock-relay-glass.mjs
 */
import { existsSync, readFileSync, writeFileSync, statSync, mkdirSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import path from 'node:path';
import os from 'node:os';

const root = path.resolve(new URL('../../', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'));
const P = pathToFileURL(path.join(root, 'apps/web/public')).href + '/';
const A = P + 'assets/';
const T = P + 'assets/tokens/';
const prog = JSON.parse(readFileSync(path.join(root, 'evidence/clock-relay/progress.json'), 'utf8'));
const dep = JSON.parse(readFileSync(path.join(root, 'evidence/clock-relay/deploy.json'), 'utf8'));
const x = prog.claims.C6.txs;
const s = (h) => `${h.slice(0, 10)}…`;
const css = `<meta charset="utf-8"><style>
@font-face{font-family:"Instrument Sans";src:url(${A}instrument-sans-v4.woff2) format("woff2");font-weight:400 700}
@font-face{font-family:"Geist Mono";src:url(${A}geist-mono-v4.woff2) format("woff2");font-weight:400 700}
*{box-sizing:border-box}html,body{margin:0;background:#171717}
body{width:1600px;height:900px;position:relative;overflow:hidden;color:#F2EFE8;font-family:"Instrument Sans",system-ui,sans-serif;
 background:radial-gradient(900px 600px at 82% 40%,rgba(226,116,120,.20),transparent 70%),radial-gradient(700px 500px at 10% 100%,rgba(199,68,79,.20),transparent 70%),#171717}
.a{position:absolute}
.orb{right:-120px;top:-60px;width:1020px;height:1020px;object-fit:cover;opacity:.95;mix-blend-mode:screen;filter:hue-rotate(172deg) saturate(1.25) brightness(1.05)}
.rings{left:-260px;bottom:-330px;width:820px;height:820px;object-fit:cover;opacity:.55;mix-blend-mode:screen;transform:rotate(-14deg);filter:hue-rotate(172deg) saturate(1.2)}
.grain{inset:0;background:linear-gradient(180deg,rgba(23,23,23,.05),rgba(23,23,23,.55));}
.glass{background:linear-gradient(135deg,rgba(255,255,255,.20),rgba(255,255,255,.05) 55%,rgba(226,116,120,.10));border:1px solid rgba(255,255,255,.34);backdrop-filter:blur(26px) saturate(1.5);border-radius:28px;box-shadow:0 50px 90px rgba(0,0,0,.55),0 8px 24px rgba(0,0,0,.35),inset 0 1.5px 0 rgba(255,255,255,.55),inset 0 -2px 0 rgba(255,255,255,.08)}
.coin{width:132px;height:132px;border-radius:50%;display:flex;align-items:center;justify-content:center;background:radial-gradient(circle at 30% 25%,rgba(255,255,255,.55),rgba(255,255,255,.12) 45%,rgba(226,116,120,.22));border:1.5px solid rgba(255,255,255,.55);box-shadow:0 30px 50px rgba(0,0,0,.55),inset 0 4px 10px rgba(255,255,255,.55),inset 0 -10px 22px rgba(90,20,30,.40);-webkit-box-reflect:below 10px linear-gradient(transparent 62%,rgba(255,255,255,.22))}
.coin .in{width:82px;height:82px;border-radius:50%;background:#F4FAF9;display:flex;align-items:center;justify-content:center;box-shadow:inset 0 3px 8px rgba(0,0,0,.25),0 2px 0 rgba(255,255,255,.6)}
.coin .in.dk{background:#0b1d1c}.coin img{width:54px;height:54px;object-fit:contain}
.cap{font-family:"Geist Mono",monospace;font-size:13px;letter-spacing:.14em;color:#B7B2A8;text-align:center;margin-top:10px;white-space:nowrap}
.logo{left:92px;top:54px;width:44px;height:55px;object-fit:contain}
.tag{left:158px;top:58px;display:flex;align-items:center;gap:18px;font-family:"Geist Mono",monospace;font-size:19px;letter-spacing:.14em}
.tag b{border:2px solid #C7444F;background:rgba(199,68,79,.12);color:#fff;padding:8px 16px;font-weight:500;border-radius:10px}.tag span{color:#B7B2A8}
h1{margin:0;font-size:84px;line-height:1;letter-spacing:-.045em;font-weight:700;text-shadow:0 8px 40px rgba(0,0,0,.6)}h1 em{font-style:normal;background:linear-gradient(90deg,#F4A0A3,#E27478 55%,#C7444F);-webkit-background-clip:text;color:transparent}
.url{right:92px;bottom:44px;font-size:30px;font-weight:700}
.foot{left:92px;bottom:50px;font-family:"Geist Mono",monospace;font-size:13px;letter-spacing:.08em;color:#A29D93}
.p3{perspective:1900px}
.mono{font-family:"Geist Mono",monospace}
</style>
<img class="a orb" src="${A}session-orb.jpg"><img class="a rings" src="${A}pool-glass.jpg"><div class="a grain"></div>
<img class="a logo" src="${A}bell-logo-transparent.png" style="filter:drop-shadow(0 6px 14px rgba(0,0,0,.6)) brightness(1.15)">`;
const BELL = A + 'bell-logo-transparent.png';
const antCoin = '<div class="coin"><div class="in dk" style="color:#fff;font:700 22px Geist Mono,monospace;letter-spacing:.04em">ANT</div></div>';
const coin = (src, cls = '') => `<div class="coin"><div class="in ${cls}"><img src="${src}"></div></div>`;

// 1: seven claims
const claims = [['Verified source', 1], ['Two independent DVNs', 1], ['Clock lands on Base', 1], ['Old state rejected', 0], ['Stale reads CLOSED', 1], ['Halt and resume cross chains', 1], ['A contract obeys the clock', 1]];
const check = '<span style="width:26px;height:26px;border-radius:50%;background:linear-gradient(135deg,#FFFFFF,#E9E4D8);color:#171717;font-weight:700;display:flex;align-items:center;justify-content:center;font-size:15px;box-shadow:0 0 18px rgba(255,255,255,.55)">✓</span>';
const testsOnly = '<span class="mono" style="font-size:12px;color:#E27478;letter-spacing:.1em;border:1.5px solid #E27478;border-radius:8px;padding:3px 7px">TESTS</span>';
const tiles = claims.map(([c, ok], i) => `<div class="glass" style="padding:20px 22px;height:122px;border-radius:20px;display:flex;flex-direction:column;justify-content:space-between"><div style="display:flex;justify-content:space-between;align-items:center"><span class="mono" style="font-size:15px;color:#B7B2A8;letter-spacing:.1em">CLAIM ${i + 1}</span>${ok ? check : testsOnly}</div><div style="font-size:22px;font-weight:600;line-height:1.12;letter-spacing:-.01em">${c}</div></div>`).join('');
const p1 = `<!doctype html>${css}
<div class="a tag"><b>CLOCK RELAY</b><span>ROBINHOOD CHAIN → BASE · 1 DEC 2026</span></div>
<h1 class="a" style="left:92px;top:130px">Seven claims.<br><em>Six on mainnet.</em></h1>
<div class="a" style="left:92px;top:350px;font-size:23px;line-height:1.45;color:#EEECE5;width:580px">The market clock for ANT and NVDA, sent from Robinhood Chain to Base. A contract with no owner and no proxy, two DVNs on every message, and a halt that crossed chains. The old-state rejection is covered by tests, because LayerZero cannot be made to deliver an older message.</div>
<div class="a glass" style="left:92px;top:580px;width:250px;height:176px;border-radius:30px;padding:24px 28px;transform:rotateY(14deg) rotateX(4deg)"><div style="font-size:112px;font-weight:700;letter-spacing:-.07em;line-height:1;background:linear-gradient(180deg,#fff,#E27478);-webkit-background-clip:text;color:transparent">6/7</div><div class="mono" style="font-size:13px;letter-spacing:.16em;color:#B7B2A8;margin-top:2px">PROVEN ON MAINNET</div></div>
<div class="a" style="left:392px;top:580px;display:flex;gap:26px"><div>${coin(BELL, 'dk')}<div class="cap">BELL</div></div><div>${antCoin}<div class="cap">ANT</div></div><div>${coin(T + 'nvda.svg')}<div class="cap">NVDA</div></div></div>
<div class="a p3" style="left:760px;top:92px;width:760px"><div style="display:grid;grid-template-columns:repeat(3,1fr);gap:18px;transform:rotateY(-24deg) rotateX(9deg) rotateZ(1deg);transform-style:preserve-3d">${tiles}</div></div>
<div class="a foot" style="bottom:46px">TEST CONSUMER WRITTEN BY THE TEAM · SOURCIFY MATCH, NOT EXACT · NO EXTERNAL AUDIT</div>
<div class="a url">bellstocks.tech/clock-relay</div>`;

// 2: timeline
const rows = [
  ['04:31', 'p', 'First relay: ANT overnight lands on Base in about a minute', 'tx ' + s(prog.claims.C3.relayTx)],
  ['09:49', 'p', 'Test halt on the ANT asset, reason RELAYTEST', 'tx ' + s(x.halt)],
  ['09:49', 'm', 'Relayed: Base reads halt phase 1', 'tx ' + s(x.relayHalted)],
  ['09:51', 'p', 'Halt resumed', 'tx ' + s(x.resume)],
  ['09:51', 'm', 'Relayed: Base reads the resume auction. The test contract refuses', 'tx ' + s(x.relayResumeAuction)],
  ['12:01', 'p', 'A fresh relay reads normal', 'tx ' + s(x.relayNormal)],
  ['12:02', 'p', 'The test contract runs', 'tx ' + s(prog.claims.C7.tx)],
  ['14:31', 'p', 'The workflow relays NVDA on its own, regular session', 'tx 0x49435e5a…'],
];
const trs = rows.map(([t, k, a, u]) => `<div style="display:flex;align-items:center;gap:20px;padding:12px 6px;border-bottom:1px solid rgba(255,255,255,.12)"><span class="mono" style="font-size:19px;width:70px;color:#F2EFE8">${t}</span><span style="width:16px;height:16px;border-radius:50%;flex:none;background:${k === 'm' ? '#E27478' : '#F2EFE8'};box-shadow:0 0 16px ${k === 'm' ? 'rgba(226,116,120,.95)' : 'rgba(255,255,255,.7)'}"></span><span style="font-size:22px;font-weight:500;letter-spacing:-.01em">${a}<span class="mono" style="font-size:14px;color:#A29D93"> · ${u}</span></span></div>`).join('');
const p2 = `<!doctype html>${css}
<div class="a tag"><b>CLOCK RELAY</b><span>TUE 1 DEC 2026 · UTC</span></div>
<h1 class="a" style="left:92px;top:128px;font-size:76px">A halt crossed chains.<br><em>The contract obeyed.</em></h1>
<div class="a p3" style="left:92px;top:318px;width:1060px"><div class="glass" style="padding:14px 28px;transform:rotateY(10deg) rotateX(3deg)">${trs}</div></div>
<div class="a" style="left:1290px;top:150px;transform:rotateY(-12deg)">${antCoin}<div class="cap">ANT</div></div>
<div class="a" style="left:1360px;top:400px;transform:rotateY(-12deg)">${coin(T + 'nvda.svg')}<div class="cap">NVDA</div></div>
<div class="a" style="left:1250px;top:640px;transform:rotateY(-12deg)">${coin(BELL, 'dk')}<div class="cap">BELL</div></div>
<div class="a foot" style="bottom:46px">THE HALT WAS A TEST ON THE ANT ASSET. THE TEST CONTRACT IS OURS, NOT AN OUTSIDE CONSUMER.</div>
<div class="a url">bellstocks.tech/clock-relay</div>`;

// 3: route
const node = (k, t, d, c, hot) => `<div class="glass" style="flex:1;padding:26px 26px 22px;border-radius:24px;${hot ? 'border-color:rgba(226,116,120,.8)' : ''}"><div class="mono" style="font-size:13px;letter-spacing:.16em;color:#B7B2A8">${k}</div><div style="font-size:38px;font-weight:700;letter-spacing:-.03em;margin:10px 0 8px">${t}</div><div style="font-size:18px;line-height:1.4;color:#EEECE5">${d}</div><div class="mono" style="font-size:13px;color:#A29D93;margin-top:14px;word-break:break-all">${c}</div></div>`;
const fact = (n, l) => `<div class="glass" style="flex:1;padding:22px 26px;border-radius:22px"><div style="font-size:54px;font-weight:700;letter-spacing:-.05em;line-height:1;background:linear-gradient(180deg,#fff,#E27478);-webkit-background-clip:text;color:transparent">${n}</div><div style="font-size:18px;margin-top:8px;color:#EEECE5">${l}</div></div>`;
const arrow = '<div style="align-self:center;font-size:40px;color:#E27478">→</div>';
const p3 = `<!doctype html>${css}
<div class="a tag"><b>CLOCK RELAY</b><span>HOW IT IS BUILT</span></div>
<h1 class="a" style="left:92px;top:128px;font-size:76px">The clock, on two chains.<br><em>Nobody owns it.</em></h1>
<div class="a p3" style="left:92px;top:330px;width:1416px"><div style="display:flex;align-items:stretch;gap:20px;transform:rotateX(4deg)">
${node('ROBINHOOD CHAIN', 'Sender', 'Reads the calendar and the halt registry, then sends one message.', dep.sender)}
${arrow}
${node('LAYERZERO', '2 DVNs', 'LayerZero Labs and Paxos both verify. 15 confirmations on each side. The config was read back, then the delegate was renounced.', 'no owner · no proxy', 1)}
${arrow}
${node('BASE', 'Receiver', 'Stores the clock. After 15 minutes without a refresh it reads CLOSED.', dep.receiver)}
</div></div>
<div class="a" style="left:92px;top:660px;width:1416px;display:flex;gap:20px">${fact('~1 min', 'from Robinhood transaction to Base')}${fact('0.00016 ETH', 'per message, only when something changes')}${fact('10 min', 'a workflow checks and relays if Base is behind')}</div>
<div class="a foot" style="bottom:46px">NO HEARTBEAT INSIDE AN OPEN SESSION · NO EXTERNAL AUDIT</div>
<div class="a url">bellstocks.tech/clock-relay</div>`;

const chrome = ['C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', '/usr/bin/google-chrome', '/usr/bin/chromium'].find((p) => existsSync(p));
if (!chrome) { console.error('no Chrome or Edge found'); process.exit(1); }
mkdirSync(path.join(root, 'apps/web/public/og'), { recursive: true });
for (const [n, html] of [['clock-relay-1', p1], ['clock-relay-2', p2], ['clock-relay-3', p3]]) {
  const out = path.join(root, `apps/web/public/og/${n}.png`);
  const f = path.join(os.tmpdir(), `${n}.html`);
  writeFileSync(f, html);
  const r = spawnSync(chrome, ['--headless=new', '--disable-gpu', '--hide-scrollbars', '--force-device-scale-factor=1', '--window-size=1600,900', '--virtual-time-budget=6000', `--screenshot=${out}`, pathToFileURL(f).href], { encoding: 'utf8', timeout: 90000 });
  if (r.status !== 0 || !existsSync(out)) { console.error('render failed', r.stderr?.slice(0, 200)); process.exit(1); }
  console.log(`wrote ${path.relative(root, out)} (${statSync(out).size} bytes)`);
}
