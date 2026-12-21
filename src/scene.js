/**
 * scene.js — 3D sahne: iç mekân, tezgâh, semaver, kedi, dış mekân, yağmur, buhar, ışık, kamera.
 *
 * Dışarıya tek bir fonksiyon açar: createStage(canvas).
 * Sonraki fazlar sahneye dönen nesne üzerinden erişir:
 *   stage.objects       → cups, taps, jars, cat, semaver, neonSign, cupSteam, doorLeaf
 *   stage.interactables → userData.interactable = true olan kök nesneler
 *   stage.hitboxes      → parmakla kolay tutturulan, görünmez ve geniş dokunma kutuları (raycast listesi)
 *   stage.anchors       → hazırlama alanı, dolum ağzı, sunum noktası, kapı, müşteri durma noktası
 */
import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';

/* ------------------------------------------------------------------ */
/* Sabitler                                                            */
/* ------------------------------------------------------------------ */

export const PALETTE = Object.freeze({
  amber: '#FF9E44',
  copper: '#B87333',
  walnut: '#3E2723',
  cyan: '#00F0FF',
  magenta: '#FF007F',
  night: '#0A0E1A',
  brass: '#C9A24B',
  syrup: '#A33CFF',
});

/** Sahne ölçüleri (1 birim ≈ 1 metre). */
export const LAYOUT = Object.freeze({
  counterY: 1.0,
  windowZ: -2.4,
  window: { left: -1.65, right: 2.4, bottom: 0.8, top: 2.52 },
  room: { left: -3.2, right: 3.2, top: 2.95 },
});

/** İnce belli bardağın 12 noktalı profili (yarıçap, yükseklik), 1 birim yüksekliğe göre. */
export const CUP_PROFILE = Object.freeze([
  [0.0, 0.0],
  [0.2, 0.0],
  [0.242, 0.025],
  [0.268, 0.085],
  [0.278, 0.17],
  [0.268, 0.27],
  [0.238, 0.38],
  [0.207, 0.5],
  [0.2, 0.61],
  [0.216, 0.74],
  [0.25, 0.88],
  [0.288, 1.0],
]);
export const CUP_HEIGHT = 0.17;

// Profilin ilk iki noktası düz taban, kalanı yumuşatılmış ince bel kıvrımıdır.
const CUP_WALL = new THREE.SplineCurve(CUP_PROFILE.slice(1).map(([r, y]) => new THREE.Vector2(r, y)))
  .getPoints(56)
  .map((p) => p.multiplyScalar(CUP_HEIGHT));

/** Bardağın y yüksekliğindeki dış yarıçapı (metre). Sıvı bu kıvrımı izleyerek yükselir. */
export function cupRadiusAt(y) {
  for (let i = 1; i < CUP_WALL.length; i++) {
    const a = CUP_WALL[i - 1];
    const b = CUP_WALL[i];
    if (y <= b.y) return THREE.MathUtils.lerp(a.x, b.x, THREE.MathUtils.clamp((y - a.y) / (b.y - a.y || 1), 0, 1));
  }
  return CUP_WALL.at(-1).x;
}

const MIN_FOV = 46;
const MAX_FOV = 84;

/** Her ekran oranında kadrajda kalması gereken uç noktalar: kedinin kuyruğu ve semaverin sağ kulbu. */
const FRAME_POINTS = Object.freeze([
  { x: -1.09, z: 0.3 },
  { x: 1.17, z: 0.06 },
]);
const FONT = '"Segoe UI", "Helvetica Neue", Arial, sans-serif';

/* ------------------------------------------------------------------ */
/* Yardımcılar                                                         */
/* ------------------------------------------------------------------ */

/** Tohumlu rastgele sayı üreteci: sahne her açılışta aynı kompozisyonla kurulur. */
function createRandom(seed) {
  let a = seed >>> 0;
  const next = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return {
    next,
    range: (min, max) => min + (max - min) * next(),
    pick: (list) => list[Math.floor(next() * list.length)],
  };
}

function canvasTexture(width, height, draw, { repeat = false, color = true } = {}) {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  draw(canvas.getContext('2d'), width, height);
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = color ? THREE.SRGBColorSpace : THREE.NoColorSpace;
  texture.anisotropy = 8;
  if (repeat) texture.wrapS = texture.wrapT = THREE.RepeatWrapping;
  return texture;
}

/** Bloom eşiğini aşan, sisten isteğe bağlı etkilenen neon malzemesi. */
export function neonMaterial(color, intensity = 2.4, fog = false) {
  return new THREE.MeshBasicMaterial({
    color: new THREE.Color(color).multiplyScalar(intensity),
    fog,
  });
}

export function mesh(geometry, material, { position, rotation, scale, cast = true, receive = true } = {}) {
  const m = new THREE.Mesh(geometry, material);
  if (position) m.position.set(...position);
  if (rotation) m.rotation.set(...rotation);
  if (scale) m.scale.set(...scale);
  m.castShadow = cast;
  m.receiveShadow = receive;
  return m;
}

/** Profil noktaları alttan üste sıralanmalı; aksi hâlde yüzeyler içe döner. */
const lathe = (points, segments = 48) =>
  new THREE.LatheGeometry(points.map(([r, y]) => new THREE.Vector2(r, y)), segments);

function tube(points, radius, { segments = 24, radial = 10, closed = false } = {}) {
  const curve = new THREE.CatmullRomCurve3(points.map((p) => new THREE.Vector3(...p)), closed);
  return new THREE.TubeGeometry(curve, segments, radius, radial, closed);
}

function markInteractable(object, data) {
  Object.assign(object.userData, { interactable: true, ...data });
  return object;
}

/**
 * Hareket etmeyen parçaları malzemeye göre tek geometride birleştirir: çizim çağrısı azalır, görüntü değişmez.
 * Etkileşimli veya hareketli (userData.animated) alt nesneler, instancing kullananlar ve çok malzemeliler olduğu gibi kalır.
 */
export function mergeStatic(root) {
  root.updateMatrixWorld(true);
  const toRoot = root.matrixWorld.clone().invert();
  const batches = new Map();
  const collect = (object) => {
    if (object !== root && (object.userData.interactable || object.userData.animated)) return;
    if (object.isMesh && !object.isInstancedMesh && !Array.isArray(object.material)) {
      const key = [object.material.uuid, object.castShadow, object.receiveShadow, object.renderOrder].join('|');
      if (!batches.has(key)) batches.set(key, []);
      batches.get(key).push(object);
    }
    object.children.forEach(collect);
  };
  collect(root);
  for (const list of batches.values()) {
    if (list.length < 2) continue;
    const geometries = list.map((object) => {
      const source = object.geometry;
      const geometry = source.index ? source.toNonIndexed() : source.clone();
      for (const name of Object.keys(geometry.attributes)) {
        const needed = ['position', 'normal', 'uv'].includes(name) || (name === 'color' && object.material.vertexColors);
        if (!needed) geometry.deleteAttribute(name);
      }
      return geometry.applyMatrix4(toRoot.clone().multiply(object.matrixWorld));
    });
    const [first] = list;
    const merged = mesh(mergeGeometries(geometries), first.material, { cast: first.castShadow, receive: first.receiveShadow });
    merged.renderOrder = first.renderOrder;
    geometries.forEach((geometry) => geometry.dispose());
    list.forEach((object) => object.removeFromParent());
    root.add(merged);
  }
  return root;
}

const HITBOX_MATERIAL = new THREE.MeshBasicMaterial();

/** Görselden geniş, çizilmeyen dokunma kutusu. visible = false çizimi kapatır, raycast'i kapatmaz. */
export function addHitbox(root, size, position) {
  const box = new THREE.Mesh(new THREE.BoxGeometry(...size), HITBOX_MATERIAL);
  box.position.set(...position);
  box.visible = false;
  box.userData = { isHitbox: true, target: root };
  root.add(box);
  root.userData.hitbox = box;
  return box;
}

/* ------------------------------------------------------------------ */
/* Prosedürel dokular ve ortam                                         */
/* ------------------------------------------------------------------ */

function createWoodTextures(rng) {
  const lines = Array.from({ length: 260 }, () => ({
    y: rng.next(),
    amp: rng.range(1, 7),
    freq: rng.range(0.002, 0.007),
    phase: rng.range(0, 6.28),
    width: rng.range(0.5, 2.4),
    alpha: rng.range(0.08, 0.4),
    dark: rng.next() > 0.32,
  }));
  const paint = (background, dark, light) => (ctx, w, h) => {
    ctx.fillStyle = background;
    ctx.fillRect(0, 0, w, h);
    for (const l of lines) {
      ctx.globalAlpha = l.alpha;
      ctx.strokeStyle = l.dark ? dark : light;
      ctx.lineWidth = l.width;
      ctx.beginPath();
      for (let x = 0; x <= w; x += 16) {
        const y = l.y * h + Math.sin(x * l.freq + l.phase) * l.amp + Math.sin(x * l.freq * 2.7) * l.amp * 0.4;
        if (x === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.stroke();
    }
    ctx.globalAlpha = 0.85;
    ctx.fillStyle = dark;
    for (const seam of [0.25, 0.5, 0.75]) ctx.fillRect(0, seam * h - 1.5, w, 3);
    ctx.globalAlpha = 1;
  };
  return {
    map: canvasTexture(2048, 512, paint(PALETTE.walnut, '#1d100d', '#6e4636'), { repeat: true }),
    bump: canvasTexture(2048, 512, paint('#909090', '#303030', '#c8c8c8'), { repeat: true, color: false }),
  };
}

/** Dövme bakır yüzeyi için çekiç izleri. */
function createHammeredTexture(rng) {
  return canvasTexture(512, 512, (ctx, w, h) => {
    ctx.fillStyle = '#808080';
    ctx.fillRect(0, 0, w, h);
    for (let i = 0; i < 520; i++) {
      const x = rng.range(0, w);
      const y = rng.range(0, h);
      const r = rng.range(12, 26);
      for (const ox of [-w, 0, w]) {
        const g = ctx.createRadialGradient(x + ox, y, 0, x + ox, y, r);
        g.addColorStop(0, 'rgba(40,40,40,0.35)');
        g.addColorStop(0.75, 'rgba(150,150,150,0.16)');
        g.addColorStop(1, 'rgba(128,128,128,0)');
        ctx.fillStyle = g;
        ctx.fillRect(x + ox - r, y - r, r * 2, r * 2);
      }
    }
  }, { repeat: true, color: false });
}

/** Bakır ve camın yansıtacağı ortam: üstte kehribar lambalar, karşıda neon vitrin. */
function createEnvironment(renderer) {
  const env = new THREE.Scene();
  env.background = new THREE.Color('#0d0a0c');
  const panel = (color, intensity, size, position) => {
    const p = new THREE.Mesh(
      new THREE.PlaneGeometry(...size),
      new THREE.MeshBasicMaterial({ color: new THREE.Color(color).multiplyScalar(intensity), side: THREE.DoubleSide }),
    );
    p.position.set(...position);
    p.lookAt(0, 0, 0);
    env.add(p);
  };
  panel(PALETTE.amber, 9, [2.2, 1.2], [-2, 4, 1]);
  panel(PALETTE.amber, 9, [2.2, 1.2], [2.5, 4, 0]);
  panel('#ffd2a0', 2.2, [5, 1.6], [0, 2.2, 5]);
  panel(PALETTE.cyan, 3, [1.6, 3], [-3.4, 0.8, -4]);
  panel(PALETTE.magenta, 2.6, [1.2, 3], [3.2, 0.8, -4]);
  panel(PALETTE.walnut, 1.2, [12, 12], [0, -3, 0.01]);
  const pmrem = new THREE.PMREMGenerator(renderer);
  const texture = pmrem.fromScene(env, 0.03).texture;
  pmrem.dispose();
  env.traverse((o) => {
    if (o.isMesh) {
      o.geometry.dispose();
      o.material.dispose();
    }
  });
  return texture;
}

/* ------------------------------------------------------------------ */
/* İç mekân                                                            */
/* ------------------------------------------------------------------ */

function createRoom(wood) {
  const room = new THREE.Group();
  const { windowZ: z, window: win, room: r } = LAYOUT;

  const plaster = new THREE.MeshStandardMaterial({ color: '#4a3a36', roughness: 0.95 });
  const frameWood = new THREE.MeshStandardMaterial({ color: '#4b2f28', map: wood.map, roughness: 0.6 });
  const tiles = new THREE.MeshStandardMaterial({
    roughness: 0.3,
    map: canvasTexture(256, 256, (ctx, w) => {
      ctx.fillStyle = '#0e3a42';
      ctx.fillRect(0, 0, w, w);
      ctx.strokeStyle = '#06181c';
      ctx.lineWidth = 6;
      ctx.strokeRect(0, 0, w, w);
      ctx.translate(w / 2, w / 2);
      for (let i = 0; i < 8; i++) {
        ctx.rotate(Math.PI / 4);
        ctx.fillStyle = i % 2 ? '#2f8f95' : '#a8482f';
        ctx.beginPath();
        ctx.ellipse(0, -58, 15, 40, 0, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.fillStyle = '#d6b15a';
      ctx.beginPath();
      ctx.arc(0, 0, 16, 0, Math.PI * 2);
      ctx.fill();
    }, { repeat: true }),
  });
  tiles.map.repeat.set(22, 3);

  const wallPiece = (x0, x1, y0, y1, material = plaster) =>
    room.add(mesh(new THREE.BoxGeometry(x1 - x0, y1 - y0, 0.14), material, {
      position: [(x0 + x1) / 2, (y0 + y1) / 2, z],
      cast: false,
    }));
  wallPiece(win.left, win.right, 0, win.bottom, tiles);
  wallPiece(win.left, win.right, win.top, r.top);
  wallPiece(r.left, win.left, 0, r.top);
  wallPiece(win.right, r.right, 0, r.top);

  const depth = 5.4;
  const plane = (w, h, material, position, rotation) =>
    room.add(mesh(new THREE.PlaneGeometry(w, h), material, { position, rotation, cast: false }));
  plane(depth, r.top, plaster, [r.left, r.top / 2, z + depth / 2], [0, Math.PI / 2, 0]);
  plane(depth, r.top, plaster, [r.right, r.top / 2, z + depth / 2], [0, -Math.PI / 2, 0]);
  plane(r.right - r.left, depth, new THREE.MeshStandardMaterial({ color: '#1b1412', roughness: 0.9 }),
    [0, r.top, z + depth / 2], [Math.PI / 2, 0, 0]);
  plane(r.right - r.left, depth, new THREE.MeshStandardMaterial({ color: '#231a18', roughness: 0.55 }),
    [0, 0, z + depth / 2], [-Math.PI / 2, 0, 0]);

  // Vitrin doğraması ve denizlik
  const bar = (w, h, d, x, y) =>
    room.add(mesh(new RoundedBoxGeometry(w, h, d, 2, 0.012), frameWood, { position: [x, y, z + 0.03] }));
  const width = win.right - win.left;
  const midX = (win.left + win.right) / 2;
  const midY = (win.bottom + win.top) / 2;
  bar(width + 0.16, 0.09, 0.3, midX, win.bottom);
  bar(width + 0.16, 0.08, 0.22, midX, win.top);
  bar(0.08, win.top - win.bottom, 0.22, win.left, midY);
  bar(0.08, win.top - win.bottom, 0.22, win.right, midY);
  bar(0.045, win.top - win.bottom, 0.12, win.left + width / 3, midY);
  bar(0.045, win.top - win.bottom, 0.12, win.left + (width * 2) / 3, midY);

  // Kapı: müşteriler buradan girer. Kanat menteşesinden içeri açılır, arkasında geceye bakan boşluk görünür
  const door = new THREE.Group();
  door.position.set(-2.52, 0, z + 0.09);
  door.add(mesh(new RoundedBoxGeometry(0.98, 2.28, 0.05, 2, 0.015), frameWood, { position: [0, 1.14, 0] }));
  door.add(mesh(new THREE.PlaneGeometry(0.84, 2.14), new THREE.MeshBasicMaterial({
    map: canvasTexture(64, 160, (ctx, w, h) => {
      const g = ctx.createLinearGradient(0, 0, w * 0.6, h);
      g.addColorStop(0, '#0d2233');
      g.addColorStop(0.5, '#1a1230');
      g.addColorStop(1, '#070a14');
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, w, h);
    }),
  }), { position: [0, 1.09, 0.027], cast: false, receive: false }));
  const leaf = new THREE.Group();
  leaf.position.set(-0.42, 0, 0);
  leaf.userData.animated = true;
  leaf.add(mesh(new RoundedBoxGeometry(0.84, 2.14, 0.06, 2, 0.015),
    new THREE.MeshStandardMaterial({ color: '#1f4a4c', roughness: 0.5, metalness: 0.2 }), { position: [0.42, 1.09, 0.02] }));
  leaf.add(mesh(new THREE.PlaneGeometry(0.56, 0.86),
    new THREE.MeshBasicMaterial({
      map: canvasTexture(128, 196, (ctx, w, h) => {
        const g = ctx.createLinearGradient(0, 0, w, h);
        g.addColorStop(0, '#123f55');
        g.addColorStop(0.55, '#2a1740');
        g.addColorStop(1, '#5a1140');
        ctx.fillStyle = g;
        ctx.fillRect(0, 0, w, h);
      }),
    }), { position: [0.42, 1.58, 0.056], cast: false, receive: false }));
  for (const x of [-0.29, 0, 0.29]) {
    leaf.add(mesh(new THREE.BoxGeometry(0.03, 0.9, 0.03), frameWood, { position: [0.42 + x, 1.58, 0.06] }));
  }
  leaf.add(mesh(new THREE.SphereGeometry(0.035, 16, 12),
    new THREE.MeshStandardMaterial({ color: PALETTE.brass, metalness: 0.9, roughness: 0.3 }), { position: [0.75, 1.02, 0.08] }));
  door.add(mergeStatic(leaf));
  door.add(mesh(new THREE.BoxGeometry(0.98, 0.018, 0.02), neonMaterial(PALETTE.cyan, 1.15), { position: [0, 2.32, 0.03], cast: false }));
  room.add(door);

  // Dededen kalma çerçeve: Rize çay tepeleri
  const picture = new THREE.Group();
  picture.position.set(-1.86, 1.72, z + 0.1);
  picture.add(mesh(new RoundedBoxGeometry(0.27, 0.34, 0.025, 2, 0.008),
    new THREE.MeshStandardMaterial({ color: PALETTE.brass, metalness: 0.7, roughness: 0.45 })));
  picture.add(mesh(new THREE.PlaneGeometry(0.22, 0.29), new THREE.MeshStandardMaterial({
    roughness: 0.8,
    map: canvasTexture(176, 232, (ctx, w, h) => {
      const sky = ctx.createLinearGradient(0, 0, 0, h);
      sky.addColorStop(0, '#d9c79a');
      sky.addColorStop(1, '#b9b08a');
      ctx.fillStyle = sky;
      ctx.fillRect(0, 0, w, h);
      ['#7d8a63', '#5b7347', '#3d5a33'].forEach((c, i) => {
        ctx.fillStyle = c;
        ctx.beginPath();
        ctx.moveTo(0, h);
        for (let x = 0; x <= w; x += 4) ctx.lineTo(x, 95 + i * 38 + Math.sin(x * 0.03 + i * 2.1) * (20 - i * 3));
        ctx.lineTo(w, h);
        ctx.fill();
      });
      ctx.strokeStyle = 'rgba(25,45,22,0.55)';
      ctx.lineWidth = 2;
      for (let y = 178; y < h; y += 9) {
        ctx.beginPath();
        for (let x = 0; x <= w; x += 6) ctx.lineTo(x, y + Math.sin(x * 0.03 + 4.2) * 14);
        ctx.stroke();
      }
    }),
  }), { position: [0, 0, 0.014], cast: false }));
  room.add(picture);

  return { group: mergeStatic(room), doorLeaf: leaf };
}

function createCounter(wood) {
  const counter = new THREE.Group();
  const y = LAYOUT.counterY;
  const top = new THREE.MeshStandardMaterial({
    map: wood.map,
    bumpMap: wood.bump,
    bumpScale: 0.6,
    roughness: 0.52,
    envMapIntensity: 0.6,
  });
  counter.add(mesh(new RoundedBoxGeometry(4.4, 0.08, 1.5, 4, 0.02), top, { position: [0, y - 0.04, 0.4] }));
  counter.add(mesh(new THREE.BoxGeometry(4.2, 0.92, 1.3), top, { position: [0, 0.46, 0.4], cast: false }));
  counter.add(mesh(new THREE.BoxGeometry(4.4, 0.012, 0.012),
    new THREE.MeshStandardMaterial({ color: PALETTE.brass, metalness: 0.9, roughness: 0.3 }), { position: [0, y - 0.004, -0.35] }));
  return counter;
}

/** Hazırlama alanını gösteren bakır tepsi. */
function createTray(copper) {
  const tray = mesh(lathe([
    [0, 0], [0.152, 0], [0.166, 0.012], [0.17, 0.02], [0.163, 0.018], [0.15, 0.007], [0.13, 0.004], [0, 0.004],
  ], 64), copper);
  return tray;
}

/** Semaveri tepsiye bağlayan pirinç boru: musluk açılınca çay bardağın tam üstünden akar. */
function createPourPipe(brass) {
  const pipe = new THREE.Group();
  const y = LAYOUT.counterY;
  pipe.add(mesh(tube([
    [0.72, y + 0.05, 0.03], [0.62, y + 0.016, 0.04], [0.45, y + 0.012, 0.045], [0.28, y + 0.012, 0.05],
    [0.212, y + 0.03, 0.06], [0.2, y + 0.11, 0.07], [0.198, y + 0.21, 0.085], [0.172, y + 0.285, 0.15],
    [0.1, y + 0.31, 0.25], [0.04, y + 0.298, 0.345], [0.02, y + 0.262, 0.385],
  ], 0.0075, { segments: 96, radial: 12 }), brass));
  pipe.add(mesh(new THREE.CylinderGeometry(0.0105, 0.0125, 0.026, 20), brass, { position: [0.02, y + 0.256, 0.385] }));
  pipe.add(mesh(new THREE.CylinderGeometry(0.014, 0.014, 0.012, 20), brass, { position: [0.2, y + 0.115, 0.071] }));
  pipe.add(mesh(lathe([[0, 0], [0.028, 0], [0.028, 0.006], [0.014, 0.012], [0, 0.012]], 28), brass, { position: [0.206, y, 0.064] }));
  return mergeStatic(pipe);
}

/** Arka sıradaki kavanozları yükselten ceviz basamak: iki sıra da birbirini kapatmadan görünür. */
const RACK = { x: -0.415, z: -0.05, width: 0.52, height: 0.115, depth: 0.16 };

function createJarRack(wood) {
  const rack = new THREE.Group();
  const walnut = new THREE.MeshStandardMaterial({ map: wood.map, color: '#d9b8a6', roughness: 0.55, envMapIntensity: 0.6 });
  const { x, z, width, height, depth } = RACK;
  const y = LAYOUT.counterY;
  rack.add(mesh(new RoundedBoxGeometry(width, 0.018, depth, 3, 0.006), walnut, { position: [x, y + height - 0.009, z] }));
  for (const side of [-1, 1]) {
    rack.add(mesh(new RoundedBoxGeometry(0.018, height - 0.018, depth - 0.02, 2, 0.004), walnut, {
      position: [x + side * (width / 2 - 0.02), y + (height - 0.018) / 2, z],
    }));
  }
  rack.add(mesh(new THREE.BoxGeometry(width - 0.05, height - 0.03, 0.01), walnut, { position: [x, y + (height - 0.018) / 2, z + 0.03] }));
  return mergeStatic(rack);
}

/* ------------------------------------------------------------------ */
/* Bakır semaver                                                       */
/* ------------------------------------------------------------------ */

function enamelTag(text, background, foreground) {
  const material = new THREE.MeshStandardMaterial({
    roughness: 0.35,
    emissive: '#ffffff',
    emissiveIntensity: 0.12,
    map: canvasTexture(256, 128, (ctx, w, h) => {
      ctx.fillStyle = background;
      ctx.fillRect(0, 0, w, h);
      ctx.strokeStyle = foreground;
      ctx.lineWidth = 7;
      ctx.strokeRect(11, 11, w - 22, h - 22);
      ctx.fillStyle = foreground;
      ctx.font = `800 74px ${FONT}`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(text, w / 2, h / 2 + 4);
    }),
  });
  material.emissiveMap = material.map;
  return mesh(new THREE.PlaneGeometry(0.082, 0.041), material, { cast: false });
}

function createTap(brass, knobColor, tagTexts, data) {
  const tap = new THREE.Group();
  const knob = new THREE.MeshStandardMaterial({ color: knobColor, roughness: 0.35 });
  tap.add(mesh(new THREE.CylinderGeometry(0.021, 0.024, 0.014, 20), brass, { position: [0, 0, 0.005], rotation: [Math.PI / 2, 0, 0] }));
  tap.add(mesh(new THREE.CylinderGeometry(0.0095, 0.012, 0.08, 16), brass, { position: [0, 0, 0.044], rotation: [Math.PI / 2, 0, 0] }));
  tap.add(mesh(new THREE.SphereGeometry(0.0165, 18, 14), brass, { position: [0, 0, 0.078] }));
  tap.add(mesh(new THREE.CylinderGeometry(0.0085, 0.0105, 0.042, 16), brass, { position: [0, -0.026, 0.078] }));
  const valve = new THREE.Group();
  valve.position.set(0, 0.014, 0.078);
  valve.add(mesh(new THREE.CylinderGeometry(0.005, 0.006, 0.026, 12), brass, { position: [0, 0.01, 0] }));
  valve.add(mesh(new THREE.CapsuleGeometry(0.0085, 0.042, 6, 12), knob, { position: [0, 0.026, 0], rotation: [0, 0, Math.PI / 2] }));
  tap.add(valve);
  const tag = enamelTag(...tagTexts);
  tag.position.set(0, 0.078, 0.012);
  tap.add(tag);
  addHitbox(tap, [0.165, 0.215, 0.15], [0, 0.018, 0.055]);
  return markInteractable(tap, { ...data, valve });
}

function createSemaver(copper, brass) {
  const semaver = new THREE.Group();
  const darkWood = new THREE.MeshStandardMaterial({ color: '#2a1712', roughness: 0.5 });

  // Ayaklar, kaide ve silindirik ana gövde
  for (let i = 0; i < 4; i++) {
    const a = Math.PI / 4 + (i * Math.PI) / 2;
    semaver.add(mesh(new THREE.SphereGeometry(0.022, 16, 12), brass, { position: [Math.cos(a) * 0.115, 0.016, Math.sin(a) * 0.115] }));
  }
  semaver.add(mesh(lathe([
    [0, 0.03], [0.15, 0.03], [0.155, 0.042], [0.145, 0.055], [0.105, 0.066], [0.088, 0.085], [0.092, 0.105],
    [0.13, 0.125], [0.158, 0.145], [0.17, 0.172], [0.172, 0.25], [0.172, 0.34], [0.17, 0.418],
    [0.16, 0.442], [0.135, 0.458], [0.118, 0.466], [0.112, 0.486], [0.118, 0.492], [0.118, 0.5], [0, 0.5],
  ], 72), copper));
  for (const [r, y, t] of [[0.1725, 0.178, 0.0055], [0.1725, 0.41, 0.0055], [0.118, 0.496, 0.005], [0.15, 0.043, 0.005]]) {
    semaver.add(mesh(new THREE.TorusGeometry(r, t, 10, 72), brass, { position: [0, y, 0], rotation: [Math.PI / 2, 0, 0] }));
  }
  // Kaidedeki köz ışığı
  semaver.add(mesh(new THREE.TorusGeometry(0.0895, 0.004, 8, 48), neonMaterial('#ff5a1a', 1.8), {
    position: [0, 0.088, 0], rotation: [Math.PI / 2, 0, 0], cast: false, receive: false,
  }));

  // Yan kulplar
  for (const side of [-1, 1]) {
    semaver.add(mesh(tube([
      [0.165 * side, 0.37, 0], [0.215 * side, 0.385, 0], [0.235 * side, 0.345, 0], [0.215 * side, 0.3, 0], [0.165 * side, 0.305, 0],
    ], 0.0075), brass));
    semaver.add(mesh(new THREE.CapsuleGeometry(0.013, 0.036, 6, 14), darkWood, { position: [0.234 * side, 0.344, 0] }));
  }

  // Demlik
  const teapot = new THREE.Group();
  teapot.position.y = 0.5;
  teapot.add(mesh(lathe([
    [0, 0.002], [0.066, 0.002], [0.074, 0.01], [0.098, 0.036], [0.108, 0.068], [0.1, 0.102], [0.078, 0.128], [0.066, 0.136], [0.066, 0.142],
  ], 56), copper));
  teapot.add(mesh(lathe([[0.071, 0.141], [0.07, 0.148], [0.052, 0.163], [0.024, 0.172], [0, 0.174]], 48), copper));
  teapot.add(mesh(new THREE.TorusGeometry(0.069, 0.004, 8, 48), brass, { position: [0, 0.142, 0], rotation: [Math.PI / 2, 0, 0] }));
  teapot.add(mesh(new THREE.SphereGeometry(0.0145, 18, 14), darkWood, { position: [0, 0.187, 0] }));
  teapot.add(mesh(tube([[-0.092, 0.05, 0], [-0.128, 0.064, 0], [-0.146, 0.098, 0], [-0.168, 0.13, 0]], 0.0125), copper));
  teapot.add(mesh(tube([[0.092, 0.108, 0], [0.142, 0.122, 0], [0.162, 0.082, 0], [0.14, 0.04, 0], [0.098, 0.04, 0]], 0.0085), darkWood));
  semaver.add(teapot);

  // Musluklar gövdenin oyuncuya bakan yüzünde
  const makeTap = (side, ...args) => {
    const tap = createTap(brass, ...args);
    const angle = side * 0.44;
    tap.position.set(Math.sin(angle) * 0.17, 0.262, Math.cos(angle) * 0.17);
    tap.rotation.y = angle * 0.8;
    semaver.add(tap);
    return tap;
  };
  const demTap = makeTap(-1, '#8B1E0B', ['DEM', '#6d160a', '#ffe3bd'], {
    kind: 'tap', id: 'dem', label: 'Bakır Semaver - Dem Musluğu',
  });
  const waterTap = makeTap(1, '#d7ecf2', ['SU', '#e6f3f6', '#0b4a5c'], {
    kind: 'tap', id: 'su', label: 'Bakır Semaver - Su Musluğu',
  });

  // Basınç göstergesi: eski bakırın üstüne 2089 eklentisi
  const gauge = new THREE.Group();
  gauge.position.set(0, 0.372, 0.17);
  gauge.add(mesh(new THREE.CylinderGeometry(0.028, 0.03, 0.014, 32), brass, { rotation: [Math.PI / 2, 0, 0] }));
  gauge.add(mesh(new THREE.CircleGeometry(0.0235, 32), new THREE.MeshBasicMaterial({
    map: canvasTexture(128, 128, (ctx, w) => {
      ctx.fillStyle = '#041318';
      ctx.fillRect(0, 0, w, w);
      ctx.strokeStyle = PALETTE.cyan;
      ctx.lineWidth = 7;
      ctx.beginPath();
      ctx.arc(w / 2, w / 2, 44, Math.PI * 0.75, Math.PI * 1.9);
      ctx.stroke();
      ctx.strokeStyle = PALETTE.magenta;
      ctx.beginPath();
      ctx.arc(w / 2, w / 2, 44, Math.PI * 1.95, Math.PI * 2.25);
      ctx.stroke();
      ctx.fillStyle = '#c9fbff';
      ctx.font = `700 40px ${FONT}`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText('96°', w / 2 + 5, w / 2 + 3);
    }),
  }), { position: [0, 0, 0.0076], cast: false, receive: false }));
  semaver.add(gauge);

  semaver.userData = { demTap, waterTap };
  return mergeStatic(semaver);
}

/* ------------------------------------------------------------------ */
/* Bardaklar ve kavanozlar                                             */
/* ------------------------------------------------------------------ */

function createCupFactory() {
  const bodyGeometry = new THREE.LatheGeometry([new THREE.Vector2(0, 0), ...CUP_WALL], 64);
  const rimRadius = CUP_PROFILE.at(-1)[0] * CUP_HEIGHT;
  const rimGeometry = new THREE.TorusGeometry(rimRadius, 0.0011, 8, 64);
  const baseGeometry = new THREE.CylinderGeometry(0.041, 0.036, 0.009, 48);

  // depthWrite kapalı: bardağın içindeki yarı saydam sıvı camın arkasında kaybolmaz.
  const glass = new THREE.MeshPhysicalMaterial({
    color: '#ffffff',
    transmission: 0.9,
    roughness: 0.05,
    ior: 1.5,
    thickness: 0.006,
    metalness: 0,
    envMapIntensity: 0.7,
    side: THREE.DoubleSide,
    depthWrite: false,
  });
  // Gerçek cam ışığı dağıtmaz: dağınık yansımayı kıs, bardak buzlu değil berrak görünsün
  glass.onBeforeCompile = (shader) => {
    shader.fragmentShader = shader.fragmentShader.replace('#include <lights_fragment_end>', `#include <lights_fragment_end>
      reflectedLight.directDiffuse *= 0.12;
      reflectedLight.indirectDiffuse *= 0.12;`);
  };
  const gilt = new THREE.MeshStandardMaterial({ color: '#e8c26a', metalness: 0.9, roughness: 0.25 });
  const porcelain = new THREE.MeshStandardMaterial({ color: '#cbc3b6', roughness: 0.5 });
  const red = new THREE.MeshStandardMaterial({ color: '#a51c1c', roughness: 0.35 });
  const saucerGeometry = lathe([
    [0, 0], [0.045, 0], [0.07, 0.007], [0.084, 0.0185], [0.082, 0.019], [0.066, 0.011], [0.043, 0.0075], [0.038, 0.004], [0, 0.004],
  ], 64);
  const dotGeometry = new THREE.SphereGeometry(0.0048, 10, 8).scale(1, 0.25, 1);

  return (id) => {
    const cup = new THREE.Group();
    const saucer = new THREE.Group();
    saucer.add(mesh(saucerGeometry, porcelain));
    saucer.add(mesh(new THREE.TorusGeometry(0.083, 0.0013, 8, 64), gilt, { position: [0, 0.019, 0], rotation: [Math.PI / 2, 0, 0], cast: false }));
    const dots = new THREE.InstancedMesh(dotGeometry, red, 14);
    const m = new THREE.Matrix4();
    for (let i = 0; i < 14; i++) {
      const a = (i / 14) * Math.PI * 2;
      m.makeRotationZ(0.45).setPosition(0.0715, 0.0142, 0).premultiply(new THREE.Matrix4().makeRotationY(a));
      dots.setMatrixAt(i, m);
    }
    saucer.add(dots);

    const vessel = new THREE.Group();
    vessel.position.y = 0.006;
    vessel.add(mesh(bodyGeometry, glass, { cast: false, receive: false }));
    vessel.add(mesh(baseGeometry, glass, { position: [0, 0.006, 0], cast: false, receive: false }));
    vessel.add(mesh(rimGeometry, gilt, { position: [0, CUP_HEIGHT, 0], rotation: [Math.PI / 2, 0, 0], cast: false }));

    cup.add(saucer, vessel);
    addHitbox(cup, [0.172, 0.23, 0.18], [0, 0.1, 0]);
    return markInteractable(cup, { kind: 'cup', id, label: 'İnce Belli Bardak', vessel, saucer });
  };
}

function jarLabelTexture(lines, accent) {
  return canvasTexture(512, 224, (ctx, w, h) => {
    ctx.fillStyle = '#efe2c4';
    ctx.fillRect(0, 0, w, h);
    ctx.strokeStyle = accent;
    ctx.lineWidth = 12;
    ctx.strokeRect(14, 14, w - 28, h - 28);
    ctx.fillStyle = '#2a1510';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    let size = lines.length > 1 ? 82 : 112;
    ctx.font = `800 ${size}px ${FONT}`;
    const widest = Math.max(...lines.map((l) => ctx.measureText(l).width));
    size = Math.floor(size * Math.min(1, (w - 64) / widest));
    ctx.font = `800 ${size}px ${FONT}`;
    lines.forEach((l, i) => ctx.fillText(l, w / 2, h / 2 + (i - (lines.length - 1) / 2) * size * 1.02 + 5));
  });
}

const JAR = { radius: 0.078, height: 0.2, inner: 0.069 };

/** Kavanozun içine tekrar eden küçük parçaları (instancing ile) rastgele doldurur. */
function fillJar(rng, geometry, material, count, { top, size, margin, flat = false }) {
  const pieces = new THREE.InstancedMesh(geometry, material, count);
  const m = new THREE.Matrix4();
  const q = new THREE.Quaternion();
  const e = new THREE.Euler();
  const color = new THREE.Color();
  for (let i = 0; i < count; i++) {
    // Yarısını cama yakın yerleştir: dolu görünür, içeride boşa parça harcanmaz
    const max = JAR.inner - margin;
    const r = i % 2 ? max * Math.sqrt(rng.next()) : max * rng.range(0.82, 1);
    const a = rng.range(0, Math.PI * 2);
    const y = 0.012 + margin * 0.6 + (top - 0.012 - margin) * ((i + rng.next()) / count);
    if (flat) e.set(rng.range(-0.3, 0.3), rng.range(0, 6.28), rng.range(-0.3, 0.3));
    else e.set(rng.range(0, 6.28), rng.range(0, 6.28), rng.range(0, 6.28));
    const s = size * rng.range(0.8, 1.15);
    m.compose(new THREE.Vector3(Math.cos(a) * r, y, Math.sin(a) * r), q.setFromEuler(e), new THREE.Vector3(s, s, s));
    pieces.setMatrixAt(i, m);
    pieces.setColorAt(i, color.setScalar(rng.range(0.65, 1.15)));
  }
  pieces.receiveShadow = true;
  return pieces;
}

/** Kavanozdan bardağa düşen küçük malzeme kümesi. */
function pieceCluster(items) {
  const group = new THREE.Group();
  for (const { geometry, material, scale, position, rotation } of items) {
    group.add(mesh(geometry, material, { scale: [scale, scale, scale], position, rotation, receive: false }));
  }
  return group;
}

function createJars(rng, brass) {
  // Kapaklar mat pirinç: dışarıdaki neon, kapakta patlama yerine yumuşak bir yansıma bırakır
  const lidMetal = brass.clone();
  lidMetal.roughness = 0.52;
  lidMetal.envMapIntensity = 1.1;
  // Kavanoz camı ince ve saydam: içindeki malzeme net okunur, yalnızca yansımalar camı belli eder
  const glass = new THREE.MeshPhysicalMaterial({
    color: '#dff2f5', transparent: true, opacity: 0.14, roughness: 0.06, envMapIntensity: 2.4, depthWrite: false,
  });
  const { radius: R, height: H, inner } = JAR;
  const jarGeometry = lathe([
    [0, 0], [R * 0.92, 0], [R, 0.008], [R, H * 0.84], [R * 0.95, H * 0.92], [R * 0.84, H * 0.97], [R * 0.84, H],
  ], 56);
  const lidGeometry = lathe([
    [0, 0], [0.071, 0], [0.071, 0.016], [0.067, 0.024], [0.05, 0.029], [0, 0.03],
  ], 48);
  const labelGeometry = new THREE.CylinderGeometry(R + 0.0012, R + 0.0012, 0.068, 32, 1, true, -0.98, 1.96);

  const cloveGeometry = mergeGeometries([
    new THREE.CylinderGeometry(0.16, 0.1, 1.5, 6),
    new THREE.IcosahedronGeometry(0.34, 0).translate(0, 0.86, 0),
  ].map((g) => (g.index ? g.toNonIndexed() : g)));

  const lemonTexture = canvasTexture(256, 256, (ctx, w) => {
    const c = w / 2;
    ctx.fillStyle = '#f2bd16';
    ctx.fillRect(0, 0, w, w);
    ctx.fillStyle = '#fff3b8';
    ctx.beginPath();
    ctx.arc(c, c, 112, 0, 7);
    ctx.fill();
    ctx.fillStyle = '#ffd736';
    for (let i = 0; i < 9; i++) {
      const a = (i / 9) * Math.PI * 2;
      ctx.beginPath();
      ctx.moveTo(c + Math.cos(a) * 12, c + Math.sin(a) * 12);
      ctx.arc(c, c, 100, a - 0.29, a + 0.29);
      ctx.fill();
    }
  });
  const std = (color, extra = {}) => new THREE.MeshStandardMaterial({ color, roughness: 0.8, ...extra });

  const cloveMaterial = std('#6a3a20', { flatShading: true });
  const leafGeometry = new THREE.OctahedronGeometry(1, 0).scale(1, 0.22, 0.42);
  const leafMaterial = std('#8a9a4e', { flatShading: true });
  const rind = std('#f2bd16', { roughness: 0.5 });
  const lemonFace = std('#b9b3a0', { map: lemonTexture, roughness: 0.6 });
  const lemonMaterials = [rind, lemonFace, lemonFace];
  const lemonGeometry = new THREE.CylinderGeometry(0.052, 0.052, 0.0085, 36);
  const sugarGeometry = new RoundedBoxGeometry(1, 1, 1, 1, 0.08);
  const sugarMaterial = std('#fffaf0', { roughness: 0.65 });
  const syrupMaterial = new THREE.MeshStandardMaterial({
    color: '#4a118a', emissive: PALETTE.syrup, emissiveIntensity: 1.15, roughness: 0.15,
  });
  const syrupDropGeometry = new THREE.SphereGeometry(1, 20, 12).scale(1, 0.4, 1);

  const definitions = [
    {
      id: 'karanfil', lines: ['KARANFİL'], label: 'Karanfil Kavanozu', accent: '#6b3a22',
      name: 'Karanfil', spark: '#d98a4a', settle: 'float',
      content: () => [fillJar(rng, cloveGeometry, cloveMaterial, 420, { top: 0.15, size: 0.0125, margin: 0.012 })],
      piece: () => pieceCluster([0, 1, 2, 3].map((i) => ({
        geometry: cloveGeometry, material: cloveMaterial, scale: 0.0085,
        position: [Math.cos(i * 1.7) * 0.015, 0.001, Math.sin(i * 1.7) * 0.015], rotation: [Math.PI / 2, 0, i * 1.3],
      }))),
    },
    {
      id: 'kekik', lines: ['KEKİK'], label: 'Kekik Kavanozu', accent: '#5f7a34',
      name: 'Kekik', spark: '#b4d45c', settle: 'float',
      content: () => [fillJar(rng, leafGeometry, leafMaterial, 900, { top: 0.155, size: 0.0085, margin: 0.007 })],
      piece: () => pieceCluster(Array.from({ length: 12 }, (_, i) => ({
        geometry: leafGeometry, material: leafMaterial, scale: 0.0062,
        position: [Math.cos(i * 2.4) * 0.0068 * Math.sqrt(i), 0.0015, Math.sin(i * 2.4) * 0.0068 * Math.sqrt(i)], rotation: [0.15, i * 1.9, 0.1],
      }))),
    },
    {
      id: 'limon', lines: ['LİMON'], label: 'Limon Kavanozu', accent: '#d9a400',
      name: 'Limon', spark: '#ffe04a', settle: 'float',
      piece: () => pieceCluster([{
        geometry: lemonGeometry, material: lemonMaterials, scale: 0.5, position: [0.002, 0.004, 0.001], rotation: [0.16, 0.4, -0.12],
      }]),
      content: () => {
        const slices = new THREE.InstancedMesh(lemonGeometry, lemonMaterials, 11);
        const dummy = new THREE.Object3D();
        for (let i = 0; i < slices.count; i++) {
          dummy.position.set(rng.range(-0.012, 0.012), 0.022 + i * 0.0122, rng.range(-0.008, 0.014));
          dummy.rotation.set(rng.range(0.05, 0.32), rng.range(0, 6), rng.range(-0.2, 0.2));
          dummy.updateMatrix();
          slices.setMatrixAt(i, dummy.matrix);
        }
        slices.receiveShadow = true;
        return [slices];
      },
    },
    {
      id: 'seker', lines: ['ŞEKER'], label: 'Şeker Kavanozu', accent: '#9aa7ad',
      name: 'Şeker', spark: '#ffffff', settle: 'sink',
      content: () => [fillJar(rng, sugarGeometry, sugarMaterial, 130, { top: 0.15, size: 0.021, margin: 0.015 })],
      piece: () => pieceCluster([
        { geometry: sugarGeometry, material: sugarMaterial, scale: 0.0165, position: [-0.012, 0.008, 0.004], rotation: [0, 0.4, 0] },
        { geometry: sugarGeometry, material: sugarMaterial, scale: 0.0165, position: [0.012, 0.008, -0.003], rotation: [0, 1.1, 0] },
      ]),
    },
    {
      id: 'surup', lines: ['SENTETİK', 'ŞURUP'], label: 'Sentetik Şurup Kavanozu', accent: PALETTE.syrup,
      name: 'Sentetik Şurup', spark: '#c77bff', settle: 'sink',
      piece: () => pieceCluster([{ geometry: syrupDropGeometry, material: syrupMaterial, scale: 0.019, position: [0, 0.006, 0] }]),
      content: () => {
        const bubbles = fillJar(rng, new THREE.SphereGeometry(1, 8, 6), neonMaterial('#d9a2ff', 1.2), 26, { top: 0.15, size: 0.0028, margin: -0.0012 });
        return [mesh(new THREE.CylinderGeometry(inner, inner * 0.97, 0.145, 48), syrupMaterial, { position: [0, 0.083, 0], cast: false }), bubbles];
      },
    },
  ];

  return definitions.map((def) => {
    const jar = new THREE.Group();
    jar.add(...def.content());
    jar.add(mesh(jarGeometry, glass, { cast: false, receive: false }));
    jar.add(mesh(lidGeometry, lidMetal, { position: [0, H - 0.004, 0] }));
    jar.add(mesh(new THREE.SphereGeometry(0.0125, 16, 12), lidMetal, { position: [0, H + 0.034, 0] }));
    const label = mesh(labelGeometry, new THREE.MeshStandardMaterial({ map: jarLabelTexture(def.lines, def.accent), roughness: 0.75 }), {
      position: [0, 0.078, 0], cast: false,
    });
    jar.add(label);
    addHitbox(jar, [0.188, 0.27, 0.19], [0, 0.12, 0]);
    return markInteractable(jar, {
      kind: 'jar', id: def.id, label: def.label, name: def.name, spark: def.spark, settle: def.settle, createPiece: def.piece,
    });
  });
}

/* ------------------------------------------------------------------ */
/* Sibernetik kedi                                                     */
/* ------------------------------------------------------------------ */

function createCat() {
  const cat = new THREE.Group();
  const fur = new THREE.MeshStandardMaterial({ vertexColors: true, flatShading: true, roughness: 0.9 });
  const cream = new THREE.MeshStandardMaterial({ color: '#e9d2b0', flatShading: true, roughness: 0.9 });
  const steel = new THREE.MeshStandardMaterial({ color: '#8b98a6', metalness: 0.9, roughness: 0.35, flatShading: true });
  const dark = new THREE.MeshStandardMaterial({ color: '#1b0f0b', roughness: 0.7 });
  const led = neonMaterial(PALETTE.cyan, 1.7);

  // Tekir desen: her üçgen yüze konumuna göre renk
  const base = new THREE.Color('#c27a3a');
  const stripe = new THREE.Color('#74401d');
  const belly = new THREE.Color('#e2bf92');
  const furry = (geometry, frequency, phase = 0) => {
    const g = geometry.index ? geometry.toNonIndexed() : geometry;
    const p = g.attributes.position;
    g.computeBoundingBox();
    const { min, max } = g.boundingBox;
    const colors = new Float32Array(p.count * 3);
    const c = new THREE.Color();
    for (let i = 0; i < p.count; i += 3) {
      const x = (p.getX(i) + p.getX(i + 1) + p.getX(i + 2)) / 3;
      const y = (p.getY(i) + p.getY(i + 1) + p.getY(i + 2)) / 3;
      const h = (y - min.y) / (max.y - min.y);
      if (h < 0.24) c.copy(belly);
      else if (h > 0.42 && Math.sin(x * frequency + phase) > 0.35) c.copy(stripe);
      else c.copy(base);
      for (let k = 0; k < 3; k++) c.toArray(colors, (i + k) * 3);
    }
    g.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    g.computeVertexNormals();
    return g;
  };
  const blob = (sx, sy, sz, detail = 3) => new THREE.IcosahedronGeometry(1, detail).scale(sx, sy, sz);

  // Kilim minder
  const cushion = mesh(lathe([[0, 0], [0.225, 0.004], [0.24, 0.02], [0.225, 0.036], [0.18, 0.045], [0, 0.045]], 40),
    new THREE.MeshStandardMaterial({
      roughness: 0.95,
      map: canvasTexture(512, 128, (ctx, w, h) => {
        ctx.fillStyle = '#8a2623';
        ctx.fillRect(0, 0, w, h);
        const step = w / 16;
        for (let i = 0; i < 16; i++) {
          const x = (i + 0.5) * step;
          for (const [size, color] of [[15, '#d8a24a'], [10, '#174a4f'], [5, '#e8d9b8']]) {
            ctx.fillStyle = color;
            ctx.beginPath();
            ctx.moveTo(x, 58 - size * 1.5);
            ctx.lineTo(x + size, 58);
            ctx.lineTo(x, 58 + size * 1.5);
            ctx.lineTo(x - size, 58);
            ctx.fill();
          }
        }
        ctx.fillStyle = '#d8a24a';
        ctx.fillRect(0, 24, w, 4);
        ctx.fillRect(0, 88, w, 4);
      }),
    }), { scale: [1.05, 1, 0.86] });
  const pose = new THREE.Group(); // minder dışındaki her şey: dokununca birlikte zıplar
  cat.add(cushion, pose);

  // Gövde: nefes alırken ölçeklenir
  const body = new THREE.Group();
  body.position.y = 0.036;
  body.add(mesh(furry(blob(0.158, 0.094, 0.108), 82), fur, { position: [-0.015, 0.084, 0] }));
  body.add(mesh(furry(blob(0.088, 0.082, 0.056), 90, 1), fur, { position: [-0.088, 0.068, 0.068] }));
  body.add(mesh(furry(blob(0.075, 0.075, 0.088), 70, 2), fur, { position: [0.092, 0.07, 0.012] }));
  // Sırttaki sibernetik omurga
  for (let i = 0; i < 5; i++) {
    const x = -0.095 + i * 0.04;
    const y = 0.084 + 0.094 * Math.sqrt(1 - ((x + 0.015) / 0.158) ** 2);
    body.add(mesh(new RoundedBoxGeometry(0.024, 0.01, 0.026, 2, 0.003), steel, { position: [x, y, 0.004], rotation: [0, 0, -(x + 0.015) * 3.2] }));
    body.add(mesh(new THREE.SphereGeometry(0.0028, 8, 6), led, { position: [x, y + 0.006, 0.01], cast: false, receive: false }));
  }
  pose.add(mergeStatic(body));

  // Patiler
  for (const [x, z] of [[0.165, 0.058], [0.182, 0.0]]) {
    pose.add(mesh(blob(0.046, 0.019, 0.022, 2), cream, { position: [x, 0.06, z], rotation: [0, -0.35, 0] }));
  }

  // Baş (yerel +z yönüne bakar)
  const head = new THREE.Group();
  head.position.set(0.152, 0.128, 0.05);
  head.rotation.set(0.16, 0.62, -0.1, 'YXZ');
  head.add(mesh(furry(blob(0.069, 0.058, 0.06), 95, 1.55), fur));
  head.add(mesh(blob(0.03, 0.02, 0.022, 2), cream, { position: [0, -0.02, 0.047] }));
  head.add(mesh(new THREE.ConeGeometry(0.0062, 0.007, 3), new THREE.MeshStandardMaterial({ color: '#c96a68', roughness: 0.6 }), {
    position: [0, -0.008, 0.068], rotation: [Math.PI, 0, 0], cast: false,
  }));
  const earGeometry = furry(new THREE.ConeGeometry(0.026, 0.046, 4), 1);
  const innerEar = new THREE.MeshStandardMaterial({ color: '#d99a80', roughness: 0.9, flatShading: true });
  for (const side of [-1, 1]) {
    const ear = new THREE.Group();
    ear.position.set(0.041 * side, 0.058, 0.002);
    ear.rotation.z = -0.3 * side;
    ear.add(mesh(earGeometry, side > 0 ? steel : fur, { rotation: [0, Math.PI / 4, 0], scale: [1, 1, 0.75] }));
    if (side < 0) ear.add(mesh(new THREE.ConeGeometry(0.015, 0.03, 3), innerEar, { position: [0, -0.004, 0.009], rotation: [-0.12, 0, 0], scale: [1, 1, 0.4], cast: false }));
    else ear.add(mesh(new THREE.SphereGeometry(0.0036, 10, 8), led, { position: [0, 0.024, 0], cast: false, receive: false }));
    head.add(ear);
  }
  // Kapalı göz: aşağı kıvrık ince yay
  head.add(mesh(new THREE.TorusGeometry(0.0115, 0.0019, 6, 14, Math.PI), dark, {
    position: [-0.028, 0.009, 0.0545], rotation: [-0.1, -0.42, Math.PI], cast: false,
  }));
  // Sibernetik göz: çelik yuva içinde aralık mavi mercek
  head.add(mesh(new THREE.TorusGeometry(0.0145, 0.0035, 8, 20), steel, { position: [0.028, 0.007, 0.0535], rotation: [-0.1, 0.42, 0] }));
  const eyeMaterial = neonMaterial(PALETTE.cyan, 1.8);
  const eye = mesh(new THREE.SphereGeometry(0.0118, 18, 12), eyeMaterial, {
    position: [0.028, 0.0065, 0.0535], rotation: [-0.1, 0.42, 0], scale: [1, 0.52, 0.4], cast: false, receive: false,
  });
  head.add(eye);
  // Bıyıklar
  const whiskers = [];
  for (const side of [-1, 1]) {
    for (const lift of [-0.12, 0.05, 0.22]) {
      whiskers.push(0.02 * side, -0.017, 0.06, 0.082 * side, -0.02 + lift * 0.07, 0.052);
    }
  }
  const whiskerGeometry = new THREE.BufferGeometry();
  whiskerGeometry.setAttribute('position', new THREE.Float32BufferAttribute(whiskers, 3));
  head.add(new THREE.LineSegments(whiskerGeometry, new THREE.LineBasicMaterial({ color: '#d8c8b0', transparent: true, opacity: 0.45 })));
  pose.add(head);

  // Kuyruk: iç içe eklemler, dalga kökten uca ilerler
  const tail = [];
  let parent = pose;
  const segment = 0.043;
  for (let i = 0; i < 10; i++) {
    const joint = new THREE.Group();
    if (i === 0) joint.position.set(-0.15, 0.07, 0.005);
    else joint.position.x = segment;
    const r = 0.0195 - i * 0.0009;
    const tip = i === 9;
    const g = new THREE.CapsuleGeometry(r, segment * 0.8, 3, 7).rotateZ(Math.PI / 2).translate(segment / 2, 0, 0);
    joint.add(mesh(g, tip ? cream : new THREE.MeshStandardMaterial({ color: i % 2 ? stripe : base, flatShading: true, roughness: 0.9 })));
    parent.add(joint);
    tail.push(joint);
    parent = joint;
  }

  let now = 0;
  let pokedAt = -Infinity;
  const update = (t) => {
    now = t;
    const breath = Math.sin(t * 1.35);
    body.scale.set(1, 1 + breath * 0.022, 1 + breath * 0.012);
    head.position.y = 0.128 + breath * 0.0014;

    // Dokunulunca: küçük zıplayış, ardından sönümlenen baş oynatma ve açılan göz
    const since = t - pokedAt;
    const hop = since < 0.42 ? Math.sin((since / 0.42) * Math.PI) : 0;
    const shake = since < 1.3 ? Math.sin(since * 13) * (1 - since / 1.3) : 0;
    pose.position.y = hop * 0.045;
    pose.rotation.z = hop * 0.05;
    head.rotation.y = 0.62 + shake * 0.24;
    head.rotation.x = 0.16 - hop * 0.2;
    const awake = since < 2.6 ? Math.min(1, (2.6 - since) / 0.6) : 0;
    const flick = Math.max(0, Math.sin(t * 0.37)) ** 6; // ara sıra belirginleşen sallanış
    tail.forEach((joint, i) => {
      const w = i / (tail.length - 1);
      const swing = Math.sin(t * 1.15 - i * 0.5) * (0.035 + w * (0.09 + flick * 0.16));
      joint.rotation.y = (i === 0 ? -2.15 : 0.29) + swing;
      joint.rotation.z = i > 6 ? 0.07 + flick * 0.16 : 0;
    });
    const lid = 0.5 + Math.sin(t * 0.6) * 0.06 + awake * 0.42;
    const blink = (t % 7.3) < 0.16 ? 0.15 : 1;
    eye.scale.y = lid * blink;
    eyeMaterial.color.set(PALETTE.cyan).multiplyScalar(1.7 + Math.sin(t * 1.8) * 0.35);
  };
  update(0);

  addHitbox(cat, [0.46, 0.27, 0.4], [-0.01, 0.12, 0.02]);
  markInteractable(cat, {
    kind: 'cat', id: 'kedi', label: 'Sibernetik Sokak Kedisi', poke: () => { pokedAt = now; },
  });
  return { group: cat, update };
}

/* ------------------------------------------------------------------ */
/* Neon tabela ve lambalar                                             */
/* ------------------------------------------------------------------ */

function neonStroke(points, material, { smooth = false, radius = 0.009 } = {}) {
  const parts = [];
  if (smooth) {
    parts.push(tube(points.map(([x, y]) => [x, y, 0]), radius, { segments: points.length * 8, radial: 8 }));
  } else {
    for (let i = 1; i < points.length; i++) {
      const [a, b] = [points[i - 1], points[i]].map(([x, y]) => new THREE.Vector3(x, y, 0));
      parts.push(new THREE.TubeGeometry(new THREE.LineCurve3(a, b), 1, radius, 8));
    }
  }
  const joints = smooth ? [points[0], points.at(-1)] : points;
  for (const [x, y] of joints) parts.push(new THREE.SphereGeometry(radius, 8, 6).translate(x, y, 0));
  return mesh(mergeGeometries(parts), material, { cast: false, receive: false });
}

/** Vitrindeki "ÇAY" neonu: harfler ve ince belli bardak gerçek 3D cam tüplerdir. */
function createNeonSign(metal) {
  const sign = new THREE.Group();
  const H = 0.36;
  const letters = [];
  const letter = (x, strokes) => {
    const material = neonMaterial(PALETTE.magenta, 2.6);
    for (const [points, smooth] of strokes) {
      sign.add(neonStroke(points.map(([px, py]) => [x + px * H, py * H]), material, { smooth }));
    }
    letters.push(material);
  };
  const arc = Array.from({ length: 13 }, (_, i) => {
    const a = THREE.MathUtils.degToRad(48 + (i / 12) * 264);
    return [0.36 + Math.cos(a) * 0.36, 0.5 + Math.sin(a) * 0.5];
  });
  letter(-0.56, [[arc, true], [[[0.36, 0], [0.4, -0.08], [0.45, -0.15], [0.37, -0.21], [0.27, -0.2]], true]]);
  letter(-0.2, [[[[0, 0], [0.36, 1], [0.72, 0]], false], [[[0.13, 0.36], [0.59, 0.36]], false]]);
  letter(0.12, [[[[0, 1], [0.33, 0.48], [0.66, 1]], false], [[[0.33, 0.48], [0.33, 0]], false]]);

  const cupMaterial = neonMaterial(PALETTE.cyan, 2.1);
  const cupX = 0.55;
  const side = (s) => CUP_PROFILE.slice(1).map(([r, y]) => [cupX + s * r * H * 0.95, y * H * 0.85]);
  sign.add(neonStroke([...side(-1).reverse(), ...side(1)], cupMaterial, { smooth: true, radius: 0.0075 }));
  sign.add(neonStroke([[cupX - 0.077, 0.21], [cupX + 0.077, 0.21]], neonMaterial(PALETTE.amber, 2), { radius: 0.0065 }));
  for (const dx of [-0.03, 0.03]) {
    sign.add(neonStroke([[0, 0], [0.012, 0.025], [-0.008, 0.055], [0.008, 0.085]].map(([x, y]) => [cupX + dx + x, 0.325 + y]), cupMaterial, { smooth: true, radius: 0.005 }));
  }
  for (const y of [0.07, 0.3]) {
    sign.add(mesh(new THREE.BoxGeometry(1.36, 0.012, 0.01), metal, { position: [0.02, y, -0.03], cast: false }));
  }
  for (const x of [-0.6, 0.64]) {
    sign.add(mesh(new THREE.CylinderGeometry(0.003, 0.003, 0.3, 6), metal, { position: [x, 0.43, -0.03], cast: false }));
  }

  const base = new THREE.Color(PALETTE.magenta);
  const update = (t, calm) => {
    letters.forEach((material, i) => {
      let level = 2.5 + Math.sin(t * 9 + i) * 0.06;
      // Eski trafo: yalnızca son harf, 11 saniyede bir kısa süre teklesin
      const cycle = t % 11;
      if (!calm && i === 2 && cycle > 9.6 && cycle < 10.3) level = Math.sin(t * 38) > -0.1 ? 2.1 : 0.35;
      material.color.copy(base).multiplyScalar(level);
    });
  };
  return { group: mergeStatic(sign), update };
}

function createLamp(x, z) {
  const lamp = new THREE.Group();
  const enamel = new THREE.MeshStandardMaterial({ color: '#1d3b3a', roughness: 0.35, metalness: 0.3, side: THREE.DoubleSide });
  const brass = new THREE.MeshStandardMaterial({ color: PALETTE.brass, metalness: 0.9, roughness: 0.35 });
  const y = 1.94;
  lamp.position.set(x, y, z);
  lamp.add(mesh(new THREE.CylinderGeometry(0.004, 0.004, LAYOUT.room.top - y - 0.16, 8), brass, {
    position: [0, (LAYOUT.room.top - y + 0.16) / 2, 0], cast: false,
  }));
  lamp.add(mesh(lathe([[0.15, 0.03], [0.146, 0.042], [0.1, 0.082], [0.05, 0.115], [0.03, 0.14], [0.026, 0.17], [0, 0.172]], 48), enamel, { cast: false }));
  lamp.add(mesh(new THREE.CylinderGeometry(0.02, 0.018, 0.045, 20), brass, { position: [0, 0.075, 0], cast: false }));
  const bulbMaterial = neonMaterial(PALETTE.amber, 2.6);
  lamp.add(mesh(lathe([[0, -0.042], [0.018, -0.038], [0.034, -0.022], [0.038, 0], [0.03, 0.025], [0.017, 0.046], [0.015, 0.056]], 28), bulbMaterial, {
    cast: false, receive: false,
  }));
  return { group: mergeStatic(lamp), bulbMaterial };
}

/* ------------------------------------------------------------------ */
/* Dış mekân: 2089 Balat                                               */
/* ------------------------------------------------------------------ */

function signTexture(text, color, { vertical = false, sub = '' } = {}) {
  const w = vertical ? 128 : 512;
  const h = vertical ? 512 : 192;
  return canvasTexture(w, h, (ctx) => {
    ctx.fillStyle = '#05060d';
    ctx.fillRect(0, 0, w, h);
    ctx.strokeStyle = color;
    ctx.fillStyle = color;
    ctx.lineWidth = 6;
    ctx.strokeRect(8, 8, w - 16, h - 16);
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    if (vertical) {
      const step = (h - 40) / text.length;
      ctx.font = `800 ${Math.min(76, step * 0.92)}px ${FONT}`;
      [...text].forEach((ch, i) => ctx.fillText(ch, w / 2, 20 + step * (i + 0.5)));
    } else {
      let size = sub ? 92 : 108;
      ctx.font = `800 ${size}px ${FONT}`;
      size = Math.floor(size * Math.min(1, (w - 60) / ctx.measureText(text).width));
      ctx.font = `800 ${size}px ${FONT}`;
      ctx.fillText(text, w / 2, sub ? h * 0.4 : h / 2 + 5);
      if (sub) {
        ctx.fillStyle = '#ffffff';
        ctx.font = `600 34px ${FONT}`;
        ctx.fillText(sub, w / 2, h * 0.78);
      }
    }
  });
}

function createCity(rng) {
  const city = new THREE.Group();
  const windowsTexture = canvasTexture(512, 1024, (ctx, w, h) => {
    ctx.fillStyle = '#111830';
    ctx.fillRect(0, 0, w, h);
    const cols = 16;
    const rows = 40;
    const cw = w / cols;
    const ch = h / rows;
    for (let r = 0; r < rows; r++) {
      const floorLit = rng.next() < 0.1;
      const floorColor = rng.pick(['#1cc4d4', '#d0206f', '#c08a4e']);
      for (let c = 0; c < cols; c++) {
        const lit = floorLit || rng.next() < 0.2;
        ctx.globalAlpha = lit ? rng.range(0.35, 1) : 1;
        ctx.fillStyle = lit ? (floorLit ? floorColor : rng.pick(['#ffb45e', '#d99a56', '#5fc4dc', '#a9b1d2', '#d13f8c'])) : '#19223f';
        ctx.fillRect(c * cw + 6, r * ch + 7, cw - 12, ch - 13);
      }
    }
    ctx.globalAlpha = 1;
  }, { repeat: true });

  const towers = [];
  const strips = { cyan: [], magenta: [] };
  const box = (w, h, d, x, y, z) => new THREE.BoxGeometry(w, h, d).translate(x, y, z);

  const tower = (x, z, w, h, neon = true) => {
    const d = w * rng.range(0.7, 1.1);
    const g = new THREE.BoxGeometry(w, h, d);
    const uv = g.attributes.uv;
    const du = rng.next();
    const dv = rng.next();
    for (let i = 0; i < uv.count; i++) uv.setXY(i, uv.getX(i) * (w / 7) + du, uv.getY(i) * (h / 17) + dv);
    towers.push(g.translate(x, h / 2, z));
    if (!neon) return;
    const front = z + d / 2 + 0.04;
    const tone = rng.next() > 0.45 ? strips.cyan : strips.magenta;
    const t = Math.max(0.05, Math.abs(z) * 0.0018);
    const kind = rng.next();
    if (kind < 0.45) {
      const side = rng.next() > 0.5 ? 1 : -1;
      tone.push(box(t, h * rng.range(0.5, 0.95), t, x + side * (w / 2 - t), h * 0.5, front));
    }
    if (kind > 0.3) {
      const y = h * rng.range(0.55, 0.97);
      const n = rng.next() > 0.5 ? 3 : 1;
      for (let i = 0; i < n; i++) if (y - i * 0.55 > 0.5) tone.push(box(w * 0.96, t, t, x, y - i * 0.55, front));
    }
    if (kind > 0.7) tone.push(box(t, h * 0.22, t, x, h * 1.1, z));
  };

  // Uzak silüet, orta kuşak ve sokağı çerçeveleyen yakın kuleler
  for (let x = -48; x < 66; x += rng.range(4, 7)) tower(x, rng.range(-105, -84), rng.range(4, 8), rng.range(9, 30));
  for (let x = -34; x < 48; x += rng.range(4.5, 8)) {
    if (x > 7 && x < 29) continue; // Galata Kulesi ve cami için açıklık
    tower(x, rng.range(-66, -46), rng.range(3.5, 6), rng.range(6, 19));
  }
  for (const [x, z, w, h] of [[-13.5, -30, 5, 17], [-8.4, -36, 3.6, 10], [0.9, -31.5, 5.6, 6.6], [-3.3, -33, 2.6, 13], [33, -40, 6, 18]]) tower(x, z, w, h);

  city.add(mesh(mergeGeometries(towers), new THREE.MeshBasicMaterial({ map: windowsTexture }), { cast: false, receive: false }));
  city.add(mesh(mergeGeometries(strips.cyan), neonMaterial(PALETTE.cyan, 1.9, true), { cast: false, receive: false }));
  city.add(mesh(mergeGeometries(strips.magenta), neonMaterial(PALETTE.magenta, 2.1, true), { cast: false, receive: false }));

  // İstanbul'un tarihi silüeti: Galata Kulesi ve cami
  const silhouette = new THREE.MeshBasicMaterial({ color: '#0e1330', fog: false });
  const old = new THREE.Group();
  old.add(mesh(lathe([[1.75, 0], [1.6, 7.4], [1.85, 7.6], [1.85, 8], [1.5, 8.1], [1.5, 9.3], [1.75, 9.4], [0, 13.2]], 24), silhouette, { cast: false }));
  old.children[0].position.set(18.8, 0, -58);
  for (const y of [7.8, 9.35]) {
    old.add(mesh(new THREE.TorusGeometry(1.84, 0.055, 6, 40), neonMaterial(PALETTE.amber, 1.5, true), {
      position: [18.8, y, -58], rotation: [Math.PI / 2, 0, 0], cast: false,
    }));
  }
  const arches = [];
  for (let i = -2; i <= 2; i++) {
    const a = i * 0.5;
    arches.push(new THREE.PlaneGeometry(0.28, 0.62).translate(0, 0, 1.53).rotateY(a).translate(18.8, 8.7, -58));
  }
  old.add(mesh(mergeGeometries(arches), neonMaterial(PALETTE.amber, 1.3, true), { cast: false }));
  const dome = (x, y, r) => old.add(mesh(new THREE.SphereGeometry(r, 24, 12, 0, Math.PI * 2, 0, Math.PI / 2), silhouette, { position: [x, y, -72], cast: false }));
  old.add(mesh(new THREE.BoxGeometry(8.5, 4, 5), silhouette, { position: [13.4, 2, -72], cast: false }));
  dome(13.4, 4, 3);
  dome(10.3, 3.8, 1.5);
  dome(16.5, 3.8, 1.5);
  for (const x of [8.3, 18.5]) {
    old.add(mesh(lathe([[0.32, 0], [0.28, 8.2], [0.48, 8.3], [0.48, 8.6], [0.24, 8.7], [0.22, 10.6], [0, 12.6]], 12), silhouette, { position: [x, 0, -72], cast: false }));
  }
  city.add(old);

  // Hava perspektifi: uzak silüetin önüne ışıklı pus, tarihi yapılar onun önünde koyu kalır
  const hazeMap = canvasTexture(8, 256, (ctx, w, h) => {
    const g = ctx.createLinearGradient(0, h, 0, 0);
    g.addColorStop(0, 'rgba(255,255,255,0.8)');
    g.addColorStop(0.35, 'rgba(255,255,255,0.5)');
    g.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, w, h);
  });
  const haze = mesh(new THREE.PlaneGeometry(200, 34), new THREE.MeshBasicMaterial({
    map: hazeMap, color: '#7a3f9d', transparent: true, depthWrite: false, fog: false,
  }), { position: [0, 17, -80], cast: false, receive: false });
  haze.renderOrder = -5;
  city.add(haze);

  // Reklam tabelaları
  const flickering = [];
  const billboard = (text, color, w, h, position, options = {}, rotationY = 0) => {
    const material = new THREE.MeshBasicMaterial({ map: signTexture(text, color, options), color: new THREE.Color().setScalar(options.gain ?? 1.5) });
    material.userData.gain = options.gain ?? 1.5;
    city.add(mesh(new THREE.PlaneGeometry(w, h), material, { position, rotation: [0, rotationY, 0], cast: false, receive: false }));
    if (options.flicker) flickering.push(material);
  };
  billboard('VEKTÖR-9', PALETTE.cyan, 4.8, 1.8, [0.9, 3.5, -28.3], { sub: 'SÜKÛNET-X · SAKİN KAL', flicker: true });
  billboard('KAPSÜL', PALETTE.magenta, 0.62, 2.4, [4.86, 2.9, -10.4], { vertical: true }, -0.35);
  billboard('SENTETİK', PALETTE.magenta, 0.95, 3.8, [-3.1, 4.6, -31.2], { vertical: true });
  billboard('BALAT', PALETTE.amber, 0.5, 1.7, [-3.0, 2.75, -9.55], { vertical: true, gain: 1.2 }, 0.3);

  // Sokağın iki yanında cumbalı Balat evleri
  const glow = new THREE.MeshBasicMaterial({
    map: canvasTexture(96, 128, (ctx, w, h) => {
      const g = ctx.createRadialGradient(w / 2, h * 0.32, 4, w / 2, h * 0.4, h * 0.85);
      g.addColorStop(0, '#ffd08a');
      g.addColorStop(0.5, '#e08a3c');
      g.addColorStop(1, '#6e3318');
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, w, h);
      ctx.fillStyle = 'rgba(70,24,18,0.6)'; // perdeler
      ctx.beginPath();
      ctx.moveTo(0, 0);
      ctx.quadraticCurveTo(w * 0.34, h * 0.35, w * 0.12, h);
      ctx.lineTo(0, h);
      ctx.moveTo(w, 0);
      ctx.quadraticCurveTo(w * 0.66, h * 0.35, w * 0.88, h);
      ctx.lineTo(w, h);
      ctx.fill();
      ctx.fillStyle = '#1a1220';
      ctx.fillRect(0, h * 0.3, w, 4);
      ctx.fillRect(w / 2 - 2, 0, 4, h);
    }),
  });
  const sill = new THREE.MeshBasicMaterial({ color: '#0b0d18' });
  const siding = canvasTexture(256, 512, (ctx, w, h) => { // ahşap kaplama ve yukarıdan inen gölge
    const g = ctx.createLinearGradient(0, 0, w * 0.4, h);
    g.addColorStop(0, '#8f8f9c');
    g.addColorStop(1, '#ffffff');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, w, h);
    for (let y = 0; y < h; y += 12) {
      ctx.fillStyle = `rgba(0,0,10,${rng.range(0.25, 0.5)})`;
      ctx.fillRect(0, y, w, 2.5);
      ctx.fillStyle = `rgba(0,0,10,${rng.range(0, 0.2)})`;
      ctx.fillRect(0, y, w, 12);
    }
  });
  const house = (x, z, w, h, color, litPattern) => {
    const wall = new THREE.MeshBasicMaterial({ map: siding, color });
    const bay = new THREE.MeshBasicMaterial({ map: siding, color: new THREE.Color(color).multiplyScalar(1.35) });
    city.add(mesh(new THREE.BoxGeometry(w, h, 3), wall, { position: [x, h / 2, z - 1.5], cast: false }));
    city.add(mesh(new THREE.BoxGeometry(w * 0.62, h * 0.42, 0.7), bay, { position: [x, h * 0.62, z + 0.3], cast: false }));
    city.add(mesh(new THREE.BoxGeometry(w * 0.68, 0.09, 0.82), sill, { position: [x, h * 0.41, z + 0.32], cast: false }));
    litPattern.forEach((lit, i) => {
      const wx = x + (i - (litPattern.length - 1) / 2) * w * 0.2;
      city.add(mesh(new THREE.PlaneGeometry(w * 0.13, h * 0.2), lit ? glow : sill, { position: [wx, h * 0.62, z + 0.66], cast: false }));
      city.add(mesh(new THREE.BoxGeometry(0.03, h * 0.2, 0.02), sill, { position: [wx, h * 0.62, z + 0.67], cast: false }));
    });
    city.add(mesh(new THREE.PlaneGeometry(w * 0.2, h * 0.27), sill, { position: [x - w * 0.22, h * 0.135, z + 0.01], cast: false }));
    city.add(mesh(new THREE.PlaneGeometry(w * 0.3, h * 0.16), glow, { position: [x + w * 0.2, h * 0.2, z + 0.01], cast: false }));
  };
  house(-4.55, -10, 2.7, 5.2, '#33305c', [1, 0, 1]);
  house(-7.4, -10.4, 2.7, 6, '#1d3a54', [0, 1, 0]);
  house(6.9, -10.8, 2.9, 5.6, '#4a2850', [0, 1, 1]);
  house(-3.6, -16, 2.5, 4.4, '#232d50', [1, 1, 0]);

  // Sokağın üstünden geçen kablolar
  const cable = new THREE.MeshBasicMaterial({ color: '#05070d' });
  for (const [y0, y1, z] of [[4.0, 4.3, -9.2], [3.5, 3.9, -12]]) {
    city.add(mesh(tube([[-5, y0, z], [-1.5, y0 - 0.55, z], [2.5, y1 - 0.6, z], [7, y1, z]], 0.014, { segments: 32, radial: 5 }), cable, { cast: false }));
  }

  const update = (t, calm) => {
    for (const material of flickering) {
      const dip = !calm && Math.sin(t * 0.9) > 0.97 ? 0.45 + 0.4 * Math.sin(t * 34) ** 2 : 1;
      material.color.setScalar(material.userData.gain * dip);
    }
  };
  return { group: mergeStatic(city), update };
}

function createSky() {
  const sky = new THREE.Mesh(new THREE.SphereGeometry(170, 32, 20), new THREE.ShaderMaterial({
    side: THREE.BackSide,
    depthWrite: false,
    fog: false,
    uniforms: {
      uNight: { value: new THREE.Color(PALETTE.night) },
      uCyan: { value: new THREE.Color(PALETTE.cyan) },
      uMagenta: { value: new THREE.Color(PALETTE.magenta) },
    },
    vertexShader: /* glsl */`
      varying vec3 vDir;
      void main() {
        vDir = normalize(position);
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }`,
    fragmentShader: /* glsl */`
      uniform vec3 uNight, uCyan, uMagenta;
      varying vec3 vDir;
      void main() {
        float h = abs(vDir.y);
        float haze = exp(-h * 6.5);
        float side = smoothstep(-0.45, 0.6, vDir.x);
        vec3 city = mix(uCyan * vec3(0.10, 0.17, 0.25), uMagenta * vec3(0.26, 0.10, 0.30) + vec3(0.0, 0.012, 0.07), side);
        gl_FragColor = vec4(uNight * 1.1 + city * haze, 1.0);
      }`,
  }));
  sky.renderOrder = -10;
  return sky;
}

/** Ufukta yavaşça süzülen uçan araçlar: beyaz-mavi far, kırmızı stop. */
function createTraffic(rng) {
  const group = new THREE.Group();
  const hull = new THREE.MeshBasicMaterial({ color: '#0c1122' });
  const blue = neonMaterial('#5aa8ff', 2.6);
  const red = neonMaterial('#ff2a2a', 2.6);
  const hullGeometry = new THREE.CapsuleGeometry(0.2, 0.8, 4, 8).rotateZ(Math.PI / 2);
  const lightGeometry = new THREE.SphereGeometry(0.13, 8, 6);
  const vehicles = Array.from({ length: 11 }, (_, i) => {
    const direction = i % 2 ? 1 : -1;
    const z = -rng.range(24, 76);
    const vehicle = new THREE.Group();
    vehicle.add(new THREE.Mesh(hullGeometry, hull));
    const front = new THREE.Mesh(lightGeometry, blue);
    front.position.x = 0.62 * direction;
    const back = new THREE.Mesh(lightGeometry, red);
    back.position.x = -0.62 * direction;
    vehicle.add(front, back);
    vehicle.scale.setScalar(0.45 - z * 0.011);
    group.add(vehicle);
    return {
      vehicle, back, direction, z,
      y: 1.6 - z * rng.range(0.07, 0.19),
      speed: rng.range(1.1, 2.6) * (-z / 40),
      span: -z * 1.7 + 14,
      offset: rng.next(),
      phase: rng.range(0, 6),
    };
  });
  const update = (t) => {
    for (const v of vehicles) {
      const travel = (v.offset + (t * v.speed) / v.span) % 1;
      const x = (travel - 0.42) * v.span * v.direction;
      v.vehicle.position.set(x, v.y + Math.sin(t * 0.5 + v.phase) * 0.12, v.z);
      v.back.visible = Math.sin(t * 3 + v.phase) > -0.55;
    }
  };
  update(0);
  return { group, update };
}

/** THREE.Points ile eğimli yağmur. Hareket tümüyle GPU'da hesaplanır. */
function createRain(rng, count) {
  const [W, H, D] = [34, 13, 24];
  const positions = new Float32Array(count * 3);
  const seeds = new Float32Array(count);
  for (let i = 0; i < count; i++) {
    positions[i * 3] = (rng.next() - 0.45) * W;
    positions[i * 3 + 1] = rng.next() * H;
    positions[i * 3 + 2] = -(rng.next() ** 1.4) * D;
    seeds[i] = rng.next();
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geometry.setAttribute('aSeed', new THREE.BufferAttribute(seeds, 1));
  const material = new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    uniforms: {
      uTime: { value: 0 },
      uPixels: { value: 1000 },
      uHeight: { value: H },
      uSlant: { value: 0.2 },
      uCyan: { value: new THREE.Color(PALETTE.cyan) },
      uMagenta: { value: new THREE.Color(PALETTE.magenta) },
    },
    vertexShader: /* glsl */`
      attribute float aSeed;
      uniform float uTime, uPixels, uHeight, uSlant;
      varying float vSeed, vFade, vSide;
      void main() {
        vec3 p = position;
        p.y = mod(p.y - uTime * mix(7.5, 11.0, aSeed), uHeight);
        p.x += p.y * uSlant;
        vec4 mv = modelViewMatrix * vec4(p, 1.0);
        gl_Position = projectionMatrix * mv;
        gl_PointSize = clamp(0.62 * uPixels / -mv.z, 2.0, 220.0);
        vSeed = aSeed;
        vFade = smoothstep(30.0, 6.0, -mv.z);
        vSide = smoothstep(-7.0, 9.0, p.x);
      }`,
    fragmentShader: /* glsl */`
      uniform float uSlant;
      uniform vec3 uCyan, uMagenta;
      varying float vSeed, vFade, vSide;
      void main() {
        vec2 c = gl_PointCoord - 0.5;
        float line = smoothstep(0.022, 0.0, abs(c.x + c.y * uSlant));
        float taper = smoothstep(0.5, 0.1, abs(c.y));
        vec3 tint = mix(vec3(0.62, 0.74, 0.86), mix(uCyan, uMagenta, vSide), 0.32);
        gl_FragColor = vec4(tint, line * taper * mix(0.12, 0.42, vSeed) * mix(0.35, 1.0, vFade));
      }`,
  });
  const rain = new THREE.Points(geometry, material);
  rain.position.z = LAYOUT.windowZ - 0.6;
  rain.frustumCulled = false;
  rain.renderOrder = 1;
  return rain;
}

/** Vitrin camının üstünde biriken ve süzülen damlalar. */
function createWindowGlass() {
  const { windowZ: z, window: win } = LAYOUT;
  const w = win.right - win.left;
  const h = win.top - win.bottom;
  const group = new THREE.Group();
  group.position.set((win.left + win.right) / 2, (win.top + win.bottom) / 2, z);

  const pane = new THREE.Mesh(new THREE.PlaneGeometry(w, h), new THREE.MeshStandardMaterial({
    color: '#8fb6c4', transparent: true, opacity: 0.045, roughness: 0.08, metalness: 0.1, depthWrite: false,
  }));
  pane.renderOrder = 2;
  const drops = new THREE.Mesh(new THREE.PlaneGeometry(w, h), new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    uniforms: {
      uTime: { value: 0 },
      uSize: { value: new THREE.Vector2(w, h) },
      uCyan: { value: new THREE.Color(PALETTE.cyan) },
      uMagenta: { value: new THREE.Color(PALETTE.magenta) },
    },
    vertexShader: /* glsl */`
      varying vec2 vUv;
      void main() {
        vUv = uv;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }`,
    fragmentShader: /* glsl */`
      uniform float uTime;
      uniform vec2 uSize;
      uniform vec3 uCyan, uMagenta;
      varying vec2 vUv;

      vec3 hash(vec2 p) {
        vec3 q = fract(vec3(p.xyx) * vec3(0.1031, 0.1030, 0.0973));
        q += dot(q, q.yxz + 33.33);
        return fract((q.xxy + q.yzz) * q.zyx);
      }

      // Damla: x = örtücülük, y = parlaklık (alt kenar ışığı toplar)
      vec2 bead(vec2 d, float r) {
        float m = smoothstep(r, r * 0.72, length(d));
        float lit = smoothstep(0.1, -0.9, d.y / r) * m + smoothstep(r * 0.3, 0.0, length(d - vec2(-0.3, 0.38) * r)) * 0.8;
        return vec2(m, lit);
      }

      void main() {
        vec2 p = vUv * uSize;
        vec2 acc = vec2(0.0);

        // Yerinde duran, yavaşça belirip kaybolan damlalar
        vec2 g = p * 17.0;
        vec2 id = floor(g);
        vec3 n = hash(id);
        float life = fract(uTime * 0.045 * (0.5 + n.z) + n.x * 7.0);
        float alive = smoothstep(0.0, 0.15, life) * smoothstep(1.0, 0.75, life) * step(0.38, n.y);
        acc += bead(fract(g) - 0.5 - (n.xy - 0.5) * 0.5, mix(0.07, 0.2, n.z * n.z)) * alive * 0.75;

        // Aşağı süzülen damlalar ve bıraktıkları iz
        float cols = 6.5;
        float col = floor(p.x * cols);
        vec3 c = hash(vec2(col, 7.0));
        float speed = mix(0.035, 0.085, c.x);
        float fall = uTime * speed + c.y * 5.0;
        fall += sin(fall * 16.0) * 0.03;
        float cellH = 1.35;
        float y = p.y + fall * cellH;
        float row = floor(y / cellH);
        vec3 k = hash(vec2(col, row));
        float cx = (col + 0.5 + (k.x - 0.5) * 0.55) / cols + sin(p.y * 21.0 + k.y * 6.0) * 0.0035;
        vec2 d = vec2(p.x - cx, mod(y, cellH) - 0.22);
        if (k.z > 0.3) {
          acc += bead(d * vec2(1.0, 0.78), 0.0105);
          float trail = smoothstep(0.0036, 0.0, abs(d.x)) * step(0.0, d.y) * smoothstep(0.75, 0.0, d.y);
          acc += vec2(trail * 0.35, trail * 0.3);
        }

        vec3 tint = mix(uCyan, uMagenta, smoothstep(0.2, 0.9, vUv.x + (n.x - 0.5) * 0.4));
        vec3 color = mix(vec3(0.03, 0.05, 0.09), mix(vec3(0.8, 0.9, 1.0), tint, 0.5), clamp(acc.y, 0.0, 1.0));
        gl_FragColor = vec4(color, clamp(acc.x, 0.0, 1.0) * 0.6);
      }`,
  }));
  drops.position.z = 0.004;
  drops.renderOrder = 3;
  group.add(pane, drops);
  return { group, uniforms: drops.material.uniforms };
}

function createExterior(rng) {
  const exterior = new THREE.Group();
  const city = createCity(rng);
  const traffic = createTraffic(rng);
  exterior.add(createSky(), city.group, traffic.group);

  // Islak asfalt: şehrin y ekseninde ters kopyası, yarı saydam zeminin altından yansıma gibi görünür
  const mirror = city.group.clone();
  mirror.scale.y = -1;
  mirror.position.y = -0.02;
  exterior.add(mirror);
  const street = new THREE.Mesh(new THREE.PlaneGeometry(160, 110), new THREE.MeshBasicMaterial({
    color: '#060914', transparent: true, opacity: 0.66, depthWrite: false,
  }));
  street.rotation.x = -Math.PI / 2;
  street.position.set(0, 0, LAYOUT.windowZ - 55.2);
  street.renderOrder = 0;
  exterior.add(street);

  return {
    group: exterior,
    update(t, calm) {
      city.update(t, calm);
      traffic.update(t);
    },
  };
}

/* ------------------------------------------------------------------ */
/* Buhar                                                               */
/* ------------------------------------------------------------------ */

/** Yarı saydam buhar partikülleri; her partikül kaynağından çıkıp büyür, savrulur ve söner. */
function createSteam(rng, sources, { perSource = 26, scale = 1 } = {}) {
  const count = sources.length * perSource;
  const origin = new Float32Array(count * 3);
  const seed = new Float32Array(count * 4);
  sources.forEach((s, k) => {
    for (let i = 0; i < perSource; i++) {
      const j = k * perSource + i;
      origin.set([s.x, s.y, s.z], j * 3);
      seed.set([(i + rng.next() * 0.6) / perSource, rng.next(), rng.next(), s.strength], j * 4);
    }
  });
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(origin, 3));
  geometry.setAttribute('aSeed', new THREE.BufferAttribute(seed, 4));
  const steam = new THREE.Points(geometry, new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    uniforms: {
      uTime: { value: 0 },
      uPixels: { value: 1000 },
      uScale: { value: scale },
      uStrength: { value: 1 },
      uWarm: { value: new THREE.Color('#ffd9b0') },
      uCool: { value: new THREE.Color('#8fb9d6') },
    },
    vertexShader: /* glsl */`
      attribute vec4 aSeed;
      uniform float uTime, uPixels, uScale, uStrength;
      varying float vLife, vSpin, vStrength;
      void main() {
        float life = fract(aSeed.x + uTime * 0.115);
        vec3 p = vec3(0.0);
        float spread = life * life;
        p.y += life * 0.52 * mix(0.8, 1.15, aSeed.y);
        p.x += (sin(uTime * 0.7 + aSeed.y * 6.28 + life * 4.5) * 0.055 + (aSeed.y - 0.5) * 0.1 - 0.035) * spread;
        p.z += (cos(uTime * 0.6 + aSeed.z * 6.28 + life * 3.8) * 0.045 + (aSeed.z - 0.5) * 0.08) * spread;
        vec4 mv = modelViewMatrix * vec4(position + p * uScale, 1.0);
        gl_Position = projectionMatrix * mv;
        gl_PointSize = min(mix(0.035, 0.24, sqrt(life)) * uScale * uPixels / -mv.z, 480.0);
        vLife = life;
        vSpin = aSeed.z * 6.28 + uTime * (aSeed.y - 0.5) * 0.5;
        vStrength = aSeed.w * uStrength;
      }`,
    fragmentShader: /* glsl */`
      uniform vec3 uWarm, uCool;
      varying float vLife, vSpin, vStrength;
      float hash(vec2 p) { return fract(sin(dot(p, vec2(41.3, 289.1))) * 43758.5453); }
      float noise(vec2 p) {
        vec2 i = floor(p), f = fract(p);
        f = f * f * (3.0 - 2.0 * f);
        return mix(mix(hash(i), hash(i + vec2(1, 0)), f.x), mix(hash(i + vec2(0, 1)), hash(i + vec2(1, 1)), f.x), f.y);
      }
      void main() {
        vec2 c = gl_PointCoord - 0.5;
        float cs = cos(vSpin), sn = sin(vSpin);
        vec2 q = mat2(cs, -sn, sn, cs) * c;
        float n = noise(q * 5.0 + vSpin * 3.0) * 0.65 + noise(q * 11.0 - vSpin) * 0.35;
        float puff = smoothstep(0.5, 0.05, length(c)) * smoothstep(0.18, 0.85, n);
        float fade = smoothstep(0.0, 0.12, vLife) * pow(1.0 - vLife, 1.6);
        gl_FragColor = vec4(mix(uWarm, uCool, vLife * 0.75), puff * fade * 0.3 * vStrength);
      }`,
  }));
  steam.frustumCulled = false;
  steam.renderOrder = 6;
  return steam;
}

/* ------------------------------------------------------------------ */
/* Işıklar                                                             */
/* ------------------------------------------------------------------ */

function createLights(lamps, shadowSize) {
  const group = new THREE.Group();
  group.add(new THREE.HemisphereLight('#6a6478', '#2a1a12', 0.9));

  // Ana kehribar tavan ışığı: tezgâha gölge düşüren tek ışık
  const key = new THREE.SpotLight(PALETTE.amber, 21, 6, 0.86, 0.75, 2);
  key.position.set(-0.25, 2.85, 0.75);
  key.target.position.set(0.05, 1, 0.1);
  key.castShadow = true;
  key.shadow.mapSize.set(shadowSize, shadowSize);
  key.shadow.camera.near = 0.6;
  key.shadow.camera.far = 3.2;
  key.shadow.bias = -0.0004;
  key.shadow.normalBias = 0.004;
  key.shadow.radius = 5;
  group.add(key, key.target);

  const warm = lamps.map(({ group: lamp }) => {
    const light = new THREE.PointLight(PALETTE.amber, 1.7, 5, 2);
    light.position.copy(lamp.position);
    light.position.y -= 0.08;
    group.add(light);
    return light;
  });

  // Vitrinden içeri vuran neonlar
  const neon = (color, intensity, x, targetX) => {
    const light = new THREE.SpotLight(color, intensity, 8, 0.75, 0.9, 1.6);
    light.position.set(x, 2.3, LAYOUT.windowZ + 0.25);
    light.target.position.set(targetX, 1, 0.3);
    group.add(light, light.target);
    return light;
  };
  const cyan = neon(PALETTE.cyan, 3.4, -1.4, -0.6);
  const magenta = neon(PALETTE.magenta, 5.2, 1.9, 0.55);

  // Oyuncunun arkasından gelen yumuşak dolgu: malzemelerin kendi rengini okutur
  const fill = new THREE.PointLight('#ffe2c4', 2.6, 6, 2);
  fill.position.set(-0.2, 2.25, 1.75);
  group.add(fill);

  const update = (t, calm) => {
    // Düzensiz ama yumuşak ampul titreşimi
    const wobble = calm ? 0 : Math.sin(t * 7.3) * 0.016 + Math.sin(t * 13.7 + 1.2) * 0.012 + Math.sin(t * 2.1) * 0.02;
    const dip = !calm && Math.sin(t * 0.53) * Math.sin(t * 1.17) > 0.93 ? Math.sin(t * 41) * 0.06 : 0;
    const level = 1 + wobble + dip;
    key.intensity = 21 * level;
    warm.forEach((light, i) => {
      light.intensity = 1.7 * (level + (calm ? 0 : Math.sin(t * 9.1 + i * 2.4) * 0.02));
    });
    lamps.forEach(({ bulbMaterial }) => bulbMaterial.color.set(PALETTE.amber).multiplyScalar(2.6 * level));
    cyan.intensity = 3.4 * (0.94 + Math.sin(t * 0.8) * 0.06);
    magenta.intensity = 5.2 * (0.92 + Math.sin(t * 0.63 + 2) * 0.08);
  };
  return { group, update };
}

/* ------------------------------------------------------------------ */
/* Kamera: sinematik parallax                                          */
/* ------------------------------------------------------------------ */

function createCameraRig() {
  const camera = new THREE.PerspectiveCamera(MIN_FOV, 16 / 9, 0.05, 220);
  const home = new THREE.Vector3(0, 1.62, 1.6);
  const focus = new THREE.Vector3(0, 1.212, -0.6);
  const pointer = new THREE.Vector2();
  const smooth = new THREE.Vector2();
  const look = new THREE.Vector3();

  const update = (dt, t) => {
    // Kare hızından bağımsız üstel yumuşatma
    const k = 1 - Math.exp(-dt * 2.4);
    smooth.x += (pointer.x - smooth.x) * k;
    smooth.y += (pointer.y - smooth.y) * k;
    camera.position.set(
      home.x + smooth.x * 0.075 + Math.sin(t * 0.31) * 0.005,
      home.y + smooth.y * 0.035 + Math.sin(t * 0.82) * 0.004,
      home.z,
    );
    look.set(focus.x + smooth.x * 0.17, focus.y + smooth.y * 0.1 + Math.sin(t * 0.47) * 0.004, focus.z);
    camera.lookAt(look);
  };
  // Uç noktaların kamera eksenine göre en geniş açısı, %4 kenar payıyla
  const requiredHalfWidth = Math.max(...FRAME_POINTS.map((p) => Math.abs(p.x - home.x) / (home.z - p.z))) / 0.96;

  /** safeFraction: çentik/yuvarlak köşe çıkarıldıktan sonra kalan güvenli genişlik oranı (0..1). */
  const resize = (aspect, safeFraction) => {
    camera.aspect = aspect;
    // Görüş açısı, kedi ve semaver güvenli alana sığacak kadar açılır; geniş telefonlarda MIN_FOV yeter
    const fit = THREE.MathUtils.radToDeg(2 * Math.atan(requiredHalfWidth / safeFraction / aspect));
    camera.fov = THREE.MathUtils.clamp(fit, MIN_FOV, MAX_FOV);
    camera.updateProjectionMatrix();
  };
  return { camera, update, resize, setPointer: (x, y) => pointer.set(x, y) };
}

/* ------------------------------------------------------------------ */
/* Sahnenin kurulması                                                  */
/* ------------------------------------------------------------------ */

/** Telefon GPU'su için hafif, masaüstü için tam ayarlar. Görünüm aynı kalır, maliyet değişir. */
const QUALITY = Object.freeze({
  mobile: { samples: 2, shadowSize: 1024, shadowInterval: 3, transmission: 0.7, rain: 1500 },
  desktop: { samples: 4, shadowSize: 2048, shadowInterval: 1, transmission: 1, rain: 2600 },
});

export function createStage(canvas, { reducedMotion = false, mobile = false } = {}) {
  const quality = mobile ? QUALITY.mobile : QUALITY.desktop;
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: false, powerPreference: 'high-performance' });
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.NeutralToneMapping; // palet renklerini ACES'e göre daha sadık korur
  renderer.toneMappingExposure = 1.0;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFShadowMap;
  renderer.shadowMap.autoUpdate = false; // update() içinde kalite ayarına göre tazelenir
  renderer.transmissionResolutionScale = quality.transmission;

  const scene = new THREE.Scene();
  scene.background = new THREE.Color(PALETTE.night);
  scene.fog = new THREE.Fog(PALETTE.night, 20, 210);
  scene.environment = createEnvironment(renderer);
  scene.environmentIntensity = 0.55;

  const rng = createRandom(2089);
  const wood = createWoodTextures(rng);
  const copper = new THREE.MeshStandardMaterial({
    color: PALETTE.copper, metalness: 0.85, roughness: 0.25, bumpMap: createHammeredTexture(rng), bumpScale: 1.4, envMapIntensity: 1.8,
  });
  copper.bumpMap.repeat.set(5, 2);
  const brass = new THREE.MeshStandardMaterial({ color: PALETTE.brass, metalness: 0.9, roughness: 0.28, envMapIntensity: 1.6 });
  const Y = LAYOUT.counterY;

  const room = createRoom(wood);
  scene.add(room.group, createCounter(wood), createJarRack(wood), createPourPipe(brass));

  const trayCopper = new THREE.MeshStandardMaterial({ color: PALETTE.copper, metalness: 0.85, roughness: 0.34, envMapIntensity: 1.5 });
  const tray = createTray(trayCopper);
  tray.position.set(0.02, Y, 0.385);
  scene.add(tray);

  const semaver = createSemaver(copper, brass);
  semaver.position.set(0.86, Y, 0.06);
  semaver.rotation.y = -0.42;
  semaver.scale.setScalar(1.12);
  scene.add(semaver);

  const createCup = createCupFactory();
  const cups = [[0.305, 0.17], [0.482, 0.2], [0.395, 0.345]].map(([x, z], i) => {
    const cup = createCup(i);
    cup.position.set(x, Y, z);
    cup.userData.home = cup.position.clone();
    scene.add(cup);
    return cup;
  });

  const jars = createJars(rng, brass);
  // İki sıra: arkada basamağın üstünde üç, önde iki kavanoz. Tepsinin arkası müşteriye açık kalır.
  const shelfY = Y + RACK.height;
  const jarSpots = [[-0.575, shelfY, -0.045], [-0.415, shelfY, -0.05], [-0.255, shelfY, -0.045], [-0.49, Y, 0.15], [-0.33, Y, 0.15]];
  jars.forEach((jar, i) => {
    jar.position.set(...jarSpots[i]);
    jar.rotation.y = -jar.position.x * 0.5;
    jar.scale.setScalar(0.85);
    scene.add(jar);
  });

  const cat = createCat();
  cat.group.position.set(-0.8, Y, 0.27);
  cat.group.scale.setScalar(0.95);
  cat.group.rotation.y = -0.38;
  scene.add(cat.group);

  const lamps = [createLamp(-0.98, -0.42), createLamp(1.3, -0.5)];
  lamps.forEach((lamp) => scene.add(lamp.group));

  const neonSign = createNeonSign(new THREE.MeshStandardMaterial({ color: '#15181f', roughness: 0.5, metalness: 0.7 }));
  neonSign.group.position.set(0.36, 2.02, LAYOUT.windowZ + 0.2);
  scene.add(neonSign.group);

  const exterior = createExterior(rng);
  const rain = createRain(rng, quality.rain);
  const windowGlass = createWindowGlass();
  scene.add(exterior.group, rain, windowGlass.group);

  // Buhar kaynakları: demliğin ağzı ve kapağı (semaverin yerel koordinatlarından)
  semaver.updateMatrixWorld(true);
  const source = (x, y, z, strength) => Object.assign(semaver.localToWorld(new THREE.Vector3(x, y, z)), { strength });
  const steam = createSteam(rng, [source(-0.172, 0.636, 0, 1), source(0.01, 0.68, 0, 0.75)]);
  scene.add(steam);

  // Tepsideki bardağın buharı: konumunu ve şiddetini teaSystem yönetir
  const cupSteam = createSteam(rng, [{ x: 0, y: 0, z: 0, strength: 1 }], { perSource: 18, scale: 0.42 });
  cupSteam.material.uniforms.uStrength.value = 0;
  cupSteam.visible = false;
  scene.add(cupSteam);

  const lights = createLights(lamps, quality.shadowSize);
  scene.add(lights.group);

  const rig = createCameraRig();
  const { camera } = rig;

  // Neon ışıması: yalnızca 1.0'ı aşan (HDR) yüzeyler parlar
  const target = new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, samples: quality.samples });
  const composer = new EffectComposer(renderer, target);
  composer.addPass(new RenderPass(scene, camera));
  composer.addPass(new UnrealBloomPass(new THREE.Vector2(1, 1), 0.42, 0.55, 1.0));
  composer.addPass(new OutputPass());

  const { demTap, waterTap } = semaver.userData;
  const interactables = [...cups, demTap, waterTap, ...jars, cat.group];
  const hitboxes = interactables.map((object) => object.userData.hitbox);
  let frame = 0;

  return {
    renderer,
    scene,
    camera,
    interactables,
    hitboxes,
    objects: { cups, jars, tray, semaver, taps: { dem: demTap, su: waterTap }, cat: cat.group, neonSign: neonSign.group, cupSteam, doorLeaf: room.doorLeaf },
    anchors: {
      prep: new THREE.Vector3(0.02, Y + 0.005, 0.385),
      outlet: new THREE.Vector3(0.02, Y + 0.243, 0.385),
      serve: new THREE.Vector3(0.02, Y, -0.25),
      door: new THREE.Vector3(-2.5, 0, LAYOUT.windowZ + 0.45),
      customer: new THREE.Vector3(0.03, 0, -0.75),
    },

    /** x ve y: ekran merkezine göre -1..1 */
    setPointer: rig.setPointer,

    resize(width, height, pixelRatio, safeFraction = 1) {
      rig.resize(width / height, safeFraction);
      composer.setPixelRatio(pixelRatio);
      renderer.setPixelRatio(pixelRatio);
      renderer.setSize(width, height, false);
      composer.setSize(width, height);
      // Points boyutu için: 1 birim uzaklıktaki 1 birimin piksel karşılığı
      const pixels = (height * pixelRatio) / (2 * Math.tan(THREE.MathUtils.degToRad(camera.fov / 2)));
      rain.material.uniforms.uPixels.value = pixels;
      steam.material.uniforms.uPixels.value = pixels;
      cupSteam.material.uniforms.uPixels.value = pixels;
    },

    update(dt, t) {
      rig.update(dt, t);
      cat.update(t);
      neonSign.update(t, reducedMotion);
      exterior.update(t, reducedMotion);
      lights.update(t, reducedMotion);
      rain.material.uniforms.uTime.value = t;
      windowGlass.uniforms.uTime.value = t;
      steam.material.uniforms.uTime.value = t;
      cupSteam.material.uniforms.uTime.value = t;
      renderer.shadowMap.needsUpdate = frame % quality.shadowInterval === 0;
      frame += 1;
    },

    render: () => composer.render(),
  };
}
