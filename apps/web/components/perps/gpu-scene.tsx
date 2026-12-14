'use client';

import { Minus, Plus, RotateCcw } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import * as THREE from 'three';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';

/* A stack of three BELL graphics cards, one per market, modelled in code. It turns freely to
   every side; the selected market's card slides out. A card's fans turn faster the more its index
   moved today. */

export type GpuCard = { name: string; price: string; speed: number };

const FAN_X = [-2.72, 0, 2.72];
const FAN_R = 1.2;
/** Where each card sits in the cascade. */
const SLOTS = [new THREE.Vector3(-0.75, 1.75, -2.1), new THREE.Vector3(0, 0, 0), new THREE.Vector3(0.75, -1.75, 2.1)];
/** Named views, as rotations of the whole stack. */
const VIEWS = {
  Front: new THREE.Euler(0.22, -0.46, -0.04),
  Back: new THREE.Euler(0.22, Math.PI - 0.46, 0.04),
  Side: new THREE.Euler(0.12, -Math.PI / 2 + 0.12, 0),
  Top: new THREE.Euler(1.25, -0.2, 0),
} as const;

/** A closed outline through the given points. */
function outline(points: [number, number][]) {
  const s = new THREE.Shape();
  points.forEach(([x, y], i) => (i ? s.lineTo(x, y) : s.moveTo(x, y)));
  s.closePath();
  return s;
}

function chamfered(w: number, h: number, c: number) {
  const x = w / 2;
  const y = h / 2;
  return outline([[-x + c, -y], [x - c, -y], [x, -y + c], [x, y - c], [x - c, y], [-x + c, y], [-x, y - c], [-x, -y + c]]);
}

const extrude = (shape: THREE.Shape, depth: number, bevel = 0.025) =>
  new THREE.ExtrudeGeometry(shape, { depth, bevelEnabled: bevel > 0, bevelSize: bevel, bevelThickness: bevel, bevelSegments: 2, curveSegments: 40 });

/** A fan blade as a real surface: swept forward, pitched at the root, flatter at the tip, cupped. */
function bladeGeometry() {
  const spans = 14;
  const chords = 10;
  const positions: number[] = [];
  const indices: number[] = [];
  for (let i = 0; i <= spans; i += 1) {
    const t = i / spans;
    const r = 0.34 + t * 0.76;
    const sweep = t * t * 0.62;
    const width = 0.5 + Math.sin(t * Math.PI * 0.85) * 0.2;
    const pitch = 0.62 - t * 0.3;
    for (let j = 0; j <= chords; j += 1) {
      const u = j / chords - 0.5;
      const angle = sweep + u * width;
      const cup = (0.25 - u * u) * 0.14;
      positions.push(Math.cos(angle) * r, Math.sin(angle) * r, u * width * r * Math.sin(pitch) * 0.55 + cup);
    }
  }
  const row = chords + 1;
  for (let i = 0; i < spans; i += 1) {
    for (let j = 0; j < chords; j += 1) {
      const a = i * row + j;
      indices.push(a, a + row, a + 1, a + 1, a + row, a + row + 1);
    }
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setIndex(indices);
  geometry.computeVertexNormals();
  return geometry;
}

/** A canvas texture that can be redrawn. `data` marks maps that are not colours. */
function painted(width: number, height: number, draw: (c: CanvasRenderingContext2D) => void, data = false) {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext('2d')!;
  draw(context);
  const texture = new THREE.CanvasTexture(canvas);
  if (!data) texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 8;
  const redraw = (next: (c: CanvasRenderingContext2D) => void) => {
    context.clearRect(0, 0, width, height);
    next(context);
    texture.needsUpdate = true;
  };
  return { texture, redraw };
}

/** Horizontal streaks, used as a roughness map for brushed metal. */
function brushed() {
  const map = painted(512, 512, (c) => {
    c.fillStyle = '#9a9a9a';
    c.fillRect(0, 0, 512, 512);
    for (let i = 0; i < 2600; i += 1) {
      const v = 90 + Math.floor(Math.random() * 130);
      c.fillStyle = `rgb(${v},${v},${v})`;
      c.fillRect(Math.random() * 512 - 80, Math.random() * 512, 40 + Math.random() * 200, 1);
    }
  }, true);
  map.texture.wrapS = map.texture.wrapT = THREE.RepeatWrapping;
  map.texture.repeat.set(0.16, 0.42);
  return map.texture;
}

/** Board print: traces, vias and silkscreen. */
function boardPrint() {
  return painted(1024, 416, (c) => {
    c.fillStyle = '#100407';
    c.fillRect(0, 0, 1024, 416);
    c.lineWidth = 2;
    for (let i = 0; i < 260; i += 1) {
      let x = Math.random() * 1024;
      let y = Math.random() * 416;
      c.strokeStyle = `rgba(190, 70, 70, ${0.25 + Math.random() * 0.35})`;
      c.beginPath();
      c.moveTo(x, y);
      for (let k = 0; k < 3; k += 1) {
        if (k % 2) y += (Math.random() - 0.5) * 70;
        else x += (Math.random() - 0.5) * 160;
        c.lineTo(x, y);
      }
      c.stroke();
      c.fillStyle = '#c9a45a';
      c.beginPath();
      c.arc(x, y, 2.4, 0, 7);
      c.fill();
    }
    c.fillStyle = 'rgba(255, 240, 235, .55)';
    c.font = '11px monospace';
    for (let i = 0; i < 90; i += 1) c.fillText(`${'CRLUQ'[i % 5]}${100 + i}`, Math.random() * 980, 14 + Math.random() * 390);
  }).texture;
}

const physical = (params: THREE.MeshPhysicalMaterialParameters) => new THREE.MeshPhysicalMaterial(params);

/** Geometry and materials the three cards share. */
function makeKit(logo: HTMLImageElement | null) {
  const grain = brushed();

  // Shroud: a chamfered frame with three openings.
  const face = chamfered(8.7, 3.6, 0.42);
  for (const x of FAN_X) {
    const hole = new THREE.Path();
    hole.absarc(x, 0, FAN_R + 0.09, 0, Math.PI * 2, true);
    face.holes.push(hole);
  }

  // Back plate, with flow-through slots behind the third fan.
  const plate = chamfered(8.6, 3.5, 0.3);
  for (let i = 0; i < 8; i += 1) {
    const x = 2.0 + i * 0.26;
    plate.holes.push(outline([[x, -1.15], [x + 0.13, -1.15], [x + 0.38, 1.15], [x + 0.25, 1.15]]));
  }

  // Bracket with its port cut-outs, drawn in the card's depth and height.
  const bracket = outline([[-0.7, -2.05], [0.62, -2.05], [0.62, 2.0], [-0.7, 2.0]]);
  for (const y of [-1.25, -0.55, 0.15, 0.85]) bracket.holes.push(outline([[-0.45, y], [0.05, y], [0.05, y + 0.42], [-0.45, y + 0.42]]));

  const cap = painted(256, 256, (c) => {
    const ring = c.createRadialGradient(128, 128, 20, 128, 128, 128);
    ring.addColorStop(0, '#2a2b30');
    ring.addColorStop(1, '#0b0b0d');
    c.fillStyle = ring;
    c.fillRect(0, 0, 256, 256);
    c.strokeStyle = '#d7d3d0';
    c.lineWidth = 5;
    c.beginPath();
    c.arc(128, 128, 110, 0, Math.PI * 2);
    c.stroke();
    if (logo) c.drawImage(logo, 66, 66, 124, 124);
  });

  return {
    logo,
    cap,
    grain,
    boardMap: boardPrint(),
    shroud: extrude(face, 0.3, 0.04),
    plate: extrude(plate, 0.06, 0.015),
    bracket: extrude(bracket, 0.07, 0.01),
    blade: bladeGeometry(),
    fin: new THREE.BoxGeometry(0.022, 3.18, 0.6),
    capacitor: new THREE.CylinderGeometry(0.075, 0.075, 0.2, 14),
    screw: new THREE.CylinderGeometry(0.085, 0.085, 0.07, 18),
    slot: new THREE.BoxGeometry(0.1, 0.022, 0.01),
    shroudMat: physical({ color: 0x1b1c20, metalness: 0.75, roughness: 0.55, roughnessMap: grain, clearcoat: 0.35, clearcoatRoughness: 0.4 }),
    aluminium: physical({ color: 0xb9b6b4, metalness: 1, roughness: 0.55, roughnessMap: grain }),
    gunmetal: physical({ color: 0x45464c, metalness: 1, roughness: 0.6, roughnessMap: grain }),
    red: physical({ color: 0x8e1424, metalness: 0.85, roughness: 0.42, roughnessMap: grain, clearcoat: 0.6 }),
    plastic: physical({ color: 0x0d0d0f, metalness: 0.1, roughness: 0.55, clearcoat: 0.15 }),
    bladeMat: physical({ color: 0x141418, metalness: 0.25, roughness: 0.34, clearcoat: 0.6, clearcoatRoughness: 0.25, side: THREE.DoubleSide }),
    gold: physical({ color: 0xe9b954, metalness: 1, roughness: 0.28 }),
    finMat: physical({ color: 0x9a9895, metalness: 1, roughness: 0.42 }),
    copper: physical({ color: 0xbd7442, metalness: 1, roughness: 0.3 }),
    silicon: physical({ color: 0x17181a, metalness: 0.3, roughness: 0.45 }),
    sleeveRed: physical({ color: 0x9c1b2b, roughness: 0.7, metalness: 0.1 }),
    sleeveBlack: physical({ color: 0x121214, roughness: 0.7, metalness: 0.1 }),
  };
}

type Kit = ReturnType<typeof makeKit>;

function buildCard(kit: Kit) {
  const card = new THREE.Group();
  // Each card has its own light, so the selected one can burn brighter.
  const glow = new THREE.MeshStandardMaterial({ color: 0xff5964, emissive: 0xe0434f, emissiveIntensity: 1.2, roughness: 0.35 });
  const add = (geometry: THREE.BufferGeometry, material: THREE.Material | THREE.Material[], x = 0, y = 0, z = 0) => {
    const mesh = new THREE.Mesh(geometry, material);
    mesh.position.set(x, y, z);
    card.add(mesh);
    return mesh;
  };
  const box = (w: number, h: number, d: number, material: THREE.Material, x: number, y: number, z: number) => add(new THREE.BoxGeometry(w, h, d), material, x, y, z);
  const instances = (geometry: THREE.BufferGeometry, material: THREE.Material, placements: [number, number, number][], tilt = 0) => {
    const mesh = new THREE.InstancedMesh(geometry, material, placements.length);
    const matrix = new THREE.Matrix4();
    const turn = new THREE.Matrix4().makeRotationX(tilt);
    placements.forEach(([x, y, z], i) => mesh.setMatrixAt(i, matrix.makeTranslation(x, y, z).multiply(turn)));
    card.add(mesh);
    return mesh;
  };
  const tube = (points: [number, number, number][], radius: number, material: THREE.Material) =>
    add(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(points.map((p) => new THREE.Vector3(...p))), 24, radius, 8), material);

  // Circuit board, printed on both faces.
  const boardFace = new THREE.MeshStandardMaterial({ map: kit.boardMap, roughness: 0.6, metalness: 0.25 });
  add(new THREE.BoxGeometry(8.3, 3.42, 0.09), [kit.silicon, kit.silicon, kit.silicon, kit.silicon, boardFace, boardFace], -0.08, 0, -0.66);
  // Edge connector.
  box(4.9, 0.2, 0.09, kit.silicon, -0.85, -1.8, -0.66);
  instances(new THREE.BoxGeometry(0.062, 0.27, 0.1), kit.gold,
    Array.from({ length: 46 }, (_, i) => i).filter((i) => i !== 9 && i !== 10).map((i) => [-3.18 + i * 0.102, -1.93, -0.66]));
  // Parts along the top edge: capacitors, chokes and memory.
  instances(kit.capacitor, kit.aluminium, Array.from({ length: 16 }, (_, i) => [-3.5 + i * 0.2, 1.76, -0.55]), Math.PI / 2);
  for (let i = 0; i < 9; i += 1) box(0.2, 0.2, 0.16, kit.gunmetal, -0.1 + i * 0.27, 1.77, -0.56);
  for (let i = 0; i < 4; i += 1) box(0.44, 0.16, 0.1, kit.silicon, -3.4 + i * 0.6, -1.66, -0.58);

  // Heatsink: fins the whole length, a copper base, and heat pipes looping out of the far end.
  instances(kit.fin, kit.finMat, Array.from({ length: 168 }, (_, i) => [-4.17 + i * 0.05, -0.03, -0.3]));
  box(2.6, 1.7, 0.1, kit.copper, -0.6, 0, -0.55);
  for (const [y, reach] of [[1.28, 4.42], [0.82, 4.55], [-0.82, 4.55], [-1.28, 4.42]] as const) {
    tube([[-1.6, y * 0.35, -0.5], [0.6, y * 0.8, -0.44], [3.4, y, -0.4], [reach, y * 0.92, -0.3], [reach, y * 0.72, -0.12]], 0.075, kit.copper);
    add(new THREE.SphereGeometry(0.075, 12, 8), kit.copper, reach, y * 0.72, -0.12);
  }

  // Shroud, its armour plates and light strips.
  add(kit.shroud, kit.shroudMat, 0, 0, 0.08);
  const plate = (points: [number, number][], material: THREE.Material, z = 0.44) => add(extrude(outline(points), 0.05, 0.012), material, 0, 0, z);
  for (const side of [-1]) {
    // Brushed wedges between the fans, a red blade inside each. The light bar has the top edge.
    for (const x of [-1.36, 1.36]) {
      plate([[x - 0.34, 1.7 * side], [x + 0.34, 1.7 * side], [x + 0.08, 1.02 * side], [x - 0.08, 1.02 * side]], kit.aluminium);
      plate([[x - 0.12, 1.62 * side], [x + 0.12, 1.62 * side], [x + 0.025, 1.18 * side], [x - 0.025, 1.18 * side]], kit.red, 0.5);
    }
  }
  plate([[-4.28, 1.72], [-3.2, 1.72], [-3.48, 1.46], [-4.1, 1.46]], kit.gunmetal);
  plate([[4.28, -1.72], [3.2, -1.72], [3.48, -1.46], [4.1, -1.46]], kit.gunmetal);
  plate([[3.35, 1.72], [4.28, 1.72], [4.28, 1.2]], kit.red);
  plate([[-3.35, -1.72], [-4.28, -1.72], [-4.28, -1.2]], kit.red);
  for (const x of [-4.13, 4.13]) box(0.05, 1.7, 0.05, glow, x, 0, 0.47);
  for (const x of [-1.36, 1.36]) box(0.05, 0.9, 0.05, glow, x, 0, 0.45);
  const screws: [number, number, number][] = [];
  for (const x of [-4.08, -1.36, 1.36, 4.08]) for (const y of [-1.4, 1.4]) screws.push([x, y, 0.45]);
  instances(kit.screw, kit.aluminium, screws, Math.PI / 2);
  instances(kit.slot, kit.plastic, screws.map(([x, y]) => [x, y, 0.49]));

  // Fans: nine blades tied by an outer ring, in a shallow well.
  const badge = new THREE.MeshStandardMaterial({ map: kit.cap.texture, roughness: 0.3, metalness: 0.6 });
  const fans = FAN_X.map((x) => {
    const fan = new THREE.Group();
    fan.position.set(x, 0, 0.21);
    for (let i = 0; i < 9; i += 1) {
      const blade = new THREE.Mesh(kit.blade, kit.bladeMat);
      blade.rotation.z = (i / 9) * Math.PI * 2;
      fan.add(blade);
    }
    const rim = new THREE.Mesh(new THREE.CylinderGeometry(1.13, 1.13, 0.13, 72, 1, true), kit.bladeMat);
    rim.rotation.x = Math.PI / 2;
    const hub = new THREE.Mesh(new THREE.CylinderGeometry(0.36, 0.4, 0.26, 40), kit.plastic);
    hub.rotation.x = Math.PI / 2;
    hub.position.z = 0.02;
    const face = new THREE.Mesh(new THREE.CircleGeometry(0.33, 40), badge);
    face.position.z = 0.155;
    fan.add(rim, hub, face);
    card.add(fan);
    add(new THREE.TorusGeometry(FAN_R + 0.11, 0.05, 10, 64), kit.gunmetal, x, 0, 0.45);
    add(new THREE.TorusGeometry(FAN_R + 0.035, 0.014, 6, 64), glow, x, 0, 0.4);
    // The struts that hold the motor, behind the blades.
    for (let i = 0; i < 3; i += 1) box(2.36, 0.07, 0.04, kit.plastic, x, 0, 0.02).rotation.z = (i / 3) * Math.PI + 0.4;
    return fan;
  });

  // Back plate.
  add(kit.plate, kit.gunmetal, 0, 0, -0.84);
  box(8.5, 0.05, 0.1, kit.red, 0, 1.6, -0.82);

  // I/O bracket with its ports.
  // Dark steel: bright metal here fills the view with white from the side.
  const io = add(kit.bracket, kit.gunmetal, -4.5, 0, -0.1);
  io.rotation.y = -Math.PI / 2;
  for (const y of [-1.04, -0.34, 0.36, 1.06]) {
    box(0.16, 0.34, 0.4, kit.plastic, -4.4, y, -0.3);
    box(0.02, 0.2, 0.26, kit.gold, -4.47, y, -0.3);
  }
  box(0.62, 0.07, 1.1, kit.gunmetal, -4.3, 2.0, -0.1);

  // Two eight-pin power plugs and their sleeved cables.
  for (const [k, x] of [1.9, 2.95].entries()) {
    box(0.92, 0.3, 0.44, kit.plastic, x, 1.9, -0.36);
    box(0.86, 0.24, 0.4, kit.silicon, x, 2.14, -0.36);
    for (let i = 0; i < 8; i += 1) {
      const px = x - 0.3 + (i % 4) * 0.2;
      const pz = -0.46 + Math.floor(i / 4) * 0.2;
      tube([[px, 2.2, pz], [px + 0.02, 2.55, pz - 0.06], [px + 0.3 + k * 0.12, 2.82, pz - 0.5], [px + 0.55 + k * 0.2, 2.6, pz - 1.25], [px + 0.6 + k * 0.2, 1.9, pz - 1.6]], 0.052, i % 3 === 0 ? kit.sleeveRed : kit.sleeveBlack);
    }
    box(1.0, 0.1, 0.5, kit.plastic, x + 0.14, 2.66, -0.66).rotation.x = -0.7;
  }

  // The print on the back plate.
  const back = painted(1720, 704, () => {});
  const print = add(new THREE.PlaneGeometry(8.4, 3.44), new THREE.MeshStandardMaterial({ map: back.texture, transparent: true, roughness: 0.4, metalness: 0.5 }), 0, 0, -0.862);
  print.rotation.y = Math.PI;

  // Light bar on the front, and the same name along the top edge.
  const front = painted(1024, 96, () => {});
  const barMat = new THREE.MeshBasicMaterial({ map: front.texture, transparent: true });
  box(5.3, 0.36, 0.04, kit.plastic, -1.2, 1.52, 0.47);
  add(new THREE.PlaneGeometry(5.1, 0.34), barMat, -1.2, 1.52, 0.51).renderOrder = 2;
  add(new THREE.PlaneGeometry(4.6, 0.43), barMat, -1.3, 1.86, 0.2).rotation.x = -Math.PI / 2;
  box(5.0, 0.08, 0.56, kit.shroudMat, -1.3, 1.8, 0.2);

  const write = ({ name, price }: GpuCard) => {
    front.redraw((c) => {
      c.fillStyle = '#ffd885';
      c.font = '800 60px Archivo, system-ui, sans-serif';
      c.textAlign = 'center';
      c.textBaseline = 'middle';
      c.fillText(`BELL   GRI-${name}   ${price}`, 512, 50, 990);
    });
    back.redraw((c) => {
      c.textAlign = 'left';
      c.textBaseline = 'alphabetic';
      // The plate is seen mirrored, so the slots sit on the left of this drawing.
      if (kit.logo) c.drawImage(kit.logo, 800, 190, 200, 200);
      c.fillStyle = '#fbf1ee';
      c.font = '900 150px Archivo, system-ui, sans-serif';
      c.fillText('BELL', 1030, 340);
      c.fillStyle = '#ffd885';
      c.font = '800 84px Archivo, system-ui, sans-serif';
      c.fillText(`GRI-${name}`, 800, 480, 600);
      c.fillStyle = 'rgba(251, 241, 238, .85)';
      c.font = '500 38px monospace';
      c.fillText(`${price} USD / GPU HOUR`, 800, 545);
      c.font = '400 26px monospace';
      c.fillText(`BELL PERPS  REV 1.0  ${name}`, 800, 600);
      for (let i = 0; i < 74; i += 1) c.fillRect(1380 + i * 4, 560, i % 3 ? 2 : 3, 56);
      c.fillStyle = '#c0283a';
      c.fillRect(800, 390, 830, 8);
    });
  };

  card.traverse((object) => {
    const mesh = object as THREE.Mesh;
    if (!mesh.isMesh || (mesh.material as THREE.Material).transparent) return;
    // Fins, screws and cables receive shadows but do not cast them: they cost more than they show.
    mesh.castShadow = !(mesh as THREE.InstancedMesh).isInstancedMesh && mesh.geometry.type !== 'TubeGeometry';
    mesh.receiveShadow = true;
  });

  return { card, fans, glow, write, textures: [back.texture, front.texture] };
}

export function GpuScene({ cards, selected, onSelect }: { cards: GpuCard[]; selected: number; onSelect: (i: number) => void }) {
  const host = useRef<HTMLDivElement>(null);
  const live = useRef({ cards, selected, onSelect });
  const controls = useRef<{ view: (name: keyof typeof VIEWS) => void; zoom: (by: number) => void } | null>(null);
  const [failed, setFailed] = useState(false);
  live.current = { cards, selected, onSelect };

  useEffect(() => {
    const element = host.current;
    if (!element) return;
    let renderer: THREE.WebGLRenderer;
    try {
      renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
    } catch {
      setFailed(true);
      return;
    }
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 1.6));
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.05;
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFShadowMap;
    element.appendChild(renderer.domElement);

    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(28, 1, 0.1, 200);
    const pmrem = new THREE.PMREMGenerator(renderer);
    const environment = pmrem.fromScene(new RoomEnvironment(), 0.04);
    scene.environment = environment.texture;
    scene.environmentIntensity = 0.85;
    const key = new THREE.DirectionalLight(0xffffff, 2.6);
    key.position.set(5, 9, 11);
    key.castShadow = true;
    key.shadow.mapSize.set(1024, 1024);
    key.shadow.bias = -0.0005;
    key.shadow.normalBias = 0.03;
    Object.assign(key.shadow.camera, { left: -9, right: 9, top: 9, bottom: -9, near: 1, far: 40 });
    const fill = new THREE.DirectionalLight(0xffc9c0, 1.1);
    fill.position.set(-4, 3, -7);
    const rim = new THREE.PointLight(0xff3b4a, 120, 30);
    rim.position.set(-8, 2, -2);
    const warm = new THREE.PointLight(0xf2c25b, 70, 30);
    warm.position.set(7, -4, 4);
    scene.add(key, fill, rim, warm);

    const stack = new THREE.Group();
    stack.quaternion.setFromEuler(VIEWS.Front);
    stack.position.y = 0.05; // room for the cables above and the buttons below
    scene.add(stack);

    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    let disposed = false;
    let kit: ReturnType<typeof makeKit> | null = null;
    let built: ReturnType<typeof buildCard>[] = [];
    const shown: string[] = [];
    let zoom = 1;
    let target: THREE.Quaternion | null = null;
    const spin = new THREE.Vector2();
    let idle = 0;
    let dragging: { x: number; y: number; travelled: number } | null = null;
    const turn = new THREE.Quaternion();
    const X = new THREE.Vector3(1, 0, 0);
    const Y = new THREE.Vector3(0, 1, 0);
    // Turning about the screen's axes, so every side can be reached from any pose.
    const rotate = (dx: number, dy: number) => {
      stack.quaternion.premultiply(turn.setFromAxisAngle(Y, dx));
      stack.quaternion.premultiply(turn.setFromAxisAngle(X, dy));
    };

    const size = () => {
      const { clientWidth: w, clientHeight: h } = element;
      if (!w || !h) return;
      renderer.setSize(w, h, false);
      camera.aspect = w / h;
      const tan = Math.tan(THREE.MathUtils.degToRad(camera.fov / 2));
      camera.position.set(0, 0, Math.max(5.1 / tan, 6 / tan / camera.aspect) + 3);
      camera.zoom = zoom;
      camera.updateProjectionMatrix();
    };

    const draw = (delta: number) => {
      if (!built.length) return;
      const { cards: data, selected: chosen } = live.current;
      built.forEach((item, i) => {
        const info = data[i];
        const stamp = `${info.name}|${info.price}`;
        if (shown[i] !== stamp) {
          shown[i] = stamp;
          item.write(info);
        }
        for (const fan of item.fans) fan.rotation.z -= delta * info.speed;
        // The chosen card takes the front place; the others queue behind it in market order.
        const goal = SLOTS[2 - ((i - chosen + 3) % 3)];
        const ease = delta ? 1 - Math.exp(-delta * 6) : 1;
        // A card with far to go swings out to the side, so cards do not pass through each other.
        const away = Math.min(Math.abs(goal.y - item.card.position.y), 2);
        item.card.position.x += (goal.x + away * (i === chosen ? 2.6 : -1.2) - item.card.position.x) * ease;
        item.card.position.y += (goal.y - item.card.position.y) * ease;
        item.card.position.z += (goal.z - item.card.position.z) * ease;
        item.glow.emissiveIntensity = i === chosen ? 2.8 : 0.6;
      });

      if (target) {
        stack.quaternion.slerp(target, delta ? 1 - Math.exp(-delta * 6) : 1);
        if (stack.quaternion.angleTo(target) < 0.01) target = null;
      } else if (!dragging) {
        // Keep the momentum of a throw, then drift gently once left alone.
        rotate(spin.x * delta, spin.y * delta);
        spin.multiplyScalar(Math.exp(-delta * 2.5));
        idle += delta;
        if (idle > 3) rotate(delta * 0.16, 0);
      }
      renderer.render(scene, camera);
    };

    controls.current = {
      view: (name) => {
        target = new THREE.Quaternion().setFromEuler(VIEWS[name]);
        spin.set(0, 0);
        // A chosen view holds still for a while before drifting again.
        idle = -6;
        if (reduced) draw(0);
      },
      zoom: (by) => {
        zoom = THREE.MathUtils.clamp(zoom * by, 0.7, 2.2);
        size();
        draw(0);
      },
    };

    const down = (e: PointerEvent) => {
      dragging = { x: e.clientX, y: e.clientY, travelled: 0 };
      target = null;
      spin.set(0, 0);
      // Keeps the drag alive outside the canvas; not every pointer can be captured.
      try { element.setPointerCapture(e.pointerId); } catch { /* ignored */ }
    };
    const move = (e: PointerEvent) => {
      if (!dragging) return;
      const dx = e.clientX - dragging.x;
      const dy = e.clientY - dragging.y;
      rotate(dx * 0.009, dy * 0.009);
      spin.set(dx * 0.35, dy * 0.35);
      dragging = { x: e.clientX, y: e.clientY, travelled: dragging.travelled + Math.abs(dx) + Math.abs(dy) };
      idle = 0;
      if (reduced) draw(0);
    };
    const ray = new THREE.Raycaster();
    const up = (e: PointerEvent) => {
      // A press that did not travel picks the card under it.
      if (dragging && dragging.travelled < 5) {
        const bounds = element.getBoundingClientRect();
        ray.setFromCamera(new THREE.Vector2(((e.clientX - bounds.left) / bounds.width) * 2 - 1, -((e.clientY - bounds.top) / bounds.height) * 2 + 1), camera);
        const hit = ray.intersectObjects(built.map((item) => item.card), true)[0];
        if (hit) {
          const index = built.findIndex((item) => {
            let node: THREE.Object3D | null = hit.object;
            while (node && node !== item.card) node = node.parent;
            return node === item.card;
          });
          if (index >= 0) live.current.onSelect(index);
        }
      }
      dragging = null;
      if (reduced) draw(0);
    };
    element.addEventListener('pointerdown', down);
    element.addEventListener('pointermove', move);
    element.addEventListener('pointerup', up);
    element.addEventListener('pointercancel', up);

    const clock = new THREE.Clock();
    let visible = true;
    const resize = new ResizeObserver(() => { size(); draw(0); });
    resize.observe(element);
    const seen = new IntersectionObserver(([entry]) => { visible = entry.isIntersecting; });
    seen.observe(element);
    size();

    const start = (logo: HTMLImageElement | null) => {
      if (disposed || kit) return;
      kit = makeKit(logo);
      built = live.current.cards.map((_, i) => {
        const item = buildCard(kit!);
        item.card.position.copy(SLOTS[2 - ((i - live.current.selected + 3) % 3)]);
        stack.add(item.card);
        return item;
      });
      draw(0);
    };
    const logo = new Image();
    logo.onload = () => start(logo);
    logo.onerror = () => start(null);
    logo.src = '/assets/bell-logo-transparent.png';
    renderer.setAnimationLoop(() => {
      const delta = Math.min(clock.getDelta(), 0.05);
      // With reduced motion nothing moves by itself; turning and picking still redraw.
      if (visible && !reduced) draw(delta);
    });
    // With reduced motion, redraw now and then so a changed price or market shows.
    const still = reduced ? window.setInterval(() => draw(0), 500) : 0;

    return () => {
      disposed = true;
      window.clearInterval(still);
      controls.current = null;
      renderer.setAnimationLoop(null);
      resize.disconnect();
      seen.disconnect();
      element.removeEventListener('pointerdown', down);
      element.removeEventListener('pointermove', move);
      element.removeEventListener('pointerup', up);
      element.removeEventListener('pointercancel', up);
      scene.traverse((object) => {
        const mesh = object as THREE.Mesh;
        mesh.geometry?.dispose();
        const material = mesh.material as THREE.Material | THREE.Material[] | undefined;
        if (Array.isArray(material)) material.forEach((item) => item.dispose());
        else material?.dispose();
      });
      built.forEach((item) => item.textures.forEach((texture) => texture.dispose()));
      kit?.cap.texture.dispose();
      kit?.grain.dispose();
      kit?.boardMap.dispose();
      environment.dispose();
      pmrem.dispose();
      renderer.dispose();
      renderer.domElement.remove();
    };
  }, []);

  return (
    <div className="gx-view">
      <div ref={host} className="gx-gpu" role="img" aria-label={`Three stacked graphics cards, one per market, with ${cards[selected].name} in front. Drag to turn them.`}>
        {failed && <p>3D view needs WebGL.</p>}
      </div>
      <div className="gx-views" role="group" aria-label="Camera">
        {(Object.keys(VIEWS) as (keyof typeof VIEWS)[]).map((name) => (
          <button key={name} type="button" onClick={() => controls.current?.view(name)}>{name}</button>
        ))}
        <button type="button" aria-label="Zoom out" onClick={() => controls.current?.zoom(1 / 1.2)}><Minus size={14} aria-hidden="true" /></button>
        <button type="button" aria-label="Zoom in" onClick={() => controls.current?.zoom(1.2)}><Plus size={14} aria-hidden="true" /></button>
        <button type="button" aria-label="Reset view" onClick={() => controls.current?.view('Front')}><RotateCcw size={14} aria-hidden="true" /></button>
      </div>
    </div>
  );
}
