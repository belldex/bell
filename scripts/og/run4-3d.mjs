#!/usr/bin/env node
/**
 * The X image for v3 Evolve run 4, rendered with three.js in headless Chrome. Two glass pools: the BELL pool under a glass dome with the 14 bot swaps that
 * reverted above it, coloured by the error, and the plain v4 control pool with the 13 swaps it took inside it. Background generated in BELL colours.
 * Data: evidence/einstein/v3-evolve/proof.json, run 4.
 *   node scripts/og/run4-3d.mjs
 */
import http from 'node:http';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { execFile } from 'node:child_process';
import path from 'node:path';

const root = path.resolve(new URL('../../', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'));
const run = JSON.parse(readFileSync(path.join(root, 'evidence/einstein/v3-evolve/proof.json'), 'utf8')).runs.find((r) => r.id === 4);
const { bell, control, verdict } = run.result;
const blocked = run.config.blocked;
const kind = (e) => (e === 'TradeCapExceeded' ? 'cap' : e === 'AuctionActive' ? 'auction' : 'down');
const n = (k) => blocked.filter((b) => kind(b.error) === k).length;
const passed = Object.values(run.replay).filter((v) => v.verdict === 'PASS').length;
if (bell.swaps !== 0) throw new Error('this image says BELL took no swap');
const T = '/node_modules/.pnpm/three@0.186.1/node_modules/three/';
const THREE_ROOT = [root, path.resolve(root, '../../..')].find((r) => existsSync(path.join(r, T, 'build/three.module.js')));
if (!THREE_ROOT) throw new Error('three not found');
const A = '/apps/web/public/assets/';
const chips = Array.from({ length: 9 }, (_, i) => `<div class="chip ${run.replay['E' + (i + 1)].verdict === 'PASS' ? '' : 'part'}"><b>E${i + 1}</b><span>${run.replay['E' + (i + 1)].verdict}</span></div>`).join('');
const data = JSON.stringify({ kinds: blocked.map((b) => kind(b.error)), taken: control.swaps });

const html = `<!doctype html><html><head><meta charset="utf-8"><style>
@font-face{font-family:"Instrument Sans";src:url("${A}instrument-sans-v4.woff2") format("woff2");font-weight:400 700}
@font-face{font-family:"Geist Mono";src:url("${A}geist-mono-v4.woff2") format("woff2");font-weight:400 700}
*{box-sizing:border-box;margin:0;padding:0}
html,body{width:1600px;height:900px;background:#0c0a0b;color:#F6F3EC;font-family:"Instrument Sans",system-ui,sans-serif;overflow:hidden;position:relative}
.a{position:absolute!important}
.blob{border-radius:50%;filter:blur(110px)}
.glass{background:linear-gradient(145deg,rgba(255,255,255,.24),rgba(255,255,255,.06) 50%,rgba(255,255,255,.12));border:1.5px solid rgba(255,255,255,.45);backdrop-filter:blur(26px) saturate(1.6);box-shadow:0 30px 60px rgba(0,0,0,.4),inset 0 1.5px 0 rgba(255,255,255,.65)}
.mono{font-family:"Geist Mono",monospace}
.logo{left:76px;top:46px;width:44px;height:55px;object-fit:contain;filter:drop-shadow(0 6px 14px rgba(0,0,0,.6)) brightness(1.2)}
.tag{left:142px;top:56px;display:flex;align-items:center;gap:16px;font:600 17px/1 "Geist Mono",monospace;letter-spacing:.14em}
.tag b{border:2px solid rgba(255,255,255,.7);background:rgba(255,255,255,.1);padding:8px 14px;border-radius:10px}.tag span{color:rgba(255,255,255,.78)}
h1{left:76px;top:132px;font-size:80px;line-height:.98;letter-spacing:-.055em;font-weight:700;text-shadow:0 10px 50px rgba(0,0,0,.55)}
h1 em{font-style:normal;background:linear-gradient(90deg,#fff,#FFDADC 60%,#FFB8BD);-webkit-background-clip:text;color:transparent}
.para{left:76px;top:318px;width:520px;font-size:21px;line-height:1.45;color:rgba(255,255,255,.93)}
.why{left:76px;top:456px;width:520px;padding:18px 22px;border-radius:20px}
.why h3{font:600 12px/1 "Geist Mono",monospace;letter-spacing:.16em;margin-bottom:12px;color:rgba(255,255,255,.8)}
.row{display:flex;align-items:center;gap:14px;padding:7px 0;font-size:18px}
.row i{width:18px;height:18px;border-radius:50%;flex:none}
.row b{width:26px;font-size:22px;text-align:right;flex:none}
.cap{background:#E8566A;box-shadow:0 0 14px #E8566A}.auc{background:#FFC56B;box-shadow:0 0 14px #FFC56B}.dn{border:2.5px dashed #fff}
.row small{display:block;font-size:13px;color:rgba(255,255,255,.68)}
.chips{left:76px;top:710px;display:flex;gap:6px}
.chip{width:52px;height:56px;border-radius:12px;background:rgba(255,255,255,.94);color:#2a0f14;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:3px}
.chip b{font-size:18px}.chip span{font:700 9px "Geist Mono",monospace;letter-spacing:.06em}
.chip.part{background:transparent;color:#fff;border:2px dashed #fff}
.cc{left:76px;top:782px;font:600 12px "Geist Mono",monospace;letter-spacing:.12em;color:rgba(255,255,255,.75)}
.card{width:340px;height:132px;border-radius:22px;padding:15px 22px}
.card h4{font:600 12.5px "Geist Mono",monospace;letter-spacing:.14em;color:rgba(255,255,255,.82)}
.card .v{font-size:54px;font-weight:700;letter-spacing:-.05em;line-height:1.1}
.card p{font-size:15px;color:rgba(255,255,255,.85)}
.top{font:600 13px/1.5 "Geist Mono",monospace;letter-spacing:.14em;text-align:center;width:340px}
.note{left:76px;bottom:32px;font:600 11.5px/1 "Geist Mono",monospace;letter-spacing:.07em;color:rgba(255,255,255,.62);text-transform:uppercase}
.url{right:64px;bottom:22px;font-size:25px;font-weight:700;text-shadow:0 4px 24px rgba(0,0,0,.6)}
#c{left:0;top:0;width:1600px;height:900px}
</style>
<script type="importmap">{"imports":{"three":"${T}build/three.module.js","three/addons/":"${T}examples/jsm/"}}</script>
</head><body>
<div class="a blob" style="left:-260px;top:160px;width:820px;height:820px;background:#E0414F;opacity:.6"></div>
<div class="a blob" style="left:-120px;top:-300px;width:640px;height:640px;background:#8C2535;opacity:.7"></div>
<div class="a blob" style="right:-280px;top:60px;width:860px;height:860px;background:#E2606C;opacity:.6"></div>
<div class="a blob" style="left:640px;top:-300px;width:620px;height:620px;background:#B8323F;opacity:.55"></div>
<div class="a blob" style="left:760px;top:520px;width:620px;height:420px;background:#FF8A70;opacity:.3"></div>
<svg class="a" style="left:0;top:0" width="1600" height="900"><defs><filter id="grain"><feTurbulence type="fractalNoise" baseFrequency=".9" numOctaves="2" seed="4"/><feColorMatrix values="0 0 0 0 1  0 0 0 0 1  0 0 0 0 1  0 0 0 .6 0"/></filter></defs><rect width="1600" height="900" filter="url(#grain)" opacity=".09"/></svg>
<div class="a" style="inset:0;background:linear-gradient(90deg,rgba(12,10,11,.45),rgba(12,10,11,0) 55%)"></div>
<div id="c" class="a"></div>

<img class="a logo" src="${A}bell-logo-transparent.png">
<div class="a tag"><b>V3 EVOLVE · RUN 4</b><span>MAINNET · FINAL</span></div>
<h1 class="a">Same weekend.<br><em>Two pools.</em></h1>
<p class="a para">NVDA/USDG on Robinhood Chain, 26 to 30 November. One public bot, one rule, the same size limit. A BELL pool with our hook against a plain Uniswap v4 pool.</p>
<div class="a glass why"><h3>THE ${blocked.length} SWAPS THAT REVERTED ON BELL</h3>
<div class="row"><b>${n('cap')}</b><i class="cap"></i><div>Over the trade cap<small>TradeCapExceeded</small></div></div>
<div class="row"><b>${n('auction')}</b><i class="auc"></i><div>Auction in progress<small>AuctionActive</small></div></div>
<div class="row"><b>${n('down')}</b><i class="dn"></i><div>Our own downtime, not protection<small>PolicyBlocked: calendar missing, then recovering</small></div></div></div>
<div class="a chips">${chips}</div><div class="a cc">${passed} OF 9 PASS ON AN ARCHIVE RPC · E9: PUBLIC RPC PRUNED THE STATE</div>

<div id="tb" class="a top">GLASS DOME: BELL HOOK</div><div id="tc" class="a top">OPEN: NO HOOK, FIXED 0.30%</div>
<div id="kb" class="a glass card"><h4>BELL POOL · ${bell.swaps} SWAPS</h4><div class="v">0.0 bps</div><p>against holding. It traded nothing.</p></div>
<div id="kc" class="a glass card"><h4>PLAIN V4 POOL · ${control.swaps} SWAPS</h4><div class="v">${control.netBps.toFixed(1)} bps</div><p>against holding. All flow was the bot.</p></div>

<p class="a note">The ${verdict.gapBps.toFixed(1)} bps gap is not BELL earning more · about 1.10 USDG per pool · bot flow only · not audited</p>
<p class="a url">bellstocks.tech/einstein/v3-evolve</p>

<script type="module">
import * as THREE from 'three';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
const D = ${data};
const W = 1600, H = 900;
await document.fonts.load('700 100px "Instrument Sans"'); await document.fonts.load('600 20px "Geist Mono"');
const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
renderer.setSize(W, H); renderer.setPixelRatio(1);
renderer.toneMapping = THREE.ACESFilmicToneMapping; renderer.toneMappingExposure = 1.15;
document.getElementById('c').appendChild(renderer.domElement);
const scene = new THREE.Scene();
scene.environment = new THREE.PMREMGenerator(renderer).fromScene(new RoomEnvironment(), 0.04).texture;
const cam = new THREE.PerspectiveCamera(26, W / H, 0.1, 100);
cam.position.set(0, 7.2, 19); cam.lookAt(0, 1.55, 0);
cam.setViewOffset(W, H, -318, 12, W, H);
scene.add(new THREE.AmbientLight(0xffe9ea, 0.55));
const key = new THREE.DirectionalLight(0xffffff, 2.1); key.position.set(3, 9, 6); scene.add(key);
const rose = new THREE.PointLight(0xff6a78, 90, 30, 2); rose.position.set(-4, 2.5, 4); scene.add(rose);
const warm = new THREE.PointLight(0xffd0b0, 50, 30, 2); warm.position.set(5, 4, -2); scene.add(warm);

const R = 1.42, HT = 1.5, X = 2.2;
const glass = (o) => new THREE.MeshPhysicalMaterial({ color: 0xffffff, transparent: true, opacity: o, roughness: 0.05, clearcoat: 1, clearcoatRoughness: 0.04, envMapIntensity: 2, side: THREE.DoubleSide, depthWrite: false });
const ring = (x, y, r, t, o) => { const m = new THREE.Mesh(new THREE.TorusGeometry(r, t, 16, 120), new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: o })); m.rotation.x = Math.PI / 2; m.position.set(x, y, 0); scene.add(m); };
const ball = (x, y, z, r, mat) => { const m = new THREE.Mesh(new THREE.SphereGeometry(r, 40, 28), mat); m.position.set(x, y, z); scene.add(m); return m; };
const solid = (c, e) => new THREE.MeshPhysicalMaterial({ color: c, emissive: c, emissiveIntensity: e, roughness: 0.2, clearcoat: 1 });
const vessel = (x) => {
  const base = new THREE.Mesh(new THREE.CylinderGeometry(R + 0.2, R + 0.28, 0.24, 96), new THREE.MeshPhysicalMaterial({ color: 0x5a1822, roughness: 0.25, metalness: 0.35, clearcoat: 1 })); base.position.set(x, -0.13, 0); scene.add(base);
  const wall = new THREE.Mesh(new THREE.CylinderGeometry(R, R, HT, 96, 1, true), glass(0.17)); wall.position.set(x, HT / 2, 0); scene.add(wall);
  const liq = new THREE.Mesh(new THREE.CylinderGeometry(R - 0.06, R - 0.06, 0.62, 96), new THREE.MeshPhysicalMaterial({ color: 0xe0586a, transparent: true, opacity: 0.42, roughness: 0.08, clearcoat: 1, depthWrite: false })); liq.position.set(x, 0.32, 0); scene.add(liq);
  ring(x, 0.64, R - 0.07, 0.012, 0.75); ring(x, HT, R, 0.028, 0.95); ring(x, 0.01, R, 0.018, 0.7);
};
vessel(-X); vessel(X);

// BELL: a dome, and the refused swaps resting in an arc above it, oldest on the left
const dome = new THREE.Mesh(new THREE.SphereGeometry(R, 96, 48, 0, Math.PI * 2, 0, Math.PI / 2), glass(0.14)); dome.scale.y = 0.82; dome.position.set(-X, HT, 0); scene.add(dome);
for (const a of [0, Math.PI / 3, -Math.PI / 3]) { const pts = []; for (let i = 0; i <= 60; i++) { const t = (i / 60) * Math.PI; pts.push(new THREE.Vector3(-X + R * Math.cos(t) * Math.cos(a), HT + R * 0.82 * Math.sin(t), R * Math.cos(t) * Math.sin(a))); } scene.add(new THREE.Line(new THREE.BufferGeometry().setFromPoints(pts), new THREE.LineBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.4 }))); }
D.kinds.forEach((k, i) => {
  const t = Math.PI * (1.04 - 1.08 * (i / (D.kinds.length - 1)));
  const x = -X + 1.9 * Math.cos(t), y = HT + 0.12 + 1.72 * Math.sin(t), z = 0.35;
  if (k === 'down') { ball(x, y, z, 0.15, glass(0.22)); const w = new THREE.Mesh(new THREE.IcosahedronGeometry(0.175, 1), new THREE.MeshBasicMaterial({ color: 0xffffff, wireframe: true, transparent: true, opacity: 0.85 })); w.position.set(x, y, z); scene.add(w); }
  else ball(x, y, z, 0.165, k === 'cap' ? solid(0xe8465c, 0.55) : solid(0xffbe5c, 0.75));
});

// control: the swaps it took, spiralling down into the open pool
const pts = [];
for (let i = 0; i < D.taken; i++) { const f = i / (D.taken - 1); const a = f * Math.PI * 2.0 + Math.PI * 0.75; const r = 1.0 - 0.1 * f; const p = new THREE.Vector3(X + r * Math.cos(a), 3.35 - 2.9 * f, r * Math.sin(a)); pts.push(p); ball(p.x, p.y, p.z, 0.135, solid(0xfff4ee, 0.75)); }
const curve = new THREE.CatmullRomCurve3(pts);
scene.add(new THREE.Mesh(new THREE.TubeGeometry(curve, 240, 0.014, 8), new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.45 })));

renderer.render(scene, cam);
const proj = (v) => { const p = v.clone().project(cam); return [(p.x + 1) / 2 * W, (1 - p.y) / 2 * H]; };
const place = (id, x, y, z, w, dy) => { const [px, py] = proj(new THREE.Vector3(x, y, z)); const el = document.getElementById(id); el.style.left = (px - w / 2) + 'px'; el.style.top = (py + dy) + 'px'; };
place('kb', -X, -0.25, R + 0.28, 340, 22); place('kc', X, -0.25, R + 0.28, 340, 22);
place('tb', -X, HT + 1.84, 0.35, 340, -66); place('tc', X, HT + 1.84, 0.35, 340, -66);
document.body.dataset.ready = '1';
</script>
</body></html>`;

const server = http.createServer((req, res) => {
  const u = decodeURIComponent((req.url || '/').split('?')[0]);
  if (u === '/page.html') { res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }); res.end(html); return; }
  const base = u.startsWith('/node_modules/') ? THREE_ROOT : root;
  const f = path.resolve(base, '.' + u);
  if (!f.startsWith(base) || !existsSync(f) || !statSync(f).isFile()) { res.writeHead(404); res.end('no'); return; }
  const ext = path.extname(f).toLowerCase();
  const type = { '.js': 'text/javascript', '.mjs': 'text/javascript', '.woff2': 'font/woff2', '.png': 'image/png', '.svg': 'image/svg+xml', '.jpg': 'image/jpeg' }[ext] || 'application/octet-stream';
  res.writeHead(200, { 'content-type': type }); res.end(readFileSync(f));
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const port = server.address().port;
const out = path.join(root, 'apps/web/public/og/einstein-v3-evolve-run4.png');
const chrome = ['C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', '/usr/bin/google-chrome', '/usr/bin/chromium'].find((p) => existsSync(p));
if (!chrome) { console.error('no Chrome or Edge found'); process.exit(1); }
const args = ['--headless=new', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', '--enable-webgl', '--hide-scrollbars', '--force-device-scale-factor=1', '--window-size=1600,900', '--virtual-time-budget=20000', `--screenshot=${out}`, `http://127.0.0.1:${port}/page.html`];
await new Promise((resolve) => execFile(chrome, args, { timeout: 120000 }, (err, so, se) => { if (err) console.error('chrome error', String(se).slice(0, 300)); resolve(); }));
server.close();
if (!existsSync(out)) { console.error('render failed'); process.exit(1); }
console.log(`wrote ${path.relative(root, out)} (${statSync(out).size} bytes)`);
