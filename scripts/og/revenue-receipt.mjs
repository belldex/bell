#!/usr/bin/env node
/**
 * The X image for the protocol revenue page: the revenue printed as a till receipt coming out of a slot. Every line, amount and time on the paper comes
 * from evidence/revenue/proof.json; the QR code opens the page.
 *   node scripts/og/revenue-receipt.mjs
 */
import { existsSync, readFileSync, writeFileSync, rmSync, statSync, readdirSync } from 'node:fs';
import { execFile } from 'node:child_process';
import { createRequire } from 'node:module';
import { pathToFileURL, fileURLToPath } from 'node:url';
import os from 'node:os';
import path from 'node:path';

const root = path.resolve(fileURLToPath(new URL('../../', import.meta.url)));
const proof = JSON.parse(readFileSync(path.join(root, 'evidence/revenue/proof.json'), 'utf8'));
const pnpm = [root, path.resolve(root, '../../..')].map((r) => path.join(r, 'node_modules/.pnpm')).find((p) => existsSync(p) && readdirSync(p).some((n) => n.startsWith('qrcode@')));
if (!pnpm) throw new Error('qrcode not found: run pnpm install');
const QRCode = createRequire(import.meta.url)(path.join(pnpm, readdirSync(pnpm).find((n) => n.startsWith('qrcode@')), 'node_modules/qrcode'));
const data = (file, type) => `data:${type};base64,${readFileSync(path.join(root, file)).toString('base64')}`;
const sans = data('apps/web/public/assets/instrument-sans-v4.woff2', 'font/woff2');
const mono = data('apps/web/public/assets/geist-mono-v4.woff2', 'font/woff2');
const logo = data('apps/web/public/assets/bell-logo-transparent.png', 'image/png');
const qr = await QRCode.toString('https://bellstocks.tech/revenue', { type: 'svg', margin: 0, errorCorrectionLevel: 'M', color: { dark: '#17120f', light: '#0000' } });

const cut = (full) => { const [a, b = ''] = full.split('.'); return `${a}.${(b + '00').slice(0, 2)}`; };
const when = (iso) => { const d = new Date(iso); return `${String(d.getUTCDate()).padStart(2, '0')} ${d.toLocaleString('en-US', { month: 'short', timeZone: 'UTC' }).toUpperCase()} ${iso.slice(11, 16)}`; };
const t = proof.totals;
if (Number(t.outsidePaidUsdg) !== 0) throw new Error('this receipt says no outsider has paid yet; redesign it before using it');
let pool = 0;
const lines = proof.counted.map((c) => {
  const name = c.source === 'pool-service-fee' ? `POOL #${++pool} SERVICE FEE` : 'UPSTAIRS BLOCK FEE';
  return `<div class="it"><div class="r"><b>${name}</b><b>${cut(c.usdg)}</b></div><div class="r s"><span>${when(c.time)} · tx ${c.tx.slice(0, 10)}…${c.tx.slice(-4)}</span><span>${c.payerTag === 'team' ? 'TEAM' : 'OUTSIDE'}</span></div></div>`;
}).join('');
let x = 0; const bars = String(proof.endBlock).repeat(5).split('').map((n, i) => { const w = 2 + (Number(n) % 4) * 1.6; const r = `<rect x="${x}" y="0" width="${w}" height="64"/>`; x += w + 2 + ((i * 7) % 3) * 1.4; return r; }).join('');
const zig = (n, up) => Array.from({ length: n + 1 }, (_, i) => `${(i / n) * 100}% ${i % 2 ? (up ? '0px' : '100%') : (up ? '14px' : 'calc(100% - 14px)')}`);

const W = 1200, H = 1500;
const html = `<!doctype html><html><head><meta charset="utf-8"><style>
@font-face{font-family:S;src:url(${sans});font-weight:400 700}
@font-face{font-family:M;src:url(${mono});font-weight:400 700}
*{margin:0;padding:0;box-sizing:border-box}
html,body{width:${W}px;height:${H}px;overflow:hidden}
body{background:#C92F3B;position:relative;font-family:S}
.a{position:absolute}
.light{inset:0;background:radial-gradient(90% 70% at 22% 12%,rgba(255,150,120,.55),transparent 60%),radial-gradient(80% 70% at 90% 95%,rgba(70,0,14,.75),transparent 62%)}
.giant{left:-40px;width:1280px;text-align:center;font-weight:700;letter-spacing:-.07em;line-height:.8;color:transparent;-webkit-text-stroke:2px rgba(255,236,230,.2);font-size:520px;top:600px;transform:rotate(-90deg)}
.side{font:700 16px M;letter-spacing:.24em;color:rgba(255,240,234,.8);white-space:nowrap;transform-origin:left top}
.slot{left:196px;top:52px;width:808px;height:92px;border-radius:26px;background:linear-gradient(180deg,#3a3134,#161012 55%,#0c0809);box-shadow:0 30px 50px rgba(50,0,8,.55),inset 0 2px 0 rgba(255,255,255,.2)}
.mouth{left:262px;top:112px;width:676px;height:16px;border-radius:9px;background:#000;box-shadow:inset 0 4px 8px #000,0 1px 0 rgba(255,255,255,.16);z-index:1}
.led{left:238px;top:80px;width:13px;height:13px;border-radius:50%;background:#7CFF9B;box-shadow:0 0 16px #7CFF9B}
.plate{left:274px;top:76px;font:700 15px M;letter-spacing:.3em;color:#cbbfc0}
.wrap{left:280px;top:120px;width:640px;z-index:2;filter:drop-shadow(0 38px 34px rgba(48,0,10,.5)) drop-shadow(0 6px 6px rgba(48,0,10,.28))}
.paper{width:640px;height:1330px;padding:42px 46px 0;color:#17120f;font-family:M;background:linear-gradient(180deg,rgba(0,0,0,.2),rgba(0,0,0,0) 46px),linear-gradient(90deg,rgba(0,0,0,.07),rgba(255,255,255,0) 14%,rgba(255,255,255,.5) 46%,rgba(0,0,0,0) 80%,rgba(0,0,0,.08)),#F7F2E8;clip-path:polygon(0 0,100% 0,${zig(46, false).reverse().join(',')})}
.hd{display:flex;align-items:center;justify-content:center;gap:16px}.hd img{height:58px;filter:brightness(0)}.hd b{font:700 54px S;letter-spacing:.04em}
.c{text-align:center}.sm{font-size:14.5px;letter-spacing:.14em}
h1{font:700 52px/1 S;letter-spacing:-.045em;text-align:center;margin:20px 0 6px}
hr{border:0;border-top:2.5px dashed rgba(23,18,15,.55);margin:16px 0}
.r{display:flex;justify-content:space-between;gap:12px;align-items:baseline}
.it{padding:6.5px 0}.it b{font-size:19px;letter-spacing:.02em}
.s{font-size:13.5px;color:#6b605a;margin-top:2px}
.tot{align-items:center}.tot span{font:700 30px S;letter-spacing:-.01em}.tot b{font:700 84px/1 S;letter-spacing:-.065em}
.pay{font-size:19px;font-weight:700;padding:4px 0}
.zero{margin-top:8px;background:#17120f;color:#F7F2E8;padding:13px 18px;display:flex;justify-content:space-between;align-items:center}
.zero span{font-size:18px;font-weight:700;letter-spacing:.04em}.zero b{font:700 46px/1 S;letter-spacing:-.04em}
.stamp{left:602px;top:562px;z-index:3;width:206px;padding:12px 0 11px;text-align:center;transform:rotate(-17deg);color:#B5121F;border:6px double #B5121F;border-radius:16px;mix-blend-mode:multiply;opacity:.9;-webkit-mask-image:radial-gradient(rgba(0,0,0,1) 55%,rgba(0,0,0,.72));}
.stamp b{display:block;white-space:nowrap;font:700 33px/1 S;letter-spacing:.01em}.stamp small{display:block;font:700 9px M;letter-spacing:.14em;margin-top:5px}
.foot{display:flex;align-items:center;gap:24px;margin-top:4px}.qr{width:118px;height:118px;flex:none}.qr svg{width:100%;height:100%;display:block}
.foot p{font-size:14px;line-height:1.55}.foot p b{display:block;font:700 27px S;letter-spacing:-.02em}
.bar{display:block;margin:16px auto 0;fill:#17120f}
.note{font-family:"Ink Free","Segoe Print",cursive;color:#fff;font-weight:700;line-height:1.15;z-index:4;text-shadow:0 3px 14px rgba(60,0,10,.5)}
</style></head><body>
<div class="a light"></div>
<div class="a giant">${cut(t.revenueUsdg).split('.')[0]}</div>
<svg class="a" width="${W}" height="${H}" style="opacity:.16;mix-blend-mode:overlay"><filter id="g"><feTurbulence type="fractalNoise" baseFrequency=".8" numOctaves="2" seed="5"/><feColorMatrix values="0 0 0 0 1 0 0 0 0 1 0 0 0 0 1 0 0 0 .9 0"/></filter><rect width="${W}" height="${H}" filter="url(#g)"/></svg>
<div class="a side" style="left:62px;top:1430px;transform:rotate(-90deg)">ROBINHOOD CHAIN · MAINNET · BLOCK ${proof.endBlock.toLocaleString('en-US')}</div>
<div class="a side" style="left:1156px;top:200px;transform:rotate(90deg)">KEEP THIS RECEIPT · REBUILD IT YOURSELF</div>
<div class="a slot"></div><div class="a led"></div><div class="a plate">BELL · FEE PRINTER</div><div class="a mouth"></div>
<div class="a wrap"><div class="paper">
<div class="hd"><img src="${logo}"><b>BELL</b></div>
<h1>Our first receipt.</h1>
<p class="c sm">EVERY PROTOCOL FEE, STRAIGHT FROM THE CHAIN</p>
<hr>
${lines}
<hr>
<div class="r tot"><span>TOTAL<br>USDG</span><b>${cut(t.revenueUsdg)}</b></div>
<hr>
<div class="r pay"><span>PAID BY TEAM + TESTERS</span><span>${cut(t.teamPaidUsdg)}</span></div>
<div class="zero"><span>PAID BY OUTSIDERS</span><b>${cut(t.outsidePaidUsdg)}</b></div>
<p class="s" style="margin-top:10px">${cut(t.sentOutOfServiceAddressUsdg)} later left the service fee address. Swap fees go to LPs.</p>
<hr>
<div class="foot"><div class="qr">${qr}</div><p><b>bellstocks.tech/revenue</b>Scan it. Every line has its transaction.<br>Snapshot ${when(proof.endTime)} UTC.</p></div>
<svg class="bar" width="${Math.ceil(x)}" height="40" viewBox="0 0 ${Math.ceil(x)} 64" preserveAspectRatio="none">${bars}</svg>
</div></div>
<div class="a stamp"><b>TEAM-PAID</b><small>WE TESTED IT OURSELVES</small></div>
<div class="a note" style="left:950px;top:912px;font-size:40px;transform:rotate(6deg);width:230px">the next line<br>could be yours</div>
<svg class="a" style="left:932px;top:1016px;z-index:4" width="120" height="110" viewBox="0 0 120 110" fill="none" stroke="#fff" stroke-width="5" stroke-linecap="round" stroke-linejoin="round"><path d="M96 6 C106 46 78 80 14 84"/><path d="M34 66 L12 84 L37 100"/></svg>
<div class="a note" style="left:70px;top:230px;font-size:38px;transform:rotate(-7deg);width:200px">no fake<br>numbers.</div>
</body></html>`;

const page = path.join(os.tmpdir(), 'bell-receipt.html');
writeFileSync(page, html);
const out = path.join(root, 'apps/web/public/og/revenue-receipt.png');
const chrome = ['C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', '/usr/bin/google-chrome', '/usr/bin/chromium'].find((p) => existsSync(p));
if (!chrome) { console.error('no Chrome or Edge found'); process.exit(1); }
const args = ['--headless=new', '--hide-scrollbars', '--force-device-scale-factor=2', `--window-size=${W},${H}`, '--virtual-time-budget=8000', `--screenshot=${out}`, pathToFileURL(page).href];
await new Promise((resolve) => execFile(chrome, args, { timeout: 120000 }, (err, so, se) => { if (err) console.error(String(se).slice(0, 300)); resolve(); }));
rmSync(page, { force: true });
const png = readFileSync(out);
console.log(`wrote ${path.relative(root, out)} ${png.readUInt32BE(16)}x${png.readUInt32BE(20)} ${(statSync(out).size / 1048576).toFixed(2)} MB`);
