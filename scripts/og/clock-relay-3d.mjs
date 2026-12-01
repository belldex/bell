#!/usr/bin/env node
/**
 * Real 3D version of the Clock Relay X image, rendered with three.js (already in node_modules) in headless Chrome. Two glass slabs: Robinhood Chain below,
 * Base above. Each carries the same 24 hour dial, with the sessions as raised arcs whose height is the fee. A beam rises from the halt on the lower dial
 * through two rings, LayerZero Labs and Paxos, to the upper dial where Base reads the halt. Background generated in BELL colours; logos are the official
 * files (assets/brands, partners/robinhood.svg). Data: evidence/clock-relay/progress.json.
 *   node scripts/og/clock-relay-3d.mjs
 */
import http from 'node:http';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { execFile } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import path from 'node:path';

const root = path.resolve(new URL('../../', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'));
const prog = JSON.parse(readFileSync(path.join(root, 'evidence/clock-relay/progress.json'), 'utf8'));
const x = prog.claims.C6.txs;
const sh = (h) => `${h.slice(0, 8)}…${h.slice(-4)}`;
const T = '/node_modules/.pnpm/three@0.186.1/node_modules/three/';
const A = '/apps/web/public/assets/';
const B = '/apps/web/public/assets/brands/';
const RH = '/apps/web/public/landing/partners/robinhood.svg';

const claims = ['Verified source', 'Two independent DVNs', 'Clock lands on Base', 'Old state rejected (tests only)', 'Stale reads CLOSED', 'Halt and resume cross chains', 'A contract obeys the clock'];
const list = claims.map((c, i) => `<div class="cl"><span class="${i === 3 ? 'ts' : 'ck'}">${i === 3 ? '·' : '✓'}</span>${c}</div>`).join('');
const callout = (top, time, text, hash) => `<div class="a co" style="left:1336px;top:${top}px"><div class="mono ct">${time}</div><div class="cx">${text}</div><div class="mono ch">${sh(hash)}</div></div><div class="a" style="left:1316px;top:${top + 46}px;width:20px;height:1.5px;background:rgba(255,255,255,.7)"></div>`;
const bracket = (top, h) => `<div class="a" style="left:1316px;top:${top}px;width:1.5px;height:${h}px;background:rgba(255,255,255,.7)"></div>`;

const html = `<!doctype html><html><head><meta charset="utf-8"><style>
@font-face{font-family:"Instrument Sans";src:url("${A}instrument-sans-v4.woff2") format("woff2");font-weight:400 700}
@font-face{font-family:"Geist Mono";src:url("${A}geist-mono-v4.woff2") format("woff2");font-weight:400 700}
*{box-sizing:border-box;margin:0;padding:0}
html,body{width:1600px;height:900px;background:#0c0a0b;color:#F6F3EC;font-family:"Instrument Sans",system-ui,sans-serif;overflow:hidden;position:relative}
.a{position:absolute!important}
.blob{border-radius:50%;filter:blur(110px)}
.glass{background:linear-gradient(145deg,rgba(255,255,255,.26),rgba(255,255,255,.06) 50%,rgba(255,255,255,.12));border:1.5px solid rgba(255,255,255,.45);backdrop-filter:blur(26px) saturate(1.6);box-shadow:0 30px 60px rgba(0,0,0,.4),inset 0 1.5px 0 rgba(255,255,255,.65)}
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
.plate{border-radius:16px;display:flex;align-items:center;justify-content:center}
.co{width:176px;height:92px;padding:10px 14px;border-radius:16px;background:linear-gradient(145deg,rgba(255,255,255,.22),rgba(255,255,255,.06));border:1.5px solid rgba(255,255,255,.4);backdrop-filter:blur(20px)}
.ct{font-size:15px;font-weight:700;color:#fff}
.cx{font-size:15px;line-height:1.2;margin-top:3px;font-weight:500}
.ch{font-size:11px;margin-top:5px;color:rgba(255,255,255,.62)}
.note{left:92px;bottom:34px;font:600 12px/1 "Geist Mono",monospace;letter-spacing:.08em;color:rgba(255,255,255,.6);text-transform:uppercase}
.url{right:92px;bottom:26px;font-size:30px;font-weight:700;text-shadow:0 4px 24px rgba(0,0,0,.6)}
#c{left:0;top:0;width:1600px;height:900px}
.lbl{font-size:12px;letter-spacing:.16em;color:#fff}
</style>
<script type="importmap">{"imports":{"three":"${T}build/three.module.js","three/addons/":"${T}examples/jsm/"}}</script>
</head><body>
<div class="a blob" style="left:-260px;top:160px;width:820px;height:820px;background:#E0414F;opacity:.7"></div>
<div class="a blob" style="left:-120px;top:-300px;width:640px;height:640px;background:#8C2535;opacity:.7"></div>
<div class="a blob" style="right:-260px;top:60px;width:860px;height:860px;background:#E2606C;opacity:.7"></div>
<div class="a blob" style="right:140px;top:-340px;width:620px;height:620px;background:#B8323F;opacity:.55"></div>
<div class="a blob" style="left:700px;top:380px;width:520px;height:420px;background:#FF8A70;opacity:.32"></div>
<svg class="a" style="left:0;top:0" width="1600" height="900"><defs><filter id="grain"><feTurbulence type="fractalNoise" baseFrequency=".9" numOctaves="2" seed="9"/><feColorMatrix values="0 0 0 0 1  0 0 0 0 1  0 0 0 0 1  0 0 0 .6 0"/></filter></defs><rect width="1600" height="900" filter="url(#grain)" opacity=".09"/></svg>
<div class="a" style="inset:0;background:linear-gradient(180deg,rgba(12,10,11,0) 55%,rgba(12,10,11,.55))"></div>

<img class="a logo" src="${A}bell-logo-transparent.png">
<div class="a tag"><b>CLOCK RELAY</b><span>LIVE ON MAINNET</span></div>
<h1 class="a">One clock.<br><em>Two chains.</em></h1>
<p class="a para">BELL's market clock for ANT and NVDA, sent from Robinhood Chain to Base over LayerZero. No owner, no proxy, two verifiers on every message. A halt on one chain made a contract on the other refuse to run.</p>
<div class="a six">6/7</div><div class="a sixc">PROVEN ON MAINNET<br>THE 7TH IS<br>PROVEN IN TESTS</div>
<div class="a cls">${list}</div>

<div id="c" class="a"></div>
<svg class="a" id="lines" style="left:0;top:0" width="1600" height="900"></svg>
<div id="lz" class="a glass plate" style="width:160px;height:66px"><img src="${B}layerzero.png" style="width:122px;filter:invert(1)"></div>
<div id="px" class="a glass plate" style="width:160px;height:66px;background:linear-gradient(145deg,rgba(255,255,255,.92),rgba(255,255,255,.74))"><img src="${B}paxos.png" style="width:122px"></div>
<div id="lz-l" class="a mono lbl">GATE 1 · VERIFIES</div><div id="px-l" class="a mono lbl">GATE 2 · VERIFIES</div>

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

<script type="module">
import * as THREE from 'three';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
const W = 1600, H = 900;
await document.fonts.load('700 100px "Instrument Sans"'); await document.fonts.load('600 20px "Geist Mono"');
const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
renderer.setSize(W, H); renderer.setPixelRatio(1);
renderer.toneMapping = THREE.ACESFilmicToneMapping; renderer.toneMappingExposure = 1.2; renderer.outputColorSpace = THREE.SRGBColorSpace;
document.getElementById('c').appendChild(renderer.domElement);
const scene = new THREE.Scene();
const pm = new THREE.PMREMGenerator(renderer);
scene.environment = pm.fromScene(new RoomEnvironment(), 0.04).texture;
const cam = new THREE.PerspectiveCamera(27, W / H, 0.1, 100);
cam.position.set(9.8, 7.35, 11.6); cam.lookAt(0, 1.65, 0);
cam.setViewOffset(W, H, -225, -10, W, H);
scene.add(new THREE.AmbientLight(0xffe9ea, 0.5));
const key = new THREE.DirectionalLight(0xffffff, 2.2); key.position.set(4, 8, 5); scene.add(key);
const rose = new THREE.PointLight(0xff6a78, 90, 30, 2); rose.position.set(-3.5, 3, 3.5); scene.add(rose);
const rim = new THREE.PointLight(0xffc0c6, 40, 30, 2); rim.position.set(4, 4.5, -3); scene.add(rim);

const SIZE = 3.75, SLAB_H = 0.16, GAP = 3.1;
const roundRect = (w, r) => { const s = new THREE.Shape(); const a = w / 2; s.moveTo(-a + r, -a); s.lineTo(a - r, -a); s.quadraticCurveTo(a, -a, a, -a + r); s.lineTo(a, a - r); s.quadraticCurveTo(a, a, a - r, a); s.lineTo(-a + r, a); s.quadraticCurveTo(-a, a, -a, a - r); s.lineTo(-a, -a + r); s.quadraticCurveTo(-a, -a, -a + r, -a); return s; };
const slabGeo = new THREE.ExtrudeGeometry(roundRect(SIZE, 0.36), { depth: SLAB_H, bevelEnabled: true, bevelSize: 0.03, bevelThickness: 0.03, bevelSegments: 3, curveSegments: 18 });
slabGeo.rotateX(-Math.PI / 2);
const glass = new THREE.MeshPhysicalMaterial({ color: 0xffffff, transparent: true, opacity: 0.3, roughness: 0.06, metalness: 0, clearcoat: 1, clearcoatRoughness: 0.04, envMapIntensity: 1.7, side: THREE.DoubleSide, depthWrite: false });
const edgeMat = new THREE.LineBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.7 });

const ang = (h) => ((h % 24) / 24) * Math.PI * 2;
const TH = (fee) => (10 + (fee / 10000) * 62) / 100;
const R0 = 1.12;
const SESS = [
  { from: 20, to: 28, fee: 5000, color: 0x8a2d38 }, { from: 4, to: 9.5, fee: 3000, color: 0xe0586a },
  { from: 9.5, to: 16, fee: 500, color: 0xf6f3ec }, { from: 16, to: 20, fee: 3000, color: 0xe0586a },
];
const sector = (h1, h2, r1, r2) => { const s = new THREE.Shape(); const n = 48; const a1 = (h1 / 24) * Math.PI * 2, a2 = (h2 / 24) * Math.PI * 2; for (let i = 0; i <= n; i++) { const a = a1 + (a2 - a1) * (i / n); const px = r2 * Math.sin(a), py = r2 * Math.cos(a); i ? s.lineTo(px, py) : s.moveTo(px, py); } for (let i = n; i >= 0; i--) { const a = a1 + (a2 - a1) * (i / n); s.lineTo(r1 * Math.sin(a), r1 * Math.cos(a)); } s.closePath(); return s; };

const faceTexture = (state) => {
  const S = 1024, c = document.createElement('canvas'); c.width = c.height = S; const g = c.getContext('2d'); const k = S / (SIZE - 0.5); const cx = S / 2;
  g.translate(cx, cx);
  g.strokeStyle = 'rgba(255,255,255,.5)'; g.lineWidth = 3; g.setLineDash([2, 7]); g.beginPath(); g.arc(0, 0, (R0 + TH(10000) / 2) * k, 0, Math.PI * 2); g.lineWidth = TH(10000) * k; g.strokeStyle = 'rgba(255,255,255,.14)'; g.stroke(); g.setLineDash([]);
  for (let i = 0; i < 96; i++) { const a = (i / 96) * Math.PI * 2; const major = i % 4 === 0; const r1 = (R0 - (major ? 0.2 : 0.1)) * k, r2 = (R0 - 0.03) * k; g.strokeStyle = 'rgba(255,255,255,' + (major ? 0.8 : 0.4) + ')'; g.lineWidth = major ? 4 : 2; g.beginPath(); g.moveTo(r1 * Math.sin(a), -r1 * Math.cos(a)); g.lineTo(r2 * Math.sin(a), -r2 * Math.cos(a)); g.stroke(); }
  g.fillStyle = 'rgba(255,255,255,.8)'; g.font = '600 26px "Geist Mono"'; g.textAlign = 'center'; g.textBaseline = 'middle';
  for (const h of [0, 6, 12, 18]) { const a = ang(h), r = (R0 - 0.36) * k; g.fillText(String(h).padStart(2, '0'), r * Math.sin(a), -r * Math.cos(a)); }
  g.fillStyle = '#fff'; g.font = '700 ' + (state === 'rh' ? 130 : 96) + 'px "Instrument Sans"'; g.fillText(state === 'rh' ? 'HALT' : 'REFUSED', 0, -4);
  g.fillStyle = 'rgba(255,255,255,.75)'; g.font = '600 24px "Geist Mono"'; g.fillText(state === 'rh' ? 'RECORDED 09:49:45 UTC' : 'BASE READS HALT PHASE 1', 0, 78);
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 8; return t;
};

const HALT_H = 4 + 49 / 60;
const makeSlab = (state, y) => {
  const grp = new THREE.Group(); grp.position.y = y;
  const slab = new THREE.Mesh(slabGeo, glass); grp.add(slab);
  grp.add(new THREE.LineSegments(new THREE.EdgesGeometry(slabGeo, 30), edgeMat));
  const top = SLAB_H + 0.06;
  const face = new THREE.Mesh(new THREE.PlaneGeometry(SIZE - 0.5, SIZE - 0.5), new THREE.MeshBasicMaterial({ map: faceTexture(state), transparent: true, depthWrite: false })); face.rotation.x = -Math.PI / 2; face.position.y = top + 0.002; grp.add(face);
  for (const s of SESS) {
    const geo = new THREE.ExtrudeGeometry(sector(s.from, s.to, R0, R0 + TH(s.fee)), { depth: 0.1 + (s.fee / 10000) * 0.22, bevelEnabled: true, bevelSize: 0.012, bevelThickness: 0.012, bevelSegments: 2, curveSegments: 4 });
    geo.rotateX(-Math.PI / 2);
    const dim = state === 'base';
    const mat = new THREE.MeshPhysicalMaterial({ color: dim ? new THREE.Color(s.color).multiplyScalar(0.45) : s.color, roughness: 0.28, metalness: 0.1, clearcoat: 0.8, envMapIntensity: 1.1, emissive: dim ? 0x000000 : new THREE.Color(s.color).multiplyScalar(0.08) });
    const m = new THREE.Mesh(geo, mat); m.position.y = top; grp.add(m);
  }
  const mr = R0 + TH(3000) / 2; const mx = mr * Math.sin(ang(HALT_H)), mz = -mr * Math.cos(ang(HALT_H));
  if (state === 'rh') {
    const orb = new THREE.Mesh(new THREE.SphereGeometry(0.12, 32, 24), new THREE.MeshStandardMaterial({ color: 0xffffff, emissive: 0xffffff, emissiveIntensity: 2.2 })); orb.position.set(mx, top + 0.34, mz); grp.add(orb);
    for (const [r, o] of [[0.26, 0.9], [0.46, 0.45]]) { const ring = new THREE.Mesh(new THREE.TorusGeometry(r, 0.012, 12, 64), new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: o })); ring.rotation.x = Math.PI / 2; ring.position.set(mx, top + 0.3, mz); grp.add(ring); }
  } else {
    const xm = new THREE.MeshStandardMaterial({ color: 0xffffff, emissive: 0xffffff, emissiveIntensity: 1.2 });
    for (const sgn of [1, -1]) { const bar = new THREE.Mesh(new THREE.BoxGeometry(0.34, 0.04, 0.07), xm); bar.rotation.y = sgn * Math.PI / 4; bar.position.set(mx, top + 0.3, mz); grp.add(bar); }
    const ring = new THREE.Mesh(new THREE.TorusGeometry(0.24, 0.016, 12, 64), new THREE.MeshBasicMaterial({ color: 0xffffff })); ring.rotation.x = Math.PI / 2; ring.position.set(mx, top + 0.3, mz); grp.add(ring);
  }
  scene.add(grp); return grp;
};
makeSlab('rh', 0); makeSlab('base', GAP);

// beam and the two gates
const beamMat = new THREE.MeshStandardMaterial({ color: 0xffffff, emissive: 0xffffff, emissiveIntensity: 2.4 });
const y0 = 0.5, y1 = GAP + 0.1;
const beam = new THREE.Mesh(new THREE.CylinderGeometry(0.035, 0.035, y1 - y0, 24), beamMat); beam.position.y = (y0 + y1) / 2; scene.add(beam);
const halo = new THREE.Mesh(new THREE.CylinderGeometry(0.11, 0.11, y1 - y0, 24, 1, true), new THREE.MeshBasicMaterial({ color: 0xffd0d4, transparent: true, opacity: 0.22, blending: THREE.AdditiveBlending, depthWrite: false })); halo.position.copy(beam.position); scene.add(halo);
const gateY = [1.05, 2.05];
for (const gy of gateY) {
  const ring = new THREE.Mesh(new THREE.TorusGeometry(0.92, 0.04, 20, 96), new THREE.MeshStandardMaterial({ color: 0xffffff, emissive: 0xffffff, emissiveIntensity: 1.3, roughness: 0.2 })); ring.rotation.x = Math.PI / 2; ring.position.y = gy; scene.add(ring);
  const disc = new THREE.Mesh(new THREE.CircleGeometry(0.92, 64), new THREE.MeshPhysicalMaterial({ color: 0xffffff, transparent: true, opacity: 0.1, roughness: 0.05, clearcoat: 1, side: THREE.DoubleSide, depthWrite: false })); disc.rotation.x = Math.PI / 2; disc.position.y = gy; scene.add(disc);
}
const pk = new THREE.Mesh(new THREE.SphereGeometry(0.1, 24, 16), beamMat); pk.position.y = 0.62; scene.add(pk);

renderer.render(scene, cam);

// anchor the logo plates to the gates
const proj = (v) => { const p = v.clone().project(cam); return [(p.x + 1) / 2 * W, (1 - p.y) / 2 * H]; };
const lines = document.getElementById('lines');
const put = (id, lid, gy, side) => {
  const [gx, gyy] = proj(new THREE.Vector3(-0.92, gy, 0)); const el = document.getElementById(id);
  const left = gx - 230, top = gyy - 33; el.style.left = left + 'px'; el.style.top = top + 'px';
  const l = document.getElementById(lid); l.style.left = left + 'px'; l.style.top = (top - 22) + 'px';
  lines.insertAdjacentHTML('beforeend', '<line x1="' + (left + 160) + '" y1="' + (top + 33) + '" x2="' + gx + '" y2="' + gyy + '" stroke="#fff" stroke-opacity=".75" stroke-width="1.5"/><circle cx="' + gx + '" cy="' + gyy + '" r="4" fill="#fff"/>');
};
put('lz', 'lz-l', gateY[1]); put('px', 'px-l', gateY[0]);
document.body.dataset.ready = '1';
</script>
</body></html>`;

const server = http.createServer((req, res) => {
  const u = decodeURIComponent((req.url || '/').split('?')[0]);
  if (u === '/page.html') { res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }); res.end(html); return; }
  const f = path.resolve(root, '.' + u);
  if (!f.startsWith(root) || !existsSync(f) || !statSync(f).isFile()) { res.writeHead(404); res.end('no'); return; }
  const ext = path.extname(f).toLowerCase();
  const type = { '.js': 'text/javascript', '.mjs': 'text/javascript', '.woff2': 'font/woff2', '.png': 'image/png', '.svg': 'image/svg+xml', '.jpg': 'image/jpeg' }[ext] || 'application/octet-stream';
  res.writeHead(200, { 'content-type': type }); res.end(readFileSync(f));
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const port = server.address().port;
const out = path.join(root, 'apps/web/public/og/clock-relay.png');
const chrome = ['C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', '/usr/bin/google-chrome', '/usr/bin/chromium'].find((p) => existsSync(p));
if (!chrome) { console.error('no Chrome or Edge found'); process.exit(1); }
const args = ['--headless=new', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', '--enable-webgl', '--hide-scrollbars', '--force-device-scale-factor=1', '--window-size=1600,900', '--virtual-time-budget=20000', `--screenshot=${out}`, `http://127.0.0.1:${port}/page.html`];
await new Promise((resolve) => execFile(chrome, args, { timeout: 120000 }, (err, so, se) => { if (err) console.error('chrome error', String(se).slice(0, 300)); resolve(); }));
server.close();
if (!existsSync(out)) { console.error('render failed'); process.exit(1); }
console.log(`wrote ${path.relative(root, out)} (${statSync(out).size} bytes)`);
