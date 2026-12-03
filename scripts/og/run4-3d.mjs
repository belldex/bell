#!/usr/bin/env node
/**
 * The X image for v3 Evolve run 4, rendered with three.js (bloom) in headless Chrome. A glass bell over the BELL pool with the 14 bot swaps that reverted
 * bursting on it, coloured by error (the four from our own downtime are drawn as ghosts), and the open plain v4 pool the 13 swaps dived into.
 * The picture is an illustration; every number on it comes from evidence/einstein/v3-evolve/proof.json, run 4.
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
const data = JSON.stringify({ kinds: blocked.map((b) => kind(b.error)), taken: control.swaps });

const html = `<!doctype html><html><head><meta charset="utf-8"><style>
@font-face{font-family:"Instrument Sans";src:url("${A}instrument-sans-v4.woff2") format("woff2");font-weight:400 700}
@font-face{font-family:"Geist Mono";src:url("${A}geist-mono-v4.woff2") format("woff2");font-weight:400 700}
*{box-sizing:border-box;margin:0;padding:0}
html,body{width:1600px;height:900px;background:#0a0608;color:#fff;font-family:"Instrument Sans",system-ui,sans-serif;overflow:hidden;position:relative}
.a{position:absolute!important}
#c{left:0;top:0;width:1600px;height:900px}
.shade{left:0;top:0;width:1600px;height:360px;background:linear-gradient(180deg,rgba(8,4,6,.92),rgba(8,4,6,0))}
.shade2{left:0;bottom:0;width:1600px;height:250px;background:linear-gradient(0deg,rgba(8,4,6,.95),rgba(8,4,6,0))}
.logo{left:52px;top:40px;width:40px;height:50px;object-fit:contain;filter:brightness(1.25)}
.tag{left:108px;top:56px;font:600 15px/1 "Geist Mono",monospace;letter-spacing:.18em;color:rgba(255,255,255,.85)}
.url{right:52px;top:54px;font:600 17px/1 "Geist Mono",monospace;letter-spacing:.04em;color:#fff}
h1{left:0;width:1600px;top:112px;text-align:center;font-size:90px;line-height:.98;letter-spacing:-.055em;font-weight:700;text-shadow:0 8px 40px rgba(0,0,0,.8)}
h1 em{display:block;line-height:1.08;padding-bottom:8px;font-style:normal;background:linear-gradient(180deg,#fff 20%,#FF8C9A);-webkit-background-clip:text;color:transparent;text-shadow:none;filter:drop-shadow(0 0 26px rgba(255,90,110,.45))}
.card{width:470px;height:128px;top:688px;border-radius:24px;padding:16px 24px;background:linear-gradient(150deg,rgba(255,255,255,.2),rgba(255,255,255,.04) 55%,rgba(255,255,255,.1));border:1.5px solid rgba(255,255,255,.38);backdrop-filter:blur(22px) saturate(1.5);box-shadow:0 30px 60px rgba(0,0,0,.55),inset 0 1.5px 0 rgba(255,255,255,.55)}
.card h4{display:flex;align-items:center;justify-content:space-between;height:24px;font:600 13px "Geist Mono",monospace;letter-spacing:.16em;color:rgba(255,255,255,.85)}
.card .v{display:flex;align-items:baseline;gap:14px}
.card .v b{white-space:nowrap;font-size:56px;letter-spacing:-.055em;line-height:1.15}.card .v span{font-size:17px;color:rgba(255,255,255,.85);line-height:1.2}
.pair{left:456px;top:44px;display:flex;align-items:center;height:48px;padding:0 20px 0 8px;gap:14px;border-radius:26px;background:rgba(255,255,255,.1);border:1.5px solid rgba(255,255,255,.34);font:600 14px "Geist Mono",monospace;letter-spacing:.1em}
.coin img{border-radius:50%}
.coin{overflow:hidden;width:34px;height:34px;border-radius:50%;background:#fff;display:flex;align-items:center;justify-content:center;box-shadow:0 4px 14px rgba(0,0,0,.5)}
.red .v b{color:#FF6174;text-shadow:0 0 28px rgba(255,70,95,.65)}
.key{left:0;width:1600px;top:832px;display:flex;justify-content:center;gap:30px;font:600 13px "Geist Mono",monospace;letter-spacing:.08em;text-transform:uppercase}
.key span{display:flex;align-items:center;gap:9px}.key i{width:12px;height:12px;border-radius:50%}
.note{left:0;width:1600px;top:866px;text-align:center;font:500 11px "Geist Mono",monospace;letter-spacing:.08em;text-transform:uppercase;color:rgba(255,255,255,.6)}
</style>
<script type="importmap">{"imports":{"three":"${T}build/three.module.js","three/addons/":"${T}examples/jsm/"}}</script>
</head><body>
<div id="c" class="a"></div>
<div class="a shade"></div><div class="a shade2"></div>
<img class="a logo" src="${A}bell-logo-transparent.png"><div class="a tag">V3 EVOLVE · RUN 4 · MAINNET</div><div class="a pair"><span style="display:flex"><span class="coin"><img src="${A}tokens/nvda.svg" style="width:24px"></span><span class="coin" style="margin-left:-8px"><img src="${A}tokens/usdg.png" style="width:34px"></span></span>NVDA / USDG<span style="opacity:.6">ON</span><img src="/apps/web/public/landing/partners/robinhood.svg" style="height:19px;filter:brightness(0) invert(1)"></div><div class="a url">bellstocks.tech/einstein/v3-evolve</div>
<h1 class="a">${blocked.length} hit the glass.<em>None got through.</em></h1>
<div class="a card" style="left:200px"><h4>BELL POOL · WITH OUR HOOK<img src="${A}bell-logo-transparent.png" style="height:28px;filter:brightness(1.3)"></h4><div class="v"><b>0.0 bps</b><span>against holding<br>${bell.swaps} swaps taken</span></div></div>
<div class="a card red" style="left:930px"><h4>PLAIN V4 POOL · NO HOOK<img src="/apps/web/public/landing/partners/uniswap.svg" style="height:25px;filter:brightness(0) invert(1)"></h4><div class="v"><b>${control.netBps.toFixed(1)} bps</b><span>against holding<br>${control.swaps} swaps went in</span></div></div>
<div class="a key"><span><i style="background:#FF4D64;box-shadow:0 0 12px #FF4D64"></i>${n('cap')} trade cap</span><span><i style="background:#FFC15E;box-shadow:0 0 12px #FFC15E"></i>${n('auction')} auction</span><span><i style="border:2px dashed #fff"></i>${n('down')} our own downtime</span><span style="color:rgba(255,255,255,.75)">26 to 30 Nov</span></div>
<p class="a note">Illustration of on-chain results · the gap is not BELL earning more · bot flow only, about 1.10 USDG per pool · E1 to E8 pass on an archive RPC, E9 partial · not audited</p>

<script type="module">
import * as THREE from 'three';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
const D = ${data};
const W = 1600, H = 900;
await document.fonts.load('700 100px "Instrument Sans"'); await document.fonts.load('600 20px "Geist Mono"');
let seed = 11; const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
const renderer = new THREE.WebGLRenderer({ antialias: true });
renderer.setSize(W, H); renderer.setPixelRatio(1); renderer.toneMapping = THREE.ACESFilmicToneMapping; renderer.toneMappingExposure = 0.92;
document.getElementById('c').appendChild(renderer.domElement);
const scene = new THREE.Scene();
const bg = document.createElement('canvas'); bg.width = 1600; bg.height = 900; const g = bg.getContext('2d');
g.fillStyle = '#0c0709'; g.fillRect(0, 0, 1600, 900);
const glow = (x, y, r, c) => { const gr = g.createRadialGradient(x, y, 0, x, y, r); gr.addColorStop(0, c); gr.addColorStop(1, 'rgba(0,0,0,0)'); g.fillStyle = gr; g.fillRect(0, 0, 1600, 900); };
glow(520, 500, 620, 'rgba(176,44,62,.62)'); glow(1230, 560, 520, 'rgba(150,34,52,.45)'); glow(800, 900, 800, 'rgba(120,30,42,.5)'); glow(1560, 150, 520, 'rgba(120,36,50,.4)');
const bgt = new THREE.CanvasTexture(bg); bgt.colorSpace = THREE.SRGBColorSpace; scene.background = bgt;
scene.environment = new THREE.PMREMGenerator(renderer).fromScene(new RoomEnvironment(), 0.04).texture; scene.environmentIntensity = 0.4;
const cam = new THREE.PerspectiveCamera(30, W / H, 0.1, 200);
cam.position.set(0, 5.4, 19.5); cam.lookAt(0, 2.5, 0); cam.setViewOffset(W, H, 0, -22, W, H);
const key = new THREE.DirectionalLight(0xffffff, 1.4); key.position.set(-3, 9, 7); scene.add(key);
const pl = (c, i, x, y, z) => { const l = new THREE.PointLight(c, i, 30, 2); l.position.set(x, y, z); scene.add(l); };
pl(0xff5068, 30, -3.4, 1.4, 1.2); pl(0xffb199, 30, -8, 5, 4); pl(0xff3a55, 22, 3.7, 0.9, 1);

const add = THREE.AdditiveBlending;
const flat = (c, o = 1) => new THREE.MeshBasicMaterial({ color: c, transparent: true, opacity: o, blending: add, depthWrite: false, side: THREE.DoubleSide });
const torus = (x, y, z, r, t, c, o) => { const m = new THREE.Mesh(new THREE.TorusGeometry(r, t, 12, 160), flat(c, o)); m.rotation.x = Math.PI / 2; m.position.set(x, y, z); scene.add(m); return m; };
const dot = document.createElement('canvas'); dot.width = dot.height = 128; { const d = dot.getContext('2d'); const gr = d.createRadialGradient(64, 64, 0, 64, 64, 64); gr.addColorStop(0, 'rgba(255,255,255,1)'); gr.addColorStop(.25, 'rgba(255,255,255,.55)'); gr.addColorStop(1, 'rgba(255,255,255,0)'); d.fillStyle = gr; d.fillRect(0, 0, 128, 128); }
const dotT = new THREE.CanvasTexture(dot);
const sprite = (p, s, c, o) => { const m = new THREE.Sprite(new THREE.SpriteMaterial({ map: dotT, color: c, opacity: o, blending: add, depthWrite: false, transparent: true })); m.position.copy(p); m.scale.setScalar(s); scene.add(m); };
const streak = (curve, c, r, o, dashed) => { const N = 46; for (let i = 0; i < N; i++) { if (dashed && i % 5 > 1) continue; const t0 = i / N, t1 = (i + 1) / N; const seg = new THREE.TubeGeometry(new THREE.LineCurve3(curve.getPoint(t0), curve.getPoint(t1)), 1, 0.004 + r * Math.pow(t1, 1.6), 8); scene.add(new THREE.Mesh(seg, flat(c, o * Math.pow(t1, 1.5)))); } };

// floor: dark, with faint rings
const floor = new THREE.Mesh(new THREE.CircleGeometry(40, 96), new THREE.MeshBasicMaterial({ color: 0x0b0507, transparent: true, opacity: 0.5, depthWrite: false })); floor.rotation.x = -Math.PI / 2; floor.position.y = -0.02; scene.add(floor);
const BX = -3.55, PX = 3.75;
for (let i = 1; i < 5; i++) { torus(BX, 0, 0, 2.25 + i * 0.55, 0.006, 0xff7a88, 0.28 / i); torus(PX, 0, 0, 2.0 + i * 0.5, 0.006, 0xff7a88, 0.2 / i); }

// coins carrying the official NVDA and USDG marks
const load = (src) => new Promise((ok, no) => { const im = new Image(); im.onload = () => ok(im); im.onerror = no; im.src = src; });
const marks = [await load('${A}tokens/nvda.svg'), await load('${A}tokens/usdg.png')];
const faces = marks.map((im, k) => { const c = document.createElement('canvas'); c.width = c.height = 256; const d = c.getContext('2d'); d.fillStyle = '#f4efee'; d.beginPath(); d.arc(128, 128, 128, 0, Math.PI * 2); d.fill(); const s = k ? 256 : 214; d.drawImage(im, 128 - s / 2, 128 - s / 2, s, s); const tx = new THREE.CanvasTexture(c); tx.colorSpace = THREE.SRGBColorSpace; tx.anisotropy = 8; return tx; });
function token(p, r, k, o, glowColor) {
  const grp = new THREE.Group(); grp.position.copy(p);
  grp.add(new THREE.Mesh(new THREE.CircleGeometry(r, 64), new THREE.MeshBasicMaterial({ map: faces[k], color: 0xd9d3d2, transparent: true, opacity: o })));
  grp.add(new THREE.Mesh(new THREE.TorusGeometry(r, 0.022, 10, 64), new THREE.MeshBasicMaterial({ color: glowColor, transparent: true, opacity: o })));
  grp.lookAt(cam.position); grp.rotateY((rnd() - .5) * 0.7); grp.rotateX((rnd() - .5) * 0.5); scene.add(grp);
}

// the glass bell
const prof = [[2.18, 0.1], [2.02, 0.24], [1.76, 0.55], [1.62, 1.1], [1.55, 1.9], [1.46, 2.55], [1.26, 3.1], [0.94, 3.47], [0.52, 3.68], [0.001, 3.74]].map(([x, y]) => new THREE.Vector2(x, y));
const smooth = new THREE.SplineCurve(prof).getPoints(90);
const bellGeo = new THREE.LatheGeometry(smooth, 128);
const body = new THREE.Mesh(bellGeo, new THREE.MeshPhysicalMaterial({ color: 0xffdfe2, transparent: true, opacity: 0.07, roughness: 0.04, clearcoat: 1, envMapIntensity: 1.8, side: THREE.DoubleSide, depthWrite: false })); body.position.x = BX; scene.add(body);
const fres = new THREE.ShaderMaterial({ transparent: true, blending: add, depthWrite: false, side: THREE.FrontSide, vertexShader: 'varying vec3 n; varying vec3 v; void main(){ vec4 mv = modelViewMatrix*vec4(position,1.); n = normalize(normalMatrix*normal); v = -mv.xyz; gl_Position = projectionMatrix*mv; }', fragmentShader: 'varying vec3 n; varying vec3 v; void main(){ float f = pow(1.-abs(dot(normalize(n),normalize(v))), 2.6); gl_FragColor = vec4(vec3(1.0,.62,.66)*f*.72, f); }' });
const rimm = new THREE.Mesh(bellGeo, fres); rimm.position.x = BX; scene.add(rimm);
torus(BX, 0.1, 0, 2.18, 0.034, 0xffc9cf, 0.85); torus(BX, 0.3, 0, 1.98, 0.012, 0xffb8bf, 0.7); torus(BX, 3.1, 0, 1.265, 0.01, 0xffb8bf, 0.55);
const crown = new THREE.Mesh(new THREE.TorusGeometry(0.34, 0.085, 20, 64), new THREE.MeshPhysicalMaterial({ color: 0xffeef0, roughness: 0.1, metalness: 0.6, clearcoat: 1, emissive: 0xff8f9c, emissiveIntensity: 0.12 })); crown.position.set(BX, 4.03, 0); scene.add(crown);
const calm = new THREE.Mesh(new THREE.CylinderGeometry(1.5, 1.6, 0.4, 96), new THREE.MeshPhysicalMaterial({ color: 0xd8485c, emissive: 0x7a1424, emissiveIntensity: 0.55, roughness: 0.06, clearcoat: 1, transparent: true, opacity: 0.88 })); calm.position.set(BX, 0.22, 0); scene.add(calm);
torus(BX, 0.43, 0, 1.0, 0.007, 0xffffff, 0.55); torus(BX, 0.43, 0, 0.55, 0.007, 0xffffff, 0.4);

// the 14 swaps bursting on the glass: left side of the bell, oldest at the top
const radiusAt = (y) => { let best = smooth[0]; for (const p of smooth) if (Math.abs(p.y - y) < Math.abs(best.y - y)) best = p; return best.x; };
const order = [0, 7, 2, 9, 4, 11, 1, 8, 3, 13, 5, 10, 6, 12];
D.kinds.forEach((k, i) => {
  const row = order[i]; const y = 0.62 + (row / 13) * 2.85; const side = row % 2 ? -1 : 1;
  const az = side > 0 ? Math.PI * (0.80 + 0.11 * rnd()) : Math.PI * (0.08 + 0.12 * rnd());
  const rr = radiusAt(y) + 0.03; const hit = new THREE.Vector3(BX + rr * Math.cos(az), y, rr * Math.sin(az));
  const dir = new THREE.Vector3(Math.cos(az), 0.12 + 0.3 * (y / 3.5), Math.sin(az) * 0.55).normalize();
  const len = (side > 0 ? 2.3 : 1.35) + rnd() * 0.8;
  const far = hit.clone().addScaledVector(dir, len);
  const c = k === 'cap' ? 0xff4d64 : k === 'auction' ? 0xffc15e : 0xe8dde0;
  const ghost = k === 'down';
  streak(new THREE.LineCurve3(far, hit), c, 0.045, ghost ? 0.75 : 1, ghost);
  const nrm = new THREE.Vector3(Math.cos(az), 0.15, Math.sin(az)).normalize();
  for (const [r, o] of [[0.15, 0.95], [0.29, 0.4]]) { const ring = new THREE.Mesh(new THREE.TorusGeometry(r, 0.012, 8, 48), flat(c, ghost ? o * 0.6 : o)); ring.position.copy(hit); ring.lookAt(hit.clone().add(nrm)); scene.add(ring); }
  sprite(hit, ghost ? 0.34 : 0.6, c, ghost ? 0.4 : 0.8); if (!ghost) sprite(hit, 0.15, 0xffffff, 0.9);
  token(hit.clone().addScaledVector(dir, len * 0.46), 0.2, i % 2, ghost ? 0.38 : 1, c);
  for (let s = 0; s < (ghost ? 5 : 15); s++) { const v = new THREE.Vector3(rnd() - .5, rnd() - .5, rnd() - .5).normalize().addScaledVector(nrm, .9).normalize(); const a = hit.clone().addScaledVector(v, .14 + rnd() * .2); const b = a.clone().addScaledVector(v, .05 + rnd() * .28); streak(new THREE.LineCurve3(b, a), c, 0.012, 0.9, false); }
});

// the plain pool: open, a vortex, and the 13 swaps diving into it
const lip = new THREE.Mesh(new THREE.TorusGeometry(1.82, 0.15, 28, 160), new THREE.MeshPhysicalMaterial({ color: 0x8a2234, roughness: 0.18, metalness: 0.75, clearcoat: 1 })); lip.rotation.x = Math.PI / 2; lip.position.set(PX, 0.52, 0); scene.add(lip);
const side = new THREE.Mesh(new THREE.CylinderGeometry(1.82, 1.9, 0.52, 128, 1, true), new THREE.MeshPhysicalMaterial({ color: 0x4a111d, roughness: 0.25, metalness: 0.6, clearcoat: 1, side: THREE.DoubleSide })); side.position.set(PX, 0.26, 0); scene.add(side);
const hole = new THREE.Mesh(new THREE.CircleGeometry(1.74, 96), new THREE.MeshBasicMaterial({ color: 0x12040a })); hole.rotation.x = -Math.PI / 2; hole.position.set(PX, 0.4, 0); scene.add(hole);
torus(PX, 0.66, 0, 1.82, 0.012, 0xffc4ca, 0.85);
for (let arm = 0; arm < 7; arm++) { const pts = []; for (let i = 0; i <= 80; i++) { const f = i / 80; const a = arm / 7 * Math.PI * 2 + f * 4.6; const r = 1.66 * (1 - f) + 0.08; pts.push(new THREE.Vector3(PX + r * Math.cos(a), 0.47 + 0.02 * f, r * Math.sin(a))); } streak(new THREE.CatmullRomCurve3(pts), arm % 2 ? 0xff4d64 : 0xff98a4, 0.032, 0.9, false); }
sprite(new THREE.Vector3(PX, 0.55, 0), 1.1, 0xff3a55, 0.55);
for (let i = 0; i < D.taken; i++) {
  const f = i / (D.taken - 1); const a = Math.PI * (1.02 - 1.04 * f);
  const start = new THREE.Vector3(PX + 2.6 * Math.cos(a), 1.45 + 2.3 * Math.sin(a), 0);
  const end = new THREE.Vector3(PX + 0.7 * Math.cos(a), 0.62, 0.35 * Math.sin(i * 1.7));
  const mid = start.clone().lerp(end, 0.45); mid.y += 0.55;
  const head = start.clone().lerp(end, 0.12);
  streak(new THREE.QuadraticBezierCurve3(end, mid, head), 0xff8793, 0.012, 0.34, false);
  sprite(head, 0.72, 0xff6a7a, 0.34);
  token(head, 0.235, i % 2, 1, 0xffb9c1);
}
for (let i = 0; i < 320; i++) sprite(new THREE.Vector3((rnd() - .5) * 20, rnd() * 7, (rnd() - .5) * 8 - 1), 0.025 + rnd() * 0.07, rnd() > .5 ? 0xffb3bc : 0xffffff, 0.15 + rnd() * 0.45);

const composer = new EffectComposer(renderer);
composer.addPass(new RenderPass(scene, cam));
composer.addPass(new UnrealBloomPass(new THREE.Vector2(W, H), 0.36, 0.45, 0.72));
composer.addPass(new OutputPass());
composer.render();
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
