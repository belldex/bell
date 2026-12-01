#!/usr/bin/env node
/**
 * One 1600 by 900 image for the Clock Relay X post. Two glass slabs in perspective: Robinhood Chain below, Base above, each carrying the same 24 hour
 * dial. A beam climbs from the halt on the lower dial through two gates, LayerZero Labs and Paxos, to the upper dial where Base reads the halt. Callouts
 * hang off the slabs with the real times and hashes. Background generated here in BELL colours (no stock or earlier image). Logos are the official
 * files in assets/brands and partners/robinhood.svg; one-colour black marks are shown in white on dark glass. Data: evidence/clock-relay/progress.json.
 *   node scripts/og/clock-relay-hero.mjs
 */
import { existsSync, readFileSync, writeFileSync, statSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import path from 'node:path';
import os from 'node:os';

const root = path.resolve(new URL('../../', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'));
const P = pathToFileURL(path.join(root, 'apps/web/public')).href + '/';
const A = P + 'assets/';
const B = P + 'assets/brands/';
const RH = P + 'landing/partners/robinhood.svg';
const prog = JSON.parse(readFileSync(path.join(root, 'evidence/clock-relay/progress.json'), 'utf8'));
const x = prog.claims.C6.txs;
const sh = (h) => `${h.slice(0, 8)}…${h.slice(-4)}`;

// 24 hour dial, New York time: each session is an arc whose thickness is its fee.
const SESSIONS = [
  { from: 20, to: 28, fee: 5000, fill: '#8a2d38' }, { from: 4, to: 9.5, fee: 3000, fill: '#d9505e' },
  { from: 9.5, to: 16, fee: 500, fill: '#F6F3EC' }, { from: 16, to: 20, fee: 3000, fill: '#d9505e' },
];
const C = 220; const R0 = 112; const TH = (fee) => 10 + (fee / 10000) * 62;
const ang = (h) => ((h % 24) / 24) * 2 * Math.PI;
const pol = (r, h) => [C + r * Math.sin(ang(h)), C - r * Math.cos(ang(h))];
const f = (n) => n.toFixed(1);
const arc = (h1, h2, r1, r2) => { const [ax, ay] = pol(r2, h1); const [bx, by] = pol(r2, h2); const [cx, cy] = pol(r1, h2); const [dx, dy] = pol(r1, h1); const l = h2 - h1 > 12 ? 1 : 0; return `M${f(ax)} ${f(ay)}A${r2} ${r2} 0 ${l} 1 ${f(bx)} ${f(by)}L${f(cx)} ${f(cy)}A${r1} ${r1} 0 ${l} 0 ${f(dx)} ${f(dy)}Z`; };
const HALT_H = 4 + 49 / 60;
const dial = (state) => {
  const g = [`<circle cx="${C}" cy="${C}" r="${R0 + TH(10000) / 2}" fill="none" stroke="#fff" stroke-opacity=".28" stroke-width="${TH(10000)}" stroke-dasharray="2 5"/>`];
  for (const s of SESSIONS) g.push(`<path d="${arc(s.from, s.to, R0, R0 + TH(s.fee))}" fill="${s.fill}" opacity="${state === 'base' ? 0.42 : 1}"/>`);
  if (state === 'base') g.push(`<path d="${arc(4, 9.5, R0, R0 + TH(3000))}" fill="url(#hatch)"/>`);
  for (const h of [0, 6, 12, 18]) { const [a, b] = pol(R0 - 6, h); const [c, d] = pol(R0 - 20, h); const [tx, ty] = pol(R0 - 36, h); g.push(`<line x1="${f(a)}" y1="${f(b)}" x2="${f(c)}" y2="${f(d)}" stroke="#fff" stroke-opacity=".6" stroke-width="2"/><text x="${f(tx)}" y="${f(ty + 5)}" text-anchor="middle" fill="#fff" fill-opacity=".7" font-family="Geist Mono" font-size="15">${String(h).padStart(2, '0')}</text>`); }
  const [mx, my] = pol(R0 + TH(3000) / 2, HALT_H);
  if (state === 'rh') g.push(`<circle cx="${f(mx)}" cy="${f(my)}" r="46" fill="none" stroke="#fff" stroke-opacity=".3" stroke-width="2"/><circle cx="${f(mx)}" cy="${f(my)}" r="28" fill="none" stroke="#fff" stroke-opacity=".6" stroke-width="2.5"/><circle cx="${f(mx)}" cy="${f(my)}" r="12" fill="#fff"/>`);
  else g.push(`<circle cx="${f(mx)}" cy="${f(my)}" r="17" fill="#1a0b0e" stroke="#fff" stroke-width="3"/><path d="M${f(mx - 6)} ${f(my - 6)}L${f(mx + 6)} ${f(my + 6)}M${f(mx + 6)} ${f(my - 6)}L${f(mx - 6)} ${f(my + 6)}" stroke="#fff" stroke-width="3" stroke-linecap="round"/>`);
  g.push(`<text x="${C}" y="${C + 14}" text-anchor="middle" fill="#fff" font-family="Instrument Sans" font-weight="700" font-size="${state === 'rh' ? 44 : 31}" letter-spacing="-1.5">${state === 'rh' ? 'HALT' : 'REFUSED'}</text>`);
  return `<svg width="440" height="440" viewBox="0 0 440 440"><defs><pattern id="hatch" width="9" height="9" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><rect width="9" height="9" fill="#1a0b0e" fill-opacity=".6"/><line x1="0" y1="0" x2="0" y2="9" stroke="#fff" stroke-width="3"/></pattern></defs>${g.join('')}</svg>`;
};

const claims = ['Verified source', 'Two independent DVNs', 'Clock lands on Base', 'Old state rejected (tests only)', 'Stale reads CLOSED', 'Halt and resume cross chains', 'A contract obeys the clock'];
const list = claims.map((c, i) => `<div class="cl"><span class="${i === 3 ? 'ts' : 'ck'}">${i === 3 ? '·' : '✓'}</span>${c}</div>`).join('');

const callout = (top, time, text, hash) => `<div class="a co" style="left:1336px;top:${top}px"><div class="mono ct">${time}</div><div class="cx">${text}</div><div class="mono ch">${sh(hash)}</div></div><div class="a" style="left:1316px;top:${top + 46}px;width:20px;height:1.5px;background:rgba(255,255,255,.7)"></div>`;
const bracket = (top, h) => `<div class="a" style="left:1316px;top:${top}px;width:1.5px;height:${h}px;background:rgba(255,255,255,.7)"></div>`;

const ring = (() => { const cx = 800; const cy = 450; const R = 560; const o = []; for (let i = 0; i < 96; i++) { const a = (i / 96) * 2 * Math.PI; const m = i % 4 === 0; const r1 = R - (m ? 24 : 11); o.push(`<line x1="${(cx + r1 * Math.sin(a)).toFixed(1)}" y1="${(cy - r1 * Math.cos(a)).toFixed(1)}" x2="${(cx + R * Math.sin(a)).toFixed(1)}" y2="${(cy - R * Math.cos(a)).toFixed(1)}" stroke="#fff" stroke-opacity="${m ? 0.26 : 0.1}" stroke-width="${m ? 2.4 : 1.2}"/>`); } return o.join(''); })();

const html = `<!doctype html><html><head><meta charset="utf-8"><style>
@font-face{font-family:"Instrument Sans";src:url("${A}instrument-sans-v4.woff2") format("woff2");font-weight:400 700}
@font-face{font-family:"Geist Mono";src:url("${A}geist-mono-v4.woff2") format("woff2");font-weight:400 700}
*{box-sizing:border-box;margin:0;padding:0}
html,body{width:1600px;height:900px;background:#0c0a0b;color:#F6F3EC;font-family:"Instrument Sans",system-ui,sans-serif;overflow:hidden;position:relative}
.a{position:absolute!important}
.blob{border-radius:50%;filter:blur(110px)}
.glass{background:linear-gradient(145deg,rgba(255,255,255,.26),rgba(255,255,255,.06) 50%,rgba(255,255,255,.12));border:1.5px solid rgba(255,255,255,.45);backdrop-filter:blur(26px) saturate(1.6);box-shadow:0 40px 80px rgba(0,0,0,.45),inset 0 1.5px 0 rgba(255,255,255,.65),inset 0 -2px 0 rgba(255,255,255,.1)}
.mono{font-family:"Geist Mono",monospace}
.logo{left:92px;top:50px;width:44px;height:55px;object-fit:contain;filter:drop-shadow(0 6px 14px rgba(0,0,0,.6)) brightness(1.2)}
.tag{left:158px;top:54px;display:flex;align-items:center;gap:16px;font:600 18px/1 "Geist Mono",monospace;letter-spacing:.14em}
.tag b{border:2px solid rgba(255,255,255,.7);background:rgba(255,255,255,.1);color:#fff;padding:8px 15px;font-weight:600;border-radius:10px}.tag span{color:rgba(255,255,255,.78)}
h1{left:92px;top:116px;font-size:92px;line-height:.95;letter-spacing:-.055em;font-weight:700;text-shadow:0 10px 50px rgba(0,0,0,.55)}
h1 em{font-style:normal;background:linear-gradient(90deg,#FFFFFF,#FFDADC 60%,#FFB8BD);-webkit-background-clip:text;color:transparent}
.para{left:92px;top:326px;width:600px;font-size:21px;line-height:1.45;color:rgba(255,255,255,.92)}
.six{left:92px;top:500px;font-size:150px;font-weight:700;letter-spacing:-.08em;line-height:1;background:linear-gradient(180deg,#fff,#FFB3B8);-webkit-background-clip:text;color:transparent}
.sixc{left:96px;top:660px;font:600 12.5px/1.4 "Geist Mono",monospace;letter-spacing:.14em;color:rgba(255,255,255,.75)}
.cls{left:330px;top:500px;width:380px}
.cl{display:flex;align-items:center;gap:12px;font-size:19px;font-weight:500;padding:5px 0;letter-spacing:-.01em}
.ck{width:22px;height:22px;border-radius:50%;background:#fff;color:#2a0f14;font-weight:700;font-size:13px;display:flex;align-items:center;justify-content:center;flex:none;box-shadow:0 0 14px rgba(255,255,255,.55)}
.ts{width:22px;height:22px;border-radius:50%;border:1.5px solid #fff;color:#fff;font-weight:700;display:flex;align-items:center;justify-content:center;flex:none}
.stage{left:0;top:0;width:1600px;height:900px;perspective:1900px}
.slab{width:440px;height:440px;border-radius:40px;transform:rotateX(62deg) rotateZ(-34deg);transform-style:preserve-3d}
.slab::after{content:"";position:absolute;inset:0;border-radius:40px;transform:translateZ(-26px);background:rgba(255,255,255,.08);border:1.5px solid rgba(255,255,255,.3)}
.slab svg{position:absolute;left:0;top:0}
.plate{border-radius:16px;display:flex;align-items:center;justify-content:center}
.co{width:176px;height:92px;padding:10px 14px;border-radius:16px;background:linear-gradient(145deg,rgba(255,255,255,.22),rgba(255,255,255,.06));border:1.5px solid rgba(255,255,255,.4);backdrop-filter:blur(20px)}
.ct{font-size:15px;font-weight:700;color:#fff}
.cx{font-size:15px;line-height:1.2;margin-top:3px;font-weight:500}
.ch{font-size:11px;margin-top:5px;color:rgba(255,255,255,.62)}
.note{left:92px;bottom:34px;font:600 12px/1 "Geist Mono",monospace;letter-spacing:.08em;color:rgba(255,255,255,.6);text-transform:uppercase}
.url{right:92px;bottom:26px;font-size:30px;font-weight:700;text-shadow:0 4px 24px rgba(0,0,0,.6)}
</style></head><body>
<div class="a blob" style="left:-260px;top:160px;width:820px;height:820px;background:#E0414F;opacity:.7"></div>
<div class="a blob" style="left:-120px;top:-300px;width:640px;height:640px;background:#8C2535;opacity:.7"></div>
<div class="a blob" style="right:-260px;top:60px;width:860px;height:860px;background:#E2606C;opacity:.7"></div>
<div class="a blob" style="right:140px;top:-340px;width:620px;height:620px;background:#B8323F;opacity:.55"></div>
<div class="a blob" style="left:700px;top:380px;width:520px;height:420px;background:#FF8A70;opacity:.32"></div>
<svg class="a" style="left:0;top:0" width="1600" height="900" viewBox="0 0 1600 900"><defs><filter id="grain"><feTurbulence type="fractalNoise" baseFrequency=".9" numOctaves="2" seed="9"/><feColorMatrix values="0 0 0 0 1  0 0 0 0 1  0 0 0 0 1  0 0 0 .6 0"/></filter></defs><rect width="1600" height="900" filter="url(#grain)" opacity=".09"/></svg>
<div class="a" style="inset:0;background:linear-gradient(180deg,rgba(12,10,11,0) 55%,rgba(12,10,11,.55))"></div>

<img class="a logo" src="${A}bell-logo-transparent.png">
<div class="a tag"><b>CLOCK RELAY</b><span>LIVE ON MAINNET</span></div>
<h1 class="a">One clock.<br><em>Two chains.</em></h1>
<p class="a para">BELL's market clock for ANT and NVDA, sent from Robinhood Chain to Base over LayerZero. No owner, no proxy, two verifiers on every message. A halt on one chain made a contract on the other refuse to run.</p>
<div class="a six">6/7</div><div class="a sixc">CLAIMS<br>PROVEN<br>ON MAINNET</div>
<div class="a cls">${list}</div>

<div class="a stage">
  <div class="a slab glass" style="left:800px;top:108px">${dial('base')}</div>
  <div class="a slab glass" style="left:800px;top:420px">${dial('rh')}</div>
</div>

<svg class="a" style="left:0;top:0" width="1600" height="900" viewBox="0 0 1600 900"><defs><linearGradient id="beam" gradientUnits="userSpaceOnUse" x1="0" y1="540" x2="0" y2="372"><stop offset="0" stop-color="#fff"/><stop offset="1" stop-color="#fff" stop-opacity=".4"/></linearGradient><filter id="bg"><feGaussianBlur stdDeviation="9"/></filter></defs>
<line x1="1020" y1="540" x2="1020" y2="372" stroke="#fff" stroke-width="12" stroke-opacity=".28" filter="url(#bg)"/><line x1="1020" y1="540" x2="1020" y2="372" stroke="url(#beam)" stroke-width="3"/>
<ellipse cx="1020" cy="418" rx="88" ry="26" fill="rgba(255,255,255,.1)" stroke="#fff" stroke-width="3"/><ellipse cx="1020" cy="488" rx="88" ry="26" fill="rgba(255,255,255,.1)" stroke="#fff" stroke-width="3"/>
<circle cx="1020" cy="528" r="15" fill="#fff" filter="url(#bg)"/><circle cx="1020" cy="528" r="6" fill="#fff"/>
<line x1="872" y1="377" x2="934" y2="412" stroke="#fff" stroke-opacity=".7" stroke-width="1.5"/><line x1="872" y1="513" x2="934" y2="492" stroke="#fff" stroke-opacity=".7" stroke-width="1.5"/></svg>
<div class="a glass plate" style="left:712px;top:344px;width:160px;height:66px"><img src="${B}layerzero.png" style="width:122px;filter:invert(1)"></div>
<div class="a glass plate" style="left:712px;top:480px;width:160px;height:66px;background:linear-gradient(145deg,rgba(255,255,255,.92),rgba(255,255,255,.74))"><img src="${B}paxos.png" style="width:122px"></div>
<div class="a mono" style="left:712px;top:322px;font-size:12px;letter-spacing:.16em;color:#fff">GATE 1 · VERIFIES</div>
<div class="a mono" style="left:712px;top:458px;font-size:12px;letter-spacing:.16em;color:#fff">GATE 2 · VERIFIES</div>

<div class="a glass plate" style="left:1336px;top:34px;width:176px;height:46px;border-radius:14px"><img src="${B}base-lockup-white.svg" style="height:22px"></div>
${bracket(80, 300)}
${callout(98, '09:49 UTC', 'Relayed 8 s later. Base reads phase 1', x.relayHalted)}
${callout(198, '09:51 UTC', 'Resume auction: contract refuses', x.relayResumeAuction)}
${callout(298, '12:02 UTC', 'Normal again. Test contract runs', prog.claims.C7.tx)}

<div class="a glass plate" style="left:1336px;top:424px;width:176px;height:46px;border-radius:14px"><img src="${RH}" style="height:20px;filter:invert(1)"></div>
${bracket(470, 304)}
${callout(488, '09:49:45 UTC', 'Test halt on ANT recorded', x.halt)}
${callout(588, '09:51 UTC', 'Halt resumed', x.resume)}
${callout(688, '14:31 UTC', 'Workflow relays NVDA itself', '0x49435e5afc10149ac57c296773f624c1581b8576b31667d683c57ced7eb33894')}

<p class="a note">Sourcify match, not exact · test consumer written by the team · no heartbeat in an open session · no external audit</p>
<p class="a url">bellstocks.tech/clock-relay</p>
</body></html>`;

const out = path.join(root, 'apps/web/public/og/clock-relay.png');
const htmlPath = path.join(os.tmpdir(), 'clock-relay-hero.html');
writeFileSync(htmlPath, html);
const chrome = ['C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', '/usr/bin/google-chrome', '/usr/bin/chromium'].find((p) => existsSync(p));
if (!chrome) { console.error('no Chrome or Edge found'); process.exit(1); }
const r = spawnSync(chrome, ['--headless=new', '--disable-gpu', '--hide-scrollbars', '--force-device-scale-factor=1', '--window-size=1600,900', '--virtual-time-budget=8000', `--screenshot=${out}`, pathToFileURL(htmlPath).href], { encoding: 'utf8', timeout: 90000 });
if (r.status !== 0 || !existsSync(out)) { console.error('render failed', r.stderr?.slice(0, 200)); process.exit(1); }
console.log(`wrote ${path.relative(root, out)} (${statSync(out).size} bytes)`);
