/**
 * main.js — giriş noktası: sahneyi ve çay sistemini kurar, girdileri bağlar, oyun döngüsünü yürütür.
 */
import { createStage } from './scene.js';
import { createTeaSystem } from './teaSystem.js';

const MAX_PIXEL_RATIO = 1.5;
const MIN_PIXEL_RATIO = 0.75;
const MAX_FRAME_SECONDS = 0.05; // sekme arka plandan dönünce animasyonlar sıçramasın
const TOUCH_PARALLAX = 0.35; // parmakla basarken kamera daha az oynar

const canvas = document.getElementById('scene');
const loader = document.getElementById('loader');
const safeArea = document.getElementById('safe-area');

// style.css'teki "ekranı çevir" katmanıyla aynı koşul
const portraitPhone = window.matchMedia('(orientation: portrait) and (pointer: coarse)');

let pixelRatioCap = MAX_PIXEL_RATIO;

function applySize(stage) {
  const width = canvas.clientWidth;
  const height = canvas.clientHeight;
  if (width === 0 || height === 0) return;
  // Çentikli telefonlarda iki kenardan büyük olan boşluk, simetrik kadraj için iki yana da uygulanır
  const insets = getComputedStyle(safeArea);
  const inset = Math.max(parseFloat(insets.paddingLeft), parseFloat(insets.paddingRight));
  const safeFraction = Math.max(0.7, 1 - (2 * inset) / width);
  stage.resize(width, height, Math.min(window.devicePixelRatio, pixelRatioCap), safeFraction);
}

/** Kamera salınımı: fare her zaman, parmak yalnızca ekrandayken yön verir. */
function bindParallax(stage) {
  const follow = (event) => {
    const strength = event.pointerType === 'mouse' ? 1 : TOUCH_PARALLAX;
    stage.setPointer(
      ((event.clientX / window.innerWidth) * 2 - 1) * strength,
      (1 - (event.clientY / window.innerHeight) * 2) * strength,
    );
  };
  const rest = (event) => {
    if (event.pointerType !== 'mouse') stage.setPointer(0, 0);
  };
  window.addEventListener('pointerdown', follow);
  window.addEventListener('pointermove', follow);
  window.addEventListener('pointerup', rest);
  window.addEventListener('pointercancel', rest);
  document.documentElement.addEventListener('pointerleave', () => stage.setPointer(0, 0));
}

/** Tarayıcının kendi hareketlerini kapatır: yakınlaştırma, uzun basma menüsü, seçim, sürükleme. */
function blockBrowserGestures() {
  const block = (event) => event.preventDefault();
  for (const type of ['contextmenu', 'selectstart', 'dragstart', 'gesturestart', 'gesturechange', 'dblclick']) {
    document.addEventListener(type, block, { passive: false });
  }
  // iOS Safari, viewport ayarına rağmen iki parmakla yakınlaştırabilir
  document.addEventListener('touchmove', (event) => {
    if (event.cancelable) event.preventDefault();
  }, { passive: false });
}

/**
 * Kare hızı sürekli düşükse çözünürlüğü kademeli azaltır. Azaltmak hızlandırmadıysa sınır GPU değildir
 * (örneğin düşük güç modunun 30 kare sınırı); o zaman netliği geri verir ve ölçümü bırakır.
 */
function createQualityGuard(stage) {
  let frames = 0;
  let elapsed = 0;
  let warmup = 60;
  let finished = false;
  let before = null; // son düşürmeden önceki { average, ratio }
  return (rawDelta) => {
    if (finished || rawDelta > 0.5) return;
    if (warmup > 0) {
      warmup -= 1;
      return;
    }
    frames += 1;
    elapsed += rawDelta;
    if (frames < 90) return;
    const average = elapsed / frames;
    frames = 0;
    elapsed = 0;

    if (before && average > before.average * 0.93) {
      pixelRatioCap = before.ratio;
      finished = true;
      applySize(stage);
      return;
    }
    const current = Math.min(window.devicePixelRatio, pixelRatioCap);
    if (average <= 1 / 42 || current <= MIN_PIXEL_RATIO) return;
    before = { average, ratio: current };
    pixelRatioCap = Math.max(MIN_PIXEL_RATIO, current - 0.25);
    applySize(stage);
    warmup = 20;
  };
}

function start() {
  const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const mobile = window.matchMedia('(pointer: coarse)').matches;
  const stage = createStage(canvas, { reducedMotion, mobile });
  const tea = createTeaSystem({
    stage,
    onServe(result) {
      const extras = result.ingredients.length ? `, ${result.ingredients.length} malzemeli` : '';
      tea.notify(`Sunuldu: ${result.label}${extras}`, 2.2);
      tea.clearServed(1.5);
    },
  });

  blockBrowserGestures();
  bindParallax(stage);
  applySize(stage);

  let sizeChanged = false;
  new ResizeObserver(() => { sizeChanged = true; }).observe(canvas);
  portraitPhone.addEventListener('change', () => tea.release());
  window.addEventListener('blur', () => tea.release());
  document.addEventListener('visibilitychange', () => tea.release());

  const guardQuality = createQualityGuard(stage);
  let previous = performance.now();
  let time = 0;
  let ready = false;

  stage.renderer.setAnimationLoop(() => {
    const now = performance.now();
    const rawDelta = (now - previous) / 1000;
    previous = now;
    // Telefon dikeyken katman sahneyi örter: çizimi durdur, pili ve GPU'yu yorma
    if (ready && portraitPhone.matches) return;

    if (sizeChanged) {
      sizeChanged = false;
      applySize(stage);
    }
    const dt = Math.min(rawDelta, MAX_FRAME_SECONDS);
    time += dt;
    stage.update(dt, time);
    tea.update(dt, time);
    stage.render();
    guardQuality(rawDelta);

    if (!ready) {
      ready = true;
      loader.classList.add('is-done');
    }
  });
}

try {
  start();
} catch (error) {
  console.error(error);
  window.showFatal('3D sahne başlatılamadı', 'Tarayıcında WebGL 2 kapalı olabilir. Donanım hızlandırmayı açıp sayfayı yenile.');
}
