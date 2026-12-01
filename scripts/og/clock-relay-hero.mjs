#!/usr/bin/env node
/**
 * One 1600 by 900 glass image for the Clock Relay X post. The background is generated here (colour mesh in each chain's colour, a thin clock ring,
 * film grain); no stock or earlier image is used. Left card: Robinhood Chain, where the test halt of 1 Dec 2026 09:49:45 UTC was recorded. Right
 * card: Base, which read it. Between them the LayerZero thread and its two required verifiers. Logos are the official files in assets/brands (and
 * partners/robinhood.svg), unmodified except that the one-colour black marks are shown in white on the dark glass. Hashes come from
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

// thin 24 hour clock ring behind the middle of the picture
const ring = (() => {
  const cx = 800; const cy = 540; const R = 420; const out = [];
  for (let i = 0; i < 96; i++) {
    const a = (i / 96) * 2 * Math.PI; const major = i % 4 === 0; const r1 = R - (major ? 22 : 10);
    out.push(`<line x1="${(cx + r1 * Math.sin(a)).toFixed(1)}" y1="${(cy - r1 * Math.cos(a)).toFixed(1)}" x2="${(cx + R * Math.sin(a)).toFixed(1)}" y2="${(cy - R * Math.cos(a)).toFixed(1)}" stroke="#fff" stroke-opacity="${major ? 0.34 : 0.14}" stroke-width="${major ? 2.4 : 1.2}"/>`);
  }
  return `<circle cx="${cx}" cy="${cy}" r="${R + 14}" fill="none" stroke="#fff" stroke-opacity=".12" stroke-width="1.5"/>${out.join('')}`;
})();

const html = `<!doctype html><html><head><meta charset="utf-8"><style>
@font-face{font-family:"Instrument Sans";src:url("${A}instrument-sans-v4.woff2") format("woff2");font-weight:400 700}
@font-face{font-family:"Geist Mono";src:url("${A}geist-mono-v4.woff2") format("woff2");font-weight:400 700}
*{box-sizing:border-box;margin:0;padding:0}
html,body{width:1600px;height:900px;background:#0a0b0f;color:#F6F3EC;font-family:"Instrument Sans",system-ui,sans-serif;overflow:hidden;position:relative}
.a{position:absolute}
.blob{border-radius:50%;filter:blur(110px)}
.glass{background:linear-gradient(145deg,rgba(255,255,255,.26),rgba(255,255,255,.07) 48%,rgba(255,255,255,.12));border:1.5px solid rgba(255,255,255,.42);backdrop-filter:blur(34px) saturate(1.7);border-radius:38px;box-shadow:0 60px 110px rgba(0,0,0,.5),0 12px 30px rgba(0,0,0,.3),inset 0 2px 0 rgba(255,255,255,.65),inset 0 -2px 0 rgba(255,255,255,.1),inset 0 0 60px rgba(255,255,255,.05)}
.glass::before{content:"";position:absolute;left:6%;right:6%;top:0;height:46%;border-radius:38px 38px 60% 60%/38px 38px 30px 30px;background:linear-gradient(180deg,rgba(255,255,255,.2),rgba(255,255,255,0));pointer-events:none}
.mono{font-family:"Geist Mono",monospace}
.k{font:600 14px/1 "Geist Mono",monospace;letter-spacing:.2em;color:rgba(255,255,255,.72)}
.pill{display:inline-block;margin-top:18px;padding:9px 16px;border-radius:999px;background:rgba(0,0,0,.28);border:1px solid rgba(255,255,255,.28);font:600 15px/1 "Geist Mono",monospace;letter-spacing:.08em;color:#fff}
.logo{left:92px;top:54px;width:44px;height:55px;object-fit:contain;filter:drop-shadow(0 6px 14px rgba(0,0,0,.6)) brightness(1.2)}
.tag{left:158px;top:58px;display:flex;align-items:center;gap:18px;font:600 19px/1 "Geist Mono",monospace;letter-spacing:.14em}
.tag b{border:2px solid rgba(255,255,255,.7);background:rgba(255,255,255,.1);backdrop-filter:blur(12px);color:#fff;padding:8px 16px;font-weight:600;border-radius:10px}.tag span{color:rgba(255,255,255,.78)}
h1{left:92px;top:122px;font-size:104px;line-height:.96;letter-spacing:-.055em;font-weight:700;text-shadow:0 10px 50px rgba(0,0,0,.55)}
h1 em{font-style:normal;background:linear-gradient(90deg,#FFD0D2,#FF8F95 60%,#FF6B78);-webkit-background-clip:text;color:transparent}
.big{font-size:46px;font-weight:700;letter-spacing:-.035em;line-height:1.02}
.sm{font-size:22px;line-height:1.35;color:rgba(255,255,255,.88);margin-top:10px}
.url{right:92px;bottom:46px;font-size:32px;font-weight:700;text-shadow:0 4px 24px rgba(0,0,0,.6)}
.note{left:92px;bottom:52px;font:600 12.5px/1 "Geist Mono",monospace;letter-spacing:.08em;color:rgba(255,255,255,.6);text-transform:uppercase}
.txs{left:92px;bottom:92px;font:500 14.5px/1 "Geist Mono",monospace;letter-spacing:.04em;color:rgba(255,255,255,.72);display:flex;gap:30px}
.txs b{color:#fff;font-weight:700;margin-right:6px}
</style></head><body>
<div class="a blob" style="left:-260px;top:140px;width:820px;height:820px;background:#E0414F;opacity:.75"></div>
<div class="a blob" style="left:-120px;top:-300px;width:640px;height:640px;background:#7B3BFF;opacity:.4"></div>
<div class="a blob" style="right:-260px;top:80px;width:860px;height:860px;background:#1E55FF;opacity:.8"></div>
<div class="a blob" style="right:140px;top:-340px;width:620px;height:620px;background:#00C2FF;opacity:.32"></div>
<div class="a blob" style="left:560px;top:520px;width:560px;height:520px;background:#FF9B54;opacity:.38"></div>
<svg class="a" style="left:0;top:0" width="1600" height="900" viewBox="0 0 1600 900"><defs><filter id="grain"><feTurbulence type="fractalNoise" baseFrequency=".9" numOctaves="2" seed="9"/><feColorMatrix values="0 0 0 0 1  0 0 0 0 1  0 0 0 0 1  0 0 0 .6 0"/></filter></defs>${ring}<rect width="1600" height="900" filter="url(#grain)" opacity=".09"/></svg>
<div class="a" style="inset:0;background:linear-gradient(180deg,rgba(8,9,13,.0) 55%,rgba(8,9,13,.62))"></div>

<img class="a logo" src="${A}bell-logo-transparent.png">
<div class="a tag"><b>CLOCK RELAY</b><span>LIVE ON MAINNET · 1 DEC 2026</span></div>
<h1 class="a">One clock.<br><em>Two chains.</em></h1>

<div class="a glass" style="left:92px;top:372px;width:450px;height:320px;padding:34px 38px;transform:perspective(1700px) rotateY(10deg)">
  <div class="k">ROBINHOOD CHAIN</div>
  <div style="height:54px;margin:20px 0 22px;display:flex;align-items:center"><img src="${RH}" style="height:34px;filter:invert(1)"></div>
  <div class="big">Halt recorded</div>
  <div class="sm">Test halt on ANT</div>
  <span class="pill">09:49:45 UTC</span>
</div>

<div class="a glass" style="left:1058px;top:372px;width:450px;height:320px;padding:34px 38px;transform:perspective(1700px) rotateY(-10deg)">
  <div class="k">BASE</div>
  <div style="height:54px;margin:20px 0 22px;display:flex;align-items:center"><img src="${B}base-lockup-white.svg" style="height:44px"></div>
  <div class="big">Contract refuses</div>
  <div class="sm">Clock reads halt phase 1</div>
  <span class="pill">≈ 1 MIN LATER</span>
</div>

<svg class="a" style="left:0;top:0" width="1600" height="900" viewBox="0 0 1600 900"><defs><linearGradient id="t" x1="0" x2="1"><stop offset="0" stop-color="#fff" stop-opacity=".25"/><stop offset=".5" stop-color="#fff"/><stop offset="1" stop-color="#fff" stop-opacity=".25"/></linearGradient><filter id="g"><feGaussianBlur stdDeviation="8"/></filter></defs>
<line x1="548" y1="532" x2="1052" y2="532" stroke="url(#t)" stroke-width="3"/><circle cx="590" cy="532" r="17" fill="#fff" filter="url(#g)"/><circle cx="590" cy="532" r="7" fill="#fff"/></svg>

<div class="a" style="left:560px;top:424px;width:480px;text-align:center"><div class="k" style="color:#fff">LAYERZERO · BOTH MUST VERIFY</div></div>
<div class="a glass" style="left:578px;top:462px;width:200px;height:96px;border-radius:26px;display:flex;align-items:center;justify-content:center"><img src="${B}layerzero.png" style="width:152px;filter:invert(1)"></div>
<div class="a glass" style="left:822px;top:462px;width:200px;height:96px;border-radius:26px;display:flex;align-items:center;justify-content:center;background:linear-gradient(145deg,rgba(255,255,255,.88),rgba(255,255,255,.7))"><img src="${B}paxos.png" style="width:152px"></div>
<div class="a" style="left:548px;top:594px;width:504px;text-align:center;font-size:22px;line-height:1.45;color:#fff;text-shadow:0 2px 14px rgba(0,0,0,.5)">Sent 8 seconds after the halt.<br>Lands on Base about a minute later.</div>

<div class="a txs"><span><b>halt</b>${sh(x.halt)}</span><span><b>relay</b>${sh(x.relayHalted)}</span><span><b>resume</b>${sh(x.resume)}</span><span><b>test contract runs</b>${sh(prog.claims.C7.tx)}</span></div>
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
