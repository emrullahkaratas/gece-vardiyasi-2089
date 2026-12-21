/**
 * teaSystem.js — dokunma/fare girdisi, vurgu, bardak hazırlama, dolum, malzeme ve bardak paneli.
 *
 * createTeaSystem({ stage, onServe }) döndürür:
 *   state        → CupState (GDD 3.1)
 *   update(dt,t) → her karede çağrılır
 *   release()    → basılı tüm parmakları bırakılmış sayar (ekran döndü, sekme değişti)
 *   clearServed()→ sunulan bardağı toplar, tezgâha temiz bardak koyar
 *   openService(müşteri) / closeService() → servis düğmesini ve müşteriye dokunmayı açar, kapatır
 *   setSuspended(true) → diyalog sürerken panel ve ipuçlarını gizler, dokunuşları bırakır
 *   sip(ağız, bitince) → sunulan bardak müşterinin ağzına kalkar, yudumlanır, tabağına iner
 *   cupPosition(hedef) → sunulmuş bardağın dünya konumu (müşterinin eli için) ya da null
 *   notify(text) → alt-orta bilgi satırında kısa mesaj
 */
import * as THREE from 'three';
import { CUP_HEIGHT, PALETTE, cupRadiusAt } from './scene.js';

/* ------------------------------------------------------------------ */
/* Kurallar                                                            */
/* ------------------------------------------------------------------ */

const MAX_FILL = 100;
const MAX_INGREDIENTS = 3;
const MEASURE = 25; // kısa dokunuşun döktüğü miktar
const POUR_RATE = 34; // basılı tutarken saniyede dolum
const POUR_DELAY = 0.13; // sıvının ağızdan bardağa düşme süresi
const QUICK_TAP = 0.24; // bundan kısa basış "bir ölçü" sayılır

export const TEA_KINDS = Object.freeze({
  bos: 'Boş Bardak',
  su: 'Sıcak Su',
  acik: 'Açık Çay',
  tavsan: 'Tavşan Kanı',
  koyu: 'Koyu Demli',
});

const createCupState = () => ({
  hasCup: false,
  demLevel: 0,
  waterLevel: 0,
  totalFill: 0,
  ingredients: [],
  isServed: false,
});

/** Bardağın kıvamını GDD 3.2'deki oranlara göre sınıflandırır. */
export function evaluateTea(state) {
  const ratio = state.demLevel / (state.totalFill || 1);
  let kind = 'acik';
  if (state.totalFill === 0) kind = 'bos';
  else if (state.demLevel === 0) kind = 'su';
  else if (ratio >= 0.7) kind = 'koyu';
  else if (ratio >= 0.35) kind = 'tavsan';
  return {
    kind,
    label: TEA_KINDS[kind],
    ratio,
    totalFill: state.totalFill,
    isHalf: state.totalFill < 50,
    ingredients: [...state.ingredients],
  };
}

/** Çay renk skalası (GDD 2.1): dem oranı → renk ve opaklık. */
const TEA_STOPS = [
  { at: 0, color: new THREE.Color('#E8F4F8'), opacity: 0.25 },
  { at: 0.22, color: new THREE.Color('#D48A29'), opacity: 0.65 },
  { at: 0.52, color: new THREE.Color('#8B1E0B'), opacity: 0.85 },
  { at: 0.88, color: new THREE.Color('#2B0802'), opacity: 0.95 },
];

function sampleTea(ratio, target) {
  const last = TEA_STOPS.at(-1);
  if (ratio >= last.at) {
    target.copy(last.color);
    return last.opacity;
  }
  const i = TEA_STOPS.findIndex((stop) => ratio < stop.at);
  const [a, b] = [TEA_STOPS[i - 1], TEA_STOPS[i]];
  const k = (ratio - a.at) / (b.at - a.at);
  target.lerpColors(a.color, b.color, k);
  return THREE.MathUtils.lerp(a.opacity, b.opacity, k);
}

/* ------------------------------------------------------------------ */
/* Küçük araçlar                                                       */
/* ------------------------------------------------------------------ */

const damp = THREE.MathUtils.damp;
const easeInOut = (k) => (k < 0.5 ? 4 * k ** 3 : 1 - (-2 * k + 2) ** 3 / 2);
const easeOut = (k) => 1 - (1 - k) ** 3;

/** Destekleyen cihazlarda kısa titreşim. iOS tarayıcıları bu API'yi sunmaz; sessizce geçilir. */
function haptic(pattern) {
  if (typeof navigator.vibrate === 'function') navigator.vibrate(pattern);
}

/** Oyun döngüsüyle ilerleyen animasyonlar; finish() animasyonu sonuna atlatır. */
export function createTimeline() {
  const active = new Set();
  return {
    run({ duration, delay = 0, ease = easeInOut, onUpdate, onComplete }) {
      let elapsed = -delay;
      const tween = {
        step(dt) {
          elapsed += dt;
          if (elapsed < 0) return;
          const k = Math.min(1, elapsed / duration);
          if (onUpdate) onUpdate(ease(k), k);
          if (k < 1) return;
          active.delete(tween);
          if (onComplete) onComplete();
        },
        finish() {
          if (active.has(tween)) tween.step(duration + delay);
        },
      };
      active.add(tween);
      return tween;
    },
    update(dt) {
      for (const tween of [...active]) tween.step(dt);
    },
  };
}

/* ------------------------------------------------------------------ */
/* Girdi: Pointer Events + raycast                                     */
/* ------------------------------------------------------------------ */

/** Parmak ıskalarsa çevresinde denenen piksel kaymaları. */
const FINGER_OFFSETS = [[0, 0], [0, -16], [16, 0], [-16, 0], [0, 16], [12, -12], [-12, -12]];

function createPointerInput(canvas, camera, hitboxes, { onPress, onRelease, onHover }) {
  const raycaster = new THREE.Raycaster();
  const ndc = new THREE.Vector2();
  const pressed = new Map(); // pointerId → hedef; birden çok parmak aynı anda çalışabilir

  const pickAt = (x, y, rect) => {
    ndc.set(((x - rect.left) / rect.width) * 2 - 1, 1 - ((y - rect.top) / rect.height) * 2);
    raycaster.setFromCamera(ndc, camera);
    const [hit] = raycaster.intersectObjects(hitboxes, false);
    return hit ? hit.object.userData.target : null;
  };
  const pick = (event) => {
    const rect = canvas.getBoundingClientRect();
    const offsets = event.pointerType === 'mouse' ? FINGER_OFFSETS.slice(0, 1) : FINGER_OFFSETS;
    for (const [dx, dy] of offsets) {
      const target = pickAt(event.clientX + dx, event.clientY + dy, rect);
      if (target) return target;
    }
    return null;
  };

  const release = (pointerId) => {
    if (!pressed.has(pointerId)) return;
    const target = pressed.get(pointerId);
    pressed.delete(pointerId);
    onRelease(target);
  };

  canvas.addEventListener('pointerdown', (event) => {
    if (event.pointerType === 'mouse' && event.button !== 0) return;
    event.preventDefault();
    const target = pick(event);
    if (!target) return;
    // Yakalama sayesinde parmak musluktan kaysa bile basılı tutma sürer
    canvas.setPointerCapture(event.pointerId);
    pressed.set(event.pointerId, target);
    onPress(target, event.pointerType);
  });
  canvas.addEventListener('pointermove', (event) => {
    if (event.pointerType !== 'mouse' || event.buttons !== 0) return;
    const target = pick(event);
    canvas.style.cursor = target ? 'pointer' : '';
    onHover(target);
  });
  for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) {
    canvas.addEventListener(type, (event) => release(event.pointerId));
  }
  canvas.addEventListener('pointerleave', (event) => {
    if (event.pointerType === 'mouse' && event.buttons === 0) onHover(null);
  });

  return {
    isPressed: (target) => [...pressed.values()].includes(target),
    releaseAll: () => [...pressed.keys()].forEach(release),
  };
}

/* ------------------------------------------------------------------ */
/* Vurgu: etkileşimli nesnelerin emissive parlaması                     */
/* ------------------------------------------------------------------ */

function createHighlighter(interactables) {
  const entries = interactables.map((root) => {
    // Malzemeler nesneler arasında ortak; yalnızca dokunulan parlasın diye nesneye özel kopyalanır
    const copies = new Map();
    const own = (material) => {
      if (!material.emissive || material.transmission > 0) return material;
      if (!copies.has(material)) copies.set(material, material.clone());
      return copies.get(material);
    };
    root.traverse((child) => {
      if (!child.isMesh || child.userData.isHitbox) return;
      child.material = Array.isArray(child.material) ? child.material.map(own) : own(child.material);
    });
    const materials = [...copies.values()].map((material) => {
      const selfLit = material.emissive.getHex() !== 0;
      if (!selfLit) material.emissive.set(PALETTE.amber);
      const base = selfLit ? material.emissiveIntensity : 0;
      material.emissiveIntensity = base;
      return { material, base, gain: selfLit ? base * 0.7 : 0.2 };
    });
    return { root, materials, glow: 0 };
  });
  return {
    update(dt, targetGlow) {
      for (const entry of entries) {
        const next = damp(entry.glow, targetGlow(entry.root), 11, dt);
        if (Math.abs(next - entry.glow) < 0.0005) continue;
        entry.glow = next;
        for (const { material, base, gain } of entry.materials) material.emissiveIntensity = base + gain * next;
      }
    },
  };
}

/* ------------------------------------------------------------------ */
/* Bardaktaki sıvı                                                     */
/* ------------------------------------------------------------------ */

const LIQUID_BOTTOM = 0.012;
const LIQUID_TOP = CUP_HEIGHT * 0.9;
const RINGS = 20;
const SEGMENTS = 44;

const levelAt = (fill) => THREE.MathUtils.lerp(LIQUID_BOTTOM, LIQUID_TOP, fill / MAX_FILL);
const innerRadius = (y) => cupRadiusAt(y) * 0.945;

/** Bardağın iç kıvrımını izleyen sıvı gövdesi ve üst yüzeyi. */
function createLiquid() {
  const group = new THREE.Group();
  const positions = new Float32Array((RINGS + 1) * (SEGMENTS + 1) * 3);
  const normals = new Float32Array(positions.length);
  const index = [];
  for (let i = 0; i < RINGS; i++) {
    for (let j = 0; j < SEGMENTS; j++) {
      const a = i * (SEGMENTS + 1) + j;
      const b = a + SEGMENTS + 1;
      index.push(a, a + 1, b, b, a + 1, b + 1);
    }
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3).setUsage(THREE.DynamicDrawUsage));
  geometry.setAttribute('normal', new THREE.BufferAttribute(normals, 3).setUsage(THREE.DynamicDrawUsage));
  geometry.setIndex(index);
  geometry.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, CUP_HEIGHT / 2, 0), CUP_HEIGHT);

  const material = new THREE.MeshStandardMaterial({ transparent: true, roughness: 0.1, envMapIntensity: 1.2 });
  const surfaceMaterial = material.clone();
  surfaceMaterial.roughness = 0.05;
  const wall = new THREE.Mesh(geometry, material);
  const surface = new THREE.Mesh(new THREE.CircleGeometry(1, SEGMENTS).rotateX(-Math.PI / 2), surfaceMaterial);
  wall.renderOrder = 4;
  surface.renderOrder = 5;
  group.add(wall, surface);

  const angles = Array.from({ length: SEGMENTS + 1 }, (_, j) => (j / SEGMENTS) * Math.PI * 2);
  const setLevel = (level) => {
    let k = 0;
    for (let i = 0; i <= RINGS; i++) {
      const y = THREE.MathUtils.lerp(LIQUID_BOTTOM, level, i / RINGS);
      const r = innerRadius(y);
      const slope = (innerRadius(y + 0.002) - innerRadius(y - 0.002)) / 0.004;
      const n = 1 / Math.hypot(1, slope);
      for (const angle of angles) {
        const [sin, cos] = [Math.sin(angle), Math.cos(angle)];
        positions[k] = sin * r;
        positions[k + 1] = y;
        positions[k + 2] = cos * r;
        normals[k] = sin * n;
        normals[k + 1] = -slope * n;
        normals[k + 2] = cos * n;
        k += 3;
      }
    }
    geometry.attributes.position.needsUpdate = true;
    geometry.attributes.normal.needsUpdate = true;
    const r = innerRadius(level);
    surface.position.y = level;
    surface.scale.set(r, 1, r);
  };

  const color = new THREE.Color();
  const syrupTint = new THREE.Color('#6a1fc0');
  let shownFill = -1;
  return {
    group,
    /** fill: 0..100, ratio: dem oranı, syrup: 0..1 şurup karışımı */
    show(fill, ratio, syrup) {
      group.visible = fill > 0.4;
      if (Math.abs(fill - shownFill) > 0.01) {
        shownFill = fill;
        setLevel(levelAt(fill));
      }
      const opacity = sampleTea(ratio, color);
      color.lerp(syrupTint, syrup * 0.55);
      material.color.copy(color);
      material.emissive.copy(color);
      material.emissiveIntensity = 0.3 + syrup * 0.5; // sıcak ışığın içinden geçtiği hissi
      material.opacity = Math.max(opacity, syrup * 0.75);
      surfaceMaterial.color.copy(color);
      surfaceMaterial.emissive.copy(color);
      surfaceMaterial.emissiveIntensity = 0.42 + syrup * 0.5;
      surfaceMaterial.opacity = Math.min(1, material.opacity + 0.08);
    },
  };
}

/** Borunun ağzından bardağa inen akış. */
function createStream(outlet) {
  const material = new THREE.MeshStandardMaterial({ transparent: true, roughness: 0.08, envMapIntensity: 1.5 });
  const stream = new THREE.Mesh(new THREE.CylinderGeometry(0.0034, 0.0024, 1, 14).translate(0, -0.5, 0), material);
  stream.position.copy(outlet);
  stream.renderOrder = 4;
  stream.visible = false;
  const looks = {
    dem: { color: new THREE.Color('#6b1707'), opacity: 0.94 },
    su: { color: new THREE.Color('#d8eff6'), opacity: 0.55 },
  };
  let head = 0; // akışın ön ucu: 0 ağızda, 1 sıvı yüzeyinde
  let tail = 1; // musluk kapanınca arka uç aşağı düşer
  return {
    mesh: stream,
    start(kind) {
      const look = looks[kind];
      material.color.copy(look.color);
      material.emissive.copy(look.color);
      material.emissiveIntensity = 0.3;
      material.opacity = look.opacity;
      head = 0;
      tail = 0;
    },
    update(dt, t, flowing, surfaceY) {
      head = Math.min(1, head + dt / POUR_DELAY);
      tail = flowing ? 0 : Math.min(1, tail + dt / POUR_DELAY);
      const length = Math.max(0, outlet.y - surfaceY);
      stream.visible = head > tail;
      if (!stream.visible) return;
      const wobble = 1 + Math.sin(t * 43) * 0.07;
      stream.position.y = outlet.y - length * tail;
      stream.scale.set(wobble, Math.max(0.001, length * (head - tail)), wobble);
    },
  };
}

/* ------------------------------------------------------------------ */
/* Partikül patlaması                                                  */
/* ------------------------------------------------------------------ */

function createSparks(capacity = 140) {
  const positions = new Float32Array(capacity * 3).fill(-10);
  const colors = new Float32Array(capacity * 3);
  const pool = Array.from({ length: capacity }, () => ({
    life: 0, duration: 1, position: new THREE.Vector3(), velocity: new THREE.Vector3(), color: new THREE.Color(),
  }));
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 32;
  const ctx = canvas.getContext('2d');
  const gradient = ctx.createRadialGradient(16, 16, 0, 16, 16, 16);
  gradient.addColorStop(0, 'rgba(255,255,255,1)');
  gradient.addColorStop(0.4, 'rgba(255,255,255,0.75)');
  gradient.addColorStop(1, 'rgba(255,255,255,0)');
  ctx.fillStyle = gradient;
  ctx.fillRect(0, 0, 32, 32);

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3).setUsage(THREE.DynamicDrawUsage));
  geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3).setUsage(THREE.DynamicDrawUsage));
  const points = new THREE.Points(geometry, new THREE.PointsMaterial({
    size: 0.026, map: new THREE.CanvasTexture(canvas), vertexColors: true, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
  }));
  points.frustumCulled = false;
  points.visible = false;
  points.renderOrder = 7;

  let cursor = 0;
  return {
    points,
    burst(origin, color, count, power = 1) {
      for (let i = 0; i < count; i++) {
        const p = pool[cursor];
        cursor = (cursor + 1) % capacity;
        const angle = Math.random() * Math.PI * 2;
        const spread = (0.08 + Math.random() * 0.2) * power;
        p.duration = p.life = 0.45 + Math.random() * 0.4;
        p.position.copy(origin);
        p.velocity.set(Math.cos(angle) * spread, (0.28 + Math.random() * 0.34) * power, Math.sin(angle) * spread);
        p.color.set(color).multiplyScalar(0.8 + Math.random() * 0.9);
      }
      points.visible = true;
    },
    update(dt) {
      if (!points.visible) return;
      let alive = 0;
      pool.forEach((p, i) => {
        if (p.life > 0) {
          p.life -= dt;
          p.velocity.y -= 1.35 * dt;
          p.position.addScaledVector(p.velocity, dt);
          alive += 1;
        }
        const k = Math.max(0, p.life / p.duration);
        p.position.toArray(positions, i * 3);
        colors[i * 3] = p.color.r * k;
        colors[i * 3 + 1] = p.color.g * k;
        colors[i * 3 + 2] = p.color.b * k;
      });
      geometry.attributes.position.needsUpdate = true;
      geometry.attributes.color.needsUpdate = true;
      points.visible = alive > 0;
    },
  };
}

/* ------------------------------------------------------------------ */
/* Bardak paneli ve bilgi satırı                                       */
/* ------------------------------------------------------------------ */

function createHud({ onDump, onServe }) {
  const byId = (id) => document.getElementById(id);
  const panel = byId('cup-hud');
  const kind = byId('cup-kind');
  const fill = byId('cup-fill');
  const bar = byId('cup-bar');
  const ingredients = byId('cup-ingredients');
  const dump = byId('cup-dump');
  const serve = byId('cup-serve');
  const hint = byId('hint');
  dump.addEventListener('click', onDump);
  serve.addEventListener('click', onServe);

  const css = new THREE.Color();
  let hintText = '';
  return {
    show(visible) {
      panel.classList.toggle('is-open', visible);
      panel.inert = !visible;
    },
    render(state, names, busy, canServe) {
      const tea = evaluateTea(state);
      const percent = Math.round(state.totalFill);
      kind.textContent = tea.label;
      fill.textContent = `%${percent}`;
      sampleTea(tea.ratio, css);
      bar.style.transform = `scaleX(${state.totalFill / MAX_FILL})`;
      bar.style.backgroundColor = tea.kind === 'koyu' ? '#5a1a0c' : `#${css.getHexString()}`;
      ingredients.textContent = names.length ? names.join(', ') : 'Malzeme yok';
      dump.disabled = busy || (state.totalFill === 0 && names.length === 0);
      serve.disabled = busy || !canServe || state.totalFill === 0;
    },
    hint(text) {
      if (text === hintText) return;
      hintText = text;
      // Boşalırken eski metin kalsın, kutu yazısız sönmesin
      if (text) hint.textContent = text;
      hint.classList.toggle('is-visible', text !== '');
    },
  };
}

/* ------------------------------------------------------------------ */
/* Çay sistemi                                                         */
/* ------------------------------------------------------------------ */

export function createTeaSystem({ stage, onServe }) {
  const { scene, camera, anchors, objects, hitboxes, interactables } = stage;
  const canvas = stage.renderer.domElement;
  const state = createCupState();
  const timeline = createTimeline();
  const highlighter = createHighlighter(interactables);
  const liquid = createLiquid();
  const stream = createStream(anchors.outlet);
  const sparks = createSparks();
  scene.add(stream.mesh, sparks.points);

  // Evreler: idle (tepsi boş) → moving → ready (hazırlanıyor) → pouringOut | serving → served
  let phase = 'idle';
  let cup = null;
  let pour = null; // { tap, held, heldFor, elapsed, poured, target }
  let hovered = null;
  let touchMode = window.matchMedia('(pointer: coarse)').matches;
  let message = '';
  let messageLeft = 0;
  let firstTeaDone = false;
  let customer = null; // servis açıkken karşıdaki müşteri
  let suspended = false;
  let hudShown = false;
  let drunk = 0; // 0..1, müşterinin içtiği oran
  let shownFill = 0;
  let shownRatio = 0;
  let shownSyrup = 0;
  let steamLevel = 0;
  let hudDirty = true;
  const added = []; // { jar, piece } — bardaktaki malzemeler
  const flights = new Set();
  const mouth = new THREE.Vector3();

  const notify = (text, seconds = 1.9) => {
    message = text;
    messageLeft = seconds;
  };
  const clearNotice = () => {
    messageLeft = 0;
  };
  const refuse = (text) => {
    notify(text);
    haptic([14, 40, 14]);
  };

  /* ---- Bardak hareketi ---- */

  const glide = (object, to, { duration = 0.55, lift = 0.035, delay = 0, onComplete }) => {
    const from = object.position.clone();
    timeline.run({
      duration,
      delay,
      onUpdate: (k, raw) => {
        object.position.lerpVectors(from, to, k);
        object.position.y += Math.sin(raw * Math.PI) * lift;
      },
      onComplete,
    });
  };

  const clearCup = () => {
    for (const { piece } of added) piece.removeFromParent();
    added.length = 0;
    Object.assign(state, { demLevel: 0, waterLevel: 0, totalFill: 0, ingredients: [] });
    hudDirty = true;
  };

  const bringCup = (target) => {
    phase = 'moving';
    cup = target;
    clearNotice();
    haptic(12);
    cup.userData.vessel.add(liquid.group);
    shownFill = 0;
    glide(cup, anchors.prep, {
      onComplete: () => {
        phase = 'ready';
        state.hasCup = true;
        state.isServed = false;
        haptic(8);
        hudDirty = true;
      },
    });
  };

  const returnCup = () => {
    phase = 'moving';
    state.hasCup = false;
    haptic(10);
    glide(cup, cup.userData.home, {
      onComplete: () => {
        cup = null;
        phase = 'idle';
      },
    });
  };

  /* ---- Dolum ---- */

  const addLiquid = (id, amount) => {
    const room = MAX_FILL - state.totalFill;
    const real = Math.min(amount, room);
    const before = Math.floor(state.totalFill / MEASURE + 1e-6);
    if (id === 'dem') state.demLevel += real;
    else state.waterLevel += real;
    // Toplam, iki seviyeden türetilir; kayan nokta artığı sınırda temizlenir
    state.totalFill = state.demLevel + state.waterLevel;
    if (MAX_FILL - state.totalFill < 0.001) {
      state.waterLevel = MAX_FILL - state.demLevel;
      state.totalFill = MAX_FILL;
    }
    if (Math.floor(state.totalFill / MEASURE + 1e-6) > before) haptic(state.totalFill === MAX_FILL ? 28 : 9);
    hudDirty = true;
    return real;
  };

  /** Kısa dokunuşla başlayan ölçü henüz bitmediyse kalanını hemen ekler. */
  const settlePour = () => {
    if (!pour) return;
    if (!pour.held && pour.poured < pour.target) addLiquid(pour.tap.userData.id, pour.target - pour.poured);
    pour = null;
  };

  const startPour = (tap) => {
    if (phase !== 'ready') {
      if (phase === 'idle') refuse('Önce tepsiye bir bardak al');
      return;
    }
    settlePour();
    if (state.totalFill >= MAX_FILL) {
      refuse('Bardak dolu');
      return;
    }
    clearNotice();
    haptic(12);
    stream.start(tap.userData.id);
    pour = { tap, held: true, heldFor: 0, elapsed: 0, poured: 0, target: Infinity };
  };

  const stopPour = (tap) => {
    if (!pour || pour.tap !== tap || !pour.held) return;
    pour.held = false;
    if (pour.heldFor < QUICK_TAP) pour.target = MEASURE;
    else pour = null;
  };

  const updatePour = (dt) => {
    if (!pour) return;
    pour.elapsed += dt;
    if (pour.held) pour.heldFor += dt;
    if (pour.elapsed < POUR_DELAY) return;
    const id = pour.tap.userData.id;
    pour.poured += addLiquid(id, Math.min(POUR_RATE * dt, pour.target - pour.poured));
    if (Math.random() < dt * 26) {
      sparks.burst(surfacePoint(), id === 'dem' ? '#b5532a' : '#9fd4e6', 1, 0.42);
    }
    if (state.totalFill >= MAX_FILL) {
      notify('Bardak doldu', 1.4);
      pour = null;
    } else if (pour.poured >= pour.target - 1e-6) {
      pour = null;
    }
  };

  /* ---- Malzeme ---- */

  const surfaceLevel = () => (shownFill > 0.4 ? levelAt(shownFill) : LIQUID_BOTTOM);
  const surfacePoint = () => cup.userData.vessel.localToWorld(mouth.set(0, surfaceLevel(), 0));

  const nudgeJar = (jar) => {
    const base = 0.85;
    timeline.run({
      duration: 0.34,
      ease: (k) => k,
      onUpdate: (k) => {
        const bounce = Math.sin(k * Math.PI * 2) * (1 - k) * 0.09;
        jar.scale.set(base * (1 + bounce * 0.5), base * (1 - bounce), base * (1 + bounce * 0.5));
      },
      onComplete: () => jar.scale.setScalar(base),
    });
  };

  const addIngredient = (jar) => {
    if (phase !== 'ready') {
      if (phase === 'idle') refuse('Önce tepsiye bir bardak al');
      return;
    }
    const { id, name, spark, createPiece } = jar.userData;
    if (state.ingredients.includes(id)) {
      refuse(`${name} zaten bardakta`);
      return;
    }
    if (state.ingredients.length >= MAX_INGREDIENTS) {
      refuse('En fazla 3 malzeme eklenir');
      return;
    }
    clearNotice();
    state.ingredients.push(id);
    hudDirty = true;
    haptic(12);
    nudgeJar(jar);

    const piece = createPiece();
    const from = jar.localToWorld(new THREE.Vector3(0, 0.22, 0));
    const to = cup.userData.vessel.localToWorld(new THREE.Vector3(0, CUP_HEIGHT, 0));
    piece.position.copy(from);
    scene.add(piece);
    added.push({ jar, piece, landed: false, age: 0, order: added.length });
    const entry = added.at(-1);
    const flight = timeline.run({
      duration: 0.5,
      ease: (k) => k,
      onUpdate: (k) => {
        piece.position.lerpVectors(from, to, k);
        piece.position.y += Math.sin(k * Math.PI) * 0.11;
        piece.rotation.set(k * 5, k * 3, 0);
      },
      onComplete: () => {
        flights.delete(flight);
        piece.rotation.set(0, entry.order * 2.1, 0);
        cup.userData.vessel.add(piece);
        entry.landed = true;
        sparks.burst(cup.userData.vessel.localToWorld(mouth.set(0, CUP_HEIGHT * 0.95, 0)), spark, 26);
        haptic(16);
      },
    });
    flights.add(flight);
  };

  const updatePieces = (dt, t) => {
    const level = surfaceLevel();
    const wet = shownFill > 4;
    for (const entry of added) {
      if (!entry.landed) continue;
      const floats = entry.jar.userData.settle === 'float';
      const goal = floats && wet ? level - 0.001 + entry.order * 0.0022 + Math.sin(t * 2 + entry.order) * 0.0008 : LIQUID_BOTTOM;
      entry.piece.position.set(0, entry.age === 0 ? Math.max(goal, level) : damp(entry.piece.position.y, goal, 6, dt), 0);
      entry.age += dt;
      if (floats) entry.piece.rotation.y += dt * 0.12;
      // Şeker sıcak sıvıda yavaşça erir
      if (entry.jar.userData.id === 'seker' && wet) entry.piece.scale.setScalar(Math.max(0.35, entry.piece.scale.x - dt * 0.09));
    }
  };

  /* ---- Dökme ve sunma ---- */

  const settleAll = () => {
    settlePour();
    for (const flight of [...flights]) flight.finish();
  };

  const dumpCup = () => {
    if (phase !== 'ready') return;
    settleAll();
    phase = 'pouringOut';
    hudDirty = true;
    haptic([10, 50, 18]);
    const { vessel } = cup.userData;
    const rest = vessel.position.clone();
    const fillAtStart = state.totalFill;
    const color = new THREE.Color();
    sampleTea(evaluateTea(state).ratio, color);
    const splash = `#${color.lerp(new THREE.Color('#ffb27a'), 0.35).getHexString()}`;
    let emptied = false;
    timeline.run({
      duration: 0.95,
      ease: (k) => k,
      onUpdate: (k) => {
        const swing = Math.sin(Math.min(1, k * 1.15) * Math.PI);
        vessel.position.set(rest.x - swing * 0.1, rest.y + swing * 0.055, rest.z + swing * 0.03);
        vessel.rotation.z = swing * 1.75;
        if (k > 0.24 && k < 0.55 && fillAtStart > 0) {
          sparks.burst(vessel.localToWorld(mouth.set(-0.03, CUP_HEIGHT, 0)), splash, 2, 0.35);
        }
        if (k > 0.26 && !emptied) {
          emptied = true;
          clearCup();
        }
      },
      onComplete: () => {
        vessel.position.copy(rest);
        vessel.rotation.z = 0;
        phase = 'ready';
        hudDirty = true;
      },
    });
  };

  const serveCup = () => {
    if (phase !== 'ready') return;
    if (!customer) {
      refuse('Tezgâhta bekleyen müşteri yok');
      return;
    }
    settleAll();
    if (state.totalFill === 0) {
      refuse('Boş bardak sunulmaz');
      return;
    }
    phase = 'serving';
    hudDirty = true;
    haptic([14, 60, 24]);
    clearNotice();
    const result = evaluateTea(state);
    glide(cup, anchors.serve, {
      duration: 0.8,
      lift: 0.012,
      onComplete: () => {
        phase = 'served';
        state.isServed = true;
        firstTeaDone = true;
        onServe(result);
      },
    });
  };

  /** Bardak tabağından müşterinin ağzına kalkar, eğilir, seviyesi iner ve geri döner. */
  const sip = (mouthPosition, onComplete) => {
    if (phase !== 'served') return;
    const { vessel } = cup.userData;
    const rest = vessel.position.clone();
    const raised = cup.worldToLocal(mouthPosition.clone()).add(new THREE.Vector3(0, -CUP_HEIGHT * 0.86, 0.075));
    timeline.run({
      duration: 3,
      delay: 0.25,
      ease: (k) => k,
      onUpdate: (k) => {
        const lift = easeInOut(Math.min(1, k / 0.32)) - easeInOut(Math.max(0, (k - 0.7) / 0.3));
        const tilt = THREE.MathUtils.smoothstep(k, 0.3, 0.42) - THREE.MathUtils.smoothstep(k, 0.62, 0.74);
        vessel.position.lerpVectors(rest, raised, lift);
        vessel.rotation.x = -tilt * 0.62;
        drunk = Math.max(drunk, THREE.MathUtils.smoothstep(k, 0.38, 0.64));
      },
      onComplete: () => {
        vessel.position.copy(rest);
        vessel.rotation.x = 0;
        if (onComplete) onComplete();
      },
    });
  };

  const clearServed = (delay = 0) => {
    if (phase !== 'served') return;
    phase = 'moving';
    const served = cup;
    timeline.run({
      duration: 0.3,
      delay,
      onUpdate: (k) => served.scale.setScalar(Math.max(0.001, 1 - k)),
      onComplete: () => {
        clearCup();
        shownFill = 0;
        drunk = 0;
        state.hasCup = false;
        state.isServed = false;
        served.position.copy(served.userData.home);
        timeline.run({
          duration: 0.35,
          ease: easeOut,
          onUpdate: (k) => served.scale.setScalar(Math.max(0.001, k)),
          onComplete: () => {
            cup = null;
            phase = 'idle';
          },
        });
      },
    });
  };

  const hud = createHud({ onDump: dumpCup, onServe: serveCup });

  /* ---- Dokunuşların dağıtımı ---- */

  const pressCup = (target) => {
    if (phase === 'idle') bringCup(target);
    else if (phase === 'ready' && target === cup) {
      if (state.totalFill === 0 && state.ingredients.length === 0) returnCup();
      else refuse('Bardağı sun ya da dök');
    } else if (phase === 'ready') refuse('Tepside zaten bir bardak var');
  };

  // Bardağı uzatmanın ikinci yolu: hazır bardak varken müşteriye dokunmak
  const pressCustomer = () => {
    if (phase === 'ready' && state.totalFill > 0) serveCup();
    else if (phase === 'idle' || phase === 'ready') refuse('Önce çayı hazırla');
  };

  const input = createPointerInput(canvas, camera, hitboxes, {
    onPress(target, pointerType) {
      touchMode = pointerType !== 'mouse';
      if (touchMode) hovered = null;
      const { kind } = target.userData;
      if (kind === 'cup') pressCup(target);
      else if (kind === 'tap') startPour(target);
      else if (kind === 'jar') addIngredient(target);
      else if (kind === 'customer') pressCustomer();
      else if (kind === 'cat') {
        target.userData.poke();
        haptic([8, 30, 8, 30, 8]);
      }
    },
    onRelease(target) {
      if (target.userData.kind === 'tap') stopPour(target);
    },
    onHover(target) {
      touchMode = false;
      hovered = target;
    },
  });

  /* ---- Vurgu ve bilgi satırı ---- */

  // İlk çay sunulana kadar sıradaki adımın nesneleri hafifçe nabız gibi parlar
  const isNextStep = (kind) => !firstTeaDone && customer !== null && !suspended
    && ((phase === 'idle' && kind === 'cup') || (phase === 'ready' && state.totalFill === 0 && !pour && kind === 'tap'));

  const describe = (target) => {
    const { kind, label } = target.userData;
    if (kind === 'customer') return phase === 'ready' && state.totalFill > 0 ? `[${touchMode ? 'Dokun' : 'Tıkla'}] Çayı uzat: ${label}` : label;
    if (target === cup && phase === 'ready') return state.totalFill === 0 ? 'Bardağı yerine koy' : 'Tepsideki bardak';
    const verb = kind === 'tap' ? 'Basılı tut' : touchMode ? 'Dokun' : 'Tıkla';
    return `[${verb}] ${label}`;
  };

  const currentHint = () => {
    if (suspended) return '';
    if (messageLeft > 0) return message;
    if (hovered) return describe(hovered);
    if (firstTeaDone || !customer) return '';
    if (phase === 'idle') return 'Bir bardağa dokun, tepsiye gelsin';
    if (phase !== 'ready' || pour) return '';
    if (state.totalFill === 0) return 'DEM veya SU musluğuna basılı tut';
    return state.totalFill >= 75 ? 'Hazırsa Servis Et’e bas ya da müşteriye dokun' : '';
  };

  const valveTurn = new Map(Object.values(objects.taps).map((tap) => [tap, 0]));

  return {
    state,
    notify,
    clearServed,
    sip,
    release: () => input.releaseAll(),

    openService(target) {
      customer = target;
      hudDirty = true;
    },
    closeService() {
      customer = null;
      hudDirty = true;
    },
    setSuspended(value) {
      suspended = value;
      if (!value) return;
      hovered = null;
      clearNotice();
      input.releaseAll();
    },
    cupPosition(target) {
      return phase === 'served' ? cup.userData.vessel.getWorldPosition(target) : null;
    },

    update(dt, t) {
      timeline.update(dt);
      updatePour(dt);

      // Sıvı görünümü gerçek değerleri yumuşakça izler
      const tea = evaluateTea(state);
      const visibleFill = state.totalFill * (1 - drunk * 0.55);
      shownFill = damp(shownFill, visibleFill, visibleFill < shownFill ? 14 : 10, dt);
      if (state.totalFill > 0) shownRatio = shownFill < 1 ? tea.ratio : damp(shownRatio, tea.ratio, 6, dt);
      shownSyrup = damp(shownSyrup, state.ingredients.includes('surup') ? 1 : 0, 3, dt);
      liquid.show(shownFill, shownRatio, shownSyrup);
      if (cup) {
        stream.update(dt, t, pour !== null, surfacePoint().y);
        updatePieces(dt, t);
      }
      sparks.update(dt);

      // Bardak buharı
      const { cupSteam } = objects;
      const steamGoal = cup && phase !== 'pouringOut' ? Math.min(1, shownFill / 55) * cup.scale.x : 0;
      steamLevel = damp(steamLevel, steamGoal, 2.5, dt);
      cupSteam.visible = steamLevel > 0.02;
      cupSteam.material.uniforms.uStrength.value = steamLevel * 0.85;
      if (cup) cupSteam.position.copy(surfacePoint());

      // Musluk kolları akarken çeyrek tur döner
      for (const [tap, turn] of valveTurn) {
        const next = damp(turn, pour && pour.tap === tap ? 1 : 0, 14, dt);
        valveTurn.set(tap, next);
        tap.userData.valve.rotation.y = next * Math.PI * 0.5;
      }

      const pulse = 0.35 + Math.sin(t * 3.2) * 0.3;
      highlighter.update(dt, (root) => {
        if (input.isPressed(root) || (pour && pour.tap === root)) return 1.3;
        if (root === hovered) return 1;
        return isNextStep(root.userData.kind) ? pulse : 0;
      });

      messageLeft = Math.max(0, messageLeft - dt);
      hud.hint(currentHint());
      const wantsHud = !suspended && (phase === 'ready' || phase === 'pouringOut');
      if (wantsHud !== hudShown) {
        hudShown = wantsHud;
        hud.show(wantsHud);
      }
      if (hudDirty) {
        hudDirty = false;
        hud.render(state, added.map(({ jar }) => jar.userData.name), phase !== 'ready', customer !== null);
      }
    },
  };
}
