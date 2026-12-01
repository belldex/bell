#!/usr/bin/env node
/**
 * One 1600 by 900 glass image for the Clock Relay X post. Background: the hourglass clock emblem. Left glass card: Robinhood Chain, where the test
 * halt of 1 Dec 2026 09:49:45 UTC was recorded. Right glass card: Base, which read it. Between them the LayerZero thread with its two required
 * verifiers. All logos are the official files (BELL, Robinhood, Base brand kit, LayerZero, Paxos), unmodified, in assets/brands. Hashes come from
 * evidence/clock-relay/progress.json.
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
const sh = (h) => `${h.slice(0, 10)}…${h.slice(-4)}`;

// Generated background: two huge 24 hour dials (one per chain) glowing behind the glass, glass bokeh, and film grain. No stock image.
let seed = 7;
const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
const dialBg = (cx, cy, R, hue) => {
  const ticks = [];
  for (let i = 0; i < 96; i++) {
    const a = (i / 96) * 2 * Math.PI; const major = i % 4 === 0; const r1 = R - (major ? 34 : 18); const r2 = R - 4;
    ticks.push(`<line x1="${(cx + r1 * Math.sin(a)).toFixed(1)}" y1="${(cy - r1 * Math.cos(a)).toFixed(1)}" x2="${(cx + r2 * Math.sin(a)).toFixed(1)}" y2="${(cy - r2 * Math.cos(a)).toFixed(1)}" stroke="#fff" stroke-opacity="${major ? 0.5 : 0.22}" stroke-width="${major ? 3 : 1.6}"/>`);
  }
  const arcP = (h1, h2, r) => { const p = (h) => { const a = (h / 24) * 2 * Math.PI; return [cx + r * Math.sin(a), cy - r * Math.cos(a)]; }; const [x1, y1] = p(h1); const [x2, y2] = p(h2); return `M${x1.toFixed(1)} ${y1.toFixed(1)}A${r} ${r} 0 ${h2 - h1 > 12 ? 1 : 0} 1 ${x2.toFixed(1)} ${y2.toFixed(1)}`; };
  return `<g>
    <circle cx="${cx}" cy="${cy}" r="${R + 30}" fill="none" stroke="hsl(${hue} 80% 70%)" stroke-opacity=".16" stroke-width="2"/>
    <circle cx="${cx}" cy="${cy}" r="${R}" fill="url(#disc)" stroke="#fff" stroke-opacity=".28" stroke-width="2"/>
    <g filter="url(#soft)"><path d="${arcP(4, 9.5, R - 62)}" stroke="#E27478" stroke-width="30" fill="none" stroke-linecap="round" opacity=".75"/><path d="${arcP(16, 20, R - 62)}" stroke="#C7444F" stroke-width="30" fill="none" stroke-linecap="round" opacity=".7"/></g>
    <path d="${arcP(4, 9.5, R - 62)}" stroke="#F4A0A3" stroke-width="12" fill="none" stroke-linecap="round" opacity=".9"/>
    <path d="${arcP(9.5, 16, R - 62)}" stroke="#F2EFE8" stroke-width="5" fill="none" stroke-linecap="round" opacity=".85"/>
    <path d="${arcP(16, 20, R - 62)}" stroke="#E27478" stroke-width="12" fill="none" stroke-linecap="round" opacity=".8"/>
    <path d="${arcP(20, 28, R - 62)}" stroke="#7d2c35" stroke-width="18" fill="none" stroke-linecap="round" opacity=".9"/>
    ${ticks.join('')}
  </g>`;
};
const bokeh = Array.from({ length: 26 }, () => { const r = 14 + rnd() * 62; return `<circle cx="${(rnd() * 1600).toFixed(0)}" cy="${(rnd() * 900).toFixed(0)}" r="${r.toFixed(0)}" fill="url(#bk)" opacity="${(0.15 + rnd() * 0.3).toFixed(2)}"/>`; }).join('');
const bg = `<svg class="a" style="left:0;top:0" width="1600" height="900" viewBox="0 0 1600 900"><defs>
  <radialGradient id="disc" cx=".35" cy=".3" r=".9"><stop offset="0" stop-color="#fff" stop-opacity=".16"/><stop offset=".6" stop-color="#E27478" stop-opacity=".05"/><stop offset="1" stop-color="#101213" stop-opacity=".0"/></radialGradient>
  <radialGradient id="bk" cx=".35" cy=".3" r=".8"><stop offset="0" stop-color="#fff" stop-opacity=".55"/><stop offset=".5" stop-color="#E27478" stop-opacity=".18"/><stop offset="1" stop-color="#E27478" stop-opacity="0"/></radialGradient>
  <radialGradient id="glowL" cx=".5" cy=".5" r=".5"><stop offset="0" stop-color="#E27478" stop-opacity=".42"/><stop offset="1" stop-color="#E27478" stop-opacity="0"/></radialGradient>
  <filter id="soft"><feGaussianBlur stdDeviation="16"/></filter>
  <filter id="grain"><feTurbulence type="fractalNoise" baseFrequency=".85" numOctaves="2" seed="4"/><feColorMatrix values="0 0 0 0 1  0 0 0 0 1  0 0 0 0 1  0 0 0 .55 0"/></filter>
</defs>
<rect width="1600" height="900" fill="#0d0f10"/>
<circle cx="260" cy="560" r="620" fill="url(#glowL)"/><circle cx="1340" cy="440" r="620" fill="url(#glowL)" opacity=".8"/>
<rect x="0" y="0" width="1600" height="900" fill="none"/>
${dialBg(290, 560, 360, 355)}
${dialBg(1310, 460, 360, 355)}
${bokeh}
<rect width="1600" height="900" filter="url(#grain)" opacity=".10"/>
</svg>
<div class="a" style="inset:0;background:linear-gradient(90deg,rgba(13,15,16,.55),rgba(13,15,16,0) 35%,rgba(13,15,16,0) 65%,rgba(13,15,16,.55))"></div>`;

const html = `<!doctype html><html><head><meta charset="utf-8"><style>
@font-face{font-family:"Instrument Sans";src:url("${A}instrument-sans-v4.woff2") format("woff2");font-weight:400 700}
@font-face{font-family:"Geist Mono";src:url("${A}geist-mono-v4.woff2") format("woff2");font-weight:400 700}
*{box-sizing:border-box;margin:0;padding:0}
html,body{width:1600px;height:900px;background:#101213;color:#F2EFE8;font-family:"Instrument Sans",system-ui,sans-serif;overflow:hidden;position:relative}
body{background:radial-gradient(900px 600px at 50% 60%,rgba(226,116,120,.18),transparent 70%),#101213}
.a{position:absolute}
.emblem{left:300px;top:-120px;width:1000px;height:1000px;object-fit:cover;opacity:.9;filter:hue-rotate(172deg) saturate(1.3) brightness(1.1);mix-blend-mode:screen}
.grid{left:0;right:0;bottom:0;height:420px;object-fit:cover;opacity:.5;mix-blend-mode:screen;filter:hue-rotate(172deg) saturate(1.2)}
.shade{inset:0;background:linear-gradient(90deg,rgba(16,18,19,.78),rgba(16,18,19,.15) 38%,rgba(16,18,19,.15) 62%,rgba(16,18,19,.78)),linear-gradient(180deg,rgba(16,18,19,.35),rgba(16,18,19,.55))}
.glass{background:linear-gradient(135deg,rgba(255,255,255,.22),rgba(255,255,255,.06) 55%,rgba(226,116,120,.12));border:1px solid rgba(255,255,255,.36);backdrop-filter:blur(26px) saturate(1.5);border-radius:30px;box-shadow:0 50px 90px rgba(0,0,0,.55),0 8px 24px rgba(0,0,0,.35),inset 0 1.5px 0 rgba(255,255,255,.55),inset 0 -2px 0 rgba(255,255,255,.08)}
.chip{background:#F4F1EA;border-radius:16px;display:flex;align-items:center;justify-content:center;box-shadow:0 14px 30px rgba(0,0,0,.45),inset 0 -3px 0 rgba(0,0,0,.08)}
.chip img{display:block}
.mono{font-family:"Geist Mono",monospace}
.logo{left:92px;top:54px;width:44px;height:55px;object-fit:contain;filter:drop-shadow(0 6px 14px rgba(0,0,0,.6)) brightness(1.15)}
.tag{left:158px;top:58px;display:flex;align-items:center;gap:18px;font:500 19px/1 "Geist Mono",monospace;letter-spacing:.14em}
.tag b{border:2px solid #C7444F;background:rgba(199,68,79,.14);color:#fff;padding:8px 16px;font-weight:500;border-radius:10px}.tag span{color:#C9C5BB}
h1{left:92px;top:128px;font-size:92px;line-height:.98;letter-spacing:-.05em;font-weight:700;text-shadow:0 8px 40px rgba(0,0,0,.7)}
h1 em{font-style:normal;background:linear-gradient(90deg,#F4A0A3,#E27478 55%,#C7444F);-webkit-background-clip:text;color:transparent}
.k{font:500 13px/1 "Geist Mono",monospace;letter-spacing:.16em;color:#C9C5BB}
.big{font-size:40px;font-weight:700;letter-spacing:-.03em;line-height:1.05}
.sm{font-size:20px;line-height:1.4;color:#EEECE5}
.url{right:92px;bottom:44px;font-size:30px;font-weight:700;text-shadow:0 4px 20px rgba(0,0,0,.7)}
.note{left:92px;bottom:50px;font:500 12.5px/1 "Geist Mono",monospace;letter-spacing:.08em;color:#B4AFA5;text-transform:uppercase}
</style></head><body>
${bg}
<img class="a logo" src="${A}bell-logo-transparent.png">
<div class="a tag"><b>CLOCK RELAY</b><span>LIVE ON MAINNET · 1 DEC 2026</span></div>
<h1 class="a">One market clock.<br><em>Two chains.</em></h1>

<div class="a glass" style="left:92px;top:380px;width:440px;height:300px;padding:30px 34px;transform:perspective(1800px) rotateY(9deg)">
  <div class="k">ROBINHOOD CHAIN</div>
  <div class="chip" style="width:250px;height:58px;margin:16px 0 20px"><img src="${RH}" style="height:30px"></div>
  <div class="big">Halt recorded</div>
  <div class="sm" style="margin-top:8px">Test halt on ANT<br><span class="mono" style="font-size:16px;color:#C9C5BB">09:49:45 UTC</span></div>
</div>

<div class="a glass" style="left:1068px;top:380px;width:440px;height:300px;padding:30px 34px;transform:perspective(1800px) rotateY(-9deg)">
  <div class="k">BASE</div>
  <div style="height:58px;margin:16px 0 20px;display:flex;align-items:center"><img src="${B}base-lockup-white.svg" style="height:46px"></div>
  <div class="big" style="color:#F4A0A3">Contract refuses</div>
  <div class="sm" style="margin-top:8px">Clock reads halt phase 1<br><span class="mono" style="font-size:16px;color:#C9C5BB">about a minute later</span></div>
</div>

<svg class="a" style="left:0;top:0" width="1600" height="900" viewBox="0 0 1600 900"><defs><linearGradient id="t" x1="0" x2="1"><stop offset="0" stop-color="#E27478" stop-opacity=".35"/><stop offset=".5" stop-color="#E27478"/><stop offset="1" stop-color="#E27478" stop-opacity=".35"/></linearGradient><filter id="g"><feGaussianBlur stdDeviation="7"/></filter></defs>
<line x1="540" y1="530" x2="1060" y2="530" stroke="url(#t)" stroke-width="3"/><circle cx="580" cy="530" r="15" fill="#E27478" filter="url(#g)"/><circle cx="580" cy="530" r="7" fill="#fff"/></svg>

<div class="a" style="left:600px;top:454px;width:400px;text-align:center"><div class="k" style="color:#F4A0A3">LAYERZERO · BOTH MUST VERIFY</div></div>
<div class="a chip" style="left:610px;top:488px;width:180px;height:84px"><img src="${B}layerzero.png" style="width:140px"></div>
<div class="a chip" style="left:810px;top:488px;width:180px;height:84px"><img src="${B}paxos.png" style="width:140px"></div>
<div class="a" style="left:540px;top:600px;width:520px;text-align:center;font-size:20px;line-height:1.45;color:#EEECE5">Sent 8 seconds after the halt.<br>Lands on Base about a minute later.</div>

<div class="a glass" style="left:92px;top:724px;width:1416px;height:76px;border-radius:22px;padding:0 34px;display:flex;align-items:center;gap:34px;font:500 15px/1 'Geist Mono',monospace;color:#C9C5BB;letter-spacing:.04em">
  <span><b style="color:#fff;font-weight:600">halt</b> ${sh(x.halt)}</span><span><b style="color:#fff;font-weight:600">relay</b> ${sh(x.relayHalted)}</span><span><b style="color:#fff;font-weight:600">resume</b> ${sh(x.resume)}</span><span><b style="color:#fff;font-weight:600">test contract runs</b> ${sh(prog.claims.C7.tx)}</span>
</div>
<p class="a note">Test halt on ANT · the test contract is ours · Sourcify match, not exact · not audited</p>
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
