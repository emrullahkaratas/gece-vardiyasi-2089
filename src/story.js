/**
 * story.js — müşteriler, diyalog, sipariş değerlendirme, puanlar ve gecenin akışı.
 *
 * createStory({ stage, tea }) döndürür:
 *   state          → GameState (GDD 3.3)
 *   start()        → geceyi başlatır; üç müşteri sırayla gelir, sonunda gece kapanır
 *   receiveTea(r)  → teaSystem'in sunduğu bardağı bekleyen müşteriye iletir
 *   update(dt, t)  → her karede çağrılır
 */
import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { PALETTE, addHitbox, mergeStatic, mesh, neonMaterial } from './scene.js';
import { createTimeline } from './teaSystem.js';

/* ================================================================== */
/* 1. HİKÂYE VERİSİ                                                    */
/* ================================================================== */

/*
 * Senaryo öğeleri:
 *   'metin'                          → müşterinin repliği
 *   { narration: 'metin' }           → anlatıcı
 *   { text, choices: [...] }         → replik ve oyuncunun seçenekleri
 *   { effect: { trust, suspicion, clue, flag } }
 *   { when: (ctx) => bool, then: [...], otherwise: [...] }
 * Seçenek: { text, reply: [...], trust, suspicion, flag, needsTrust, outcome: (ctx) => senaryo }
 * ctx: { state, verdict }
 */

export const CLUES = Object.freeze({
  SEBEKE_SIFRESI: { title: 'Su deposu şifresi', value: '09-RİZE' },
});

/** Selim'i ikna etmek için gereken güven (GDD 4.3: "yüksek trustScore gerektirir"). */
const SELIM_TRUST = 4;

const INGREDIENT_NAMES = Object.freeze({ kekik: 'Kekik', karanfil: 'Karanfil' });

export const CUSTOMERS = Object.freeze([
  {
    id: 'k44',
    name: 'K-44',
    accent: '#00F0FF',
    recipe: { kind: 'koyu', minFill: 75, needs: ['kekik'], forbids: ['surup'] },
    reminder: 'Dağ rüzgârı gibi kokan, boğazı yakan sert bir şey. Sentetik değil, gerçek.',
    meet: [
      {
        text: 'Açık mısınız? Bu sokakta sıcak ışığı yanan tek dükkân sizinki.',
        choices: [
          { text: 'Üşümüş gibisin. Androidler üşür mü?', trust: 1, reply: ['Sensörlerim üşümez, usta. Ama sorduğun için teşekkür ederim. Kimse sormaz.'] },
          { text: 'Semaver sıcaksa dükkân açıktır.', reply: ['Sıcak. Bu kelimeyi sözlükten biliyorum, tenimden değil.'] },
          { text: 'Önce kimliğini göreyim.', reply: ['Seri numaram K-44. Bir adım da vardı sanırım. Onu da sildiler.'] },
        ],
      },
      'İşlemcimde silinmiş bir sektör var usta...',
      'Çocukluğumda dağ rüzgarı gibi kokan, boğazı yakan sert bir şey içtiğimi hatırlıyorum.',
      {
        text: 'Sentetik şurup değil, gerçek bir şey lazım.',
        choices: [
          { text: 'O dağ rüzgârı neye benziyordu?', reply: ['Kuru ot, taş ve güneş. Yamaçta yürürken ayağının altında ezilen bir şey.'] },
          { text: 'Anladım. Sana sert bir bardak yapayım.', reply: ['Beklerim. Beklemeyi iyi bilirim.'] },
        ],
      },
    ],
    reactions: {
      kusursuz: [
        'Hatırladım... Ben bir gazeteciydim.',
        'Vektör-9\'un su deposu şifresi: 09-RİZE.',
        { effect: { clue: 'SEBEKE_SIFRESI' } },
        {
          text: 'Bunu yazdığım gece sildiler beni. Haberi de, adımı da.',
          choices: [
            { text: 'Adın neydi?', trust: 1, reply: ['Kerem. Adım Kerem\'di. Onu bana bir bardak çay geri verdi.'] },
            { text: 'Şifreyi unutmam.', reply: ['Unutma. Bu gece birine lazım olacak.'] },
          ],
        },
      ],
      idare: [
        'Yakın... Bir yamaç gördüm, sonra görüntü bozuldu.',
        'Bir şey eksik ya da fazla. Yine de elin gerçek bir el, usta. Sağ ol.',
      ],
      hatali: [
        {
          when: ({ verdict }) => verdict.forbidden.includes('surup'),
          then: ['Bu tat... Vektör-9 kapsülü. Bunu her köşede içiriyorlar zaten.', 'Belki de gerçekten sadece bir makineyim.'],
          otherwise: ['Bu da sadece sıcak su... Belki de gerçekten sadece bir makineyim.'],
        },
      ],
    },
  },
  {
    id: 'merve',
    name: 'Merve "Gölge"',
    accent: '#FF007F',
    recipe: { kind: 'tavsan', minFill: 75, needs: ['karanfil', 'seker'], forbids: [] },
    reminder: 'Ne çok açık ne zift gibi: tam kıvamında. Biraz keskin kokulu, biraz da enerji verecek kadar tatlı.',
    meet: [
      {
        text: 'Kapıyı kapat, ışığı kıs. İki dakikam var.',
        choices: [
          { text: 'Semaverin yanı kör nokta. Orada görünmezsin.', trust: 1, reply: ['Sen bu işi daha önce yapmışsın. Eyvallah usta.'] },
          { text: 'Kimden kaçıyorsun?', reply: ['Soru sormayan çaycıyı severim.'] },
          { text: 'Dükkânıma bela getirme.', reply: ['Bela zaten sokağın başında, usta. Ben sadece önünden koşuyorum.'] },
        ],
      },
      'Peşimde iki devriye drone\'u var. Sabaha kadar uyanık kalıp bu diski Galata Kulesi vericisine çıkarmalıyım.',
      {
        text: 'Ne çok açık ne zift gibi olsun; tam kıvamında, biraz keskin kokulu, biraz da enerji verecek tatlı bir şey.',
        choices: [
          { text: 'Keskin kokulu derken?', reply: ['Dişçi koltuğu gibi. Burnundan girip zihnini açan cinsten.'] },
          { text: 'O diskte ne var?', reply: ['Bu şehrin unuttuğu her şey. Hadi usta, süre işliyor.'] },
        ],
      },
    ],
    reactions: {
      kusursuz: [
        'İşte bu! Ellerim titremeyi bıraktı.',
        {
          when: ({ state }) => state.cluesUnlocked.includes('SEBEKE_SIFRESI'),
          then: [
            {
              text: 'Eğer K-44\'ün şifresi sendeyse, bu gece bütün şehri uyandırabiliriz.',
              choices: [
                {
                  text: '09-RİZE. Su deposunun şifresi bu.', trust: 2, flag: 'sharedCode',
                  reply: ['Ciddi misin? Depoyu kapatırsak Sükûnet-X de kesilir.', 'Sabaha bu şehir ağlayacak, gülecek, kızacak. Hepsi senin çayın yüzünden.'],
                },
                { text: 'Öyle bir şifre duymadım.', reply: ['Yazık. O zaman tek kanatla uçarız.'] },
              ],
            },
          ],
          otherwise: [
            'Eğer K-44\'ün şifresi sendeyse, bu gece bütün şehri uyandırabiliriz.',
            'Sende yok demek. Olsun, diski yine de çıkarırım. Yarım uyanış, hiç uyanmamaktan iyidir.',
          ],
        },
      ],
      idare: [
        'Tam istediğim değil ama iş görür. Gözüm açıldı sayılır.',
        'Drone\'lar dönmeden çıkmam lazım. Beni görmedin.',
      ],
      hatali: ['Zamanım yoktu usta, bu beni ayık tutmaz...'],
    },
  },
  {
    id: 'selim',
    name: 'Müfettiş Selim',
    accent: '#FF2A2A',
    recipe: { kind: 'acik', minFill: 75, needs: ['limon'], forbids: ['surup', 'kekik', 'karanfil'] },
    reminder: 'Mideyi yormayacak, olabildiğince açık, hafif ekşili masum bir bardak. Baharat kokusu almayacak.',
    meet: [
      {
        text: 'İyi geceler. Vektör-9 Denetim. Ellerini tezgâhın üstünde göreyim.',
        choices: [
          { text: 'Buyurun. Yorgun görünüyorsunuz, müfettişim.', trust: 1, reply: ['Otuz altı saattir uyumadım. Bunu kayda geçirme.'] },
          { text: 'Burada sadece sıcak su var.', reply: ['Sıcak su. Semaver de süs herhâlde.'] },
          { text: 'Yasaklı yaprak arıyorsanız geç kaldınız.', suspicion: 2, reply: ['Bunu şaka sayacak kadar yorgunum. Ama not aldım.'] },
        ],
      },
      'Bu sokakta hâlâ yasaklı yaprak kaynatıldığına dair ihbar var.',
      'Kendini aklamak için bana midemi yormayacak, olabildiğince açık, hafif ekşili masum bir bardak ver.',
      {
        text: 'Bakalım ne kadar dikkatlisin.',
        choices: [
          { text: 'Hafif ekşili. Hemen hazırlıyorum.', reply: ['Baharat kokusu alırsam bu sohbet kısa sürer.'] },
          { text: 'İhbarı kim yaptı?', reply: ['Bu şehirde duvarlar konuşur, çaycı. Baharat kokusu alırsam ben de konuşurum.'] },
        ],
      },
    ],
    reactions: {
      kusursuz: ['Açık, ekşi, masum. Ya çok dürüstsün ya da çok dikkatli.'],
      idare: ['İstediğim tam bu değildi. Ama içinde suç da bulamadım.'],
      hatali: [
        {
          when: ({ verdict }) => verdict.forbidden.some((id) => id in INGREDIENT_NAMES),
          then: [
            {
              text: ({ verdict }) => `Bu koku... ${INGREDIENT_NAMES[verdict.forbidden.find((id) => id in INGREDIENT_NAMES)]}. Yasaklı listenin ilk sayfasında.`,
              choices: [
                {
                  text: 'Dedemin tarifi. Zehir değil, hatıra.',
                  outcome: ({ state }) => (state.trustScore >= 3
                    ? ['Annem de koyardı... Bunu görmedim say.']
                    : [{ effect: { suspicion: 2 } }, 'Hatıralar da listede, çaycı.']),
                },
                { text: 'Kavanozlar karışmış olmalı.', suspicion: 2, reply: ['Demek kavanozu da var. Kötü bir savunma.'] },
              ],
            },
          ],
          otherwise: [
            {
              when: ({ verdict }) => verdict.forbidden.includes('surup'),
              then: ['Kapsül şurubu. Kızımın odası da böyle kokuyor.'],
              otherwise: ['Bu istediğim bardak değil. Dikkatli olmanı söylemiştim.'],
            },
          ],
        },
      ],
    },
    after: [
      'Kızım dokuz yaşında. Günde üç kapsül içiyor. İki yıldır ağlamadı. Gülmedi de.',
      {
        text: 'Geçen gün ona annesinin fotoğrafını gösterdim. "Bu kim?" dedi.',
        choices: [
          {
            text: 'Gerçeği saklama Selim, kızın için Merve\'ye yolu aç.', trust: 1, flag: 'selimOpensWay', needsTrust: SELIM_TRUST,
            reply: ['Galata\'daki devriye benim emrimde. On dakika kör kalabilirler.', 'Çay için sağ ol usta. Uzun zamandır ilk kez bir şeyin tadı vardı.'],
          },
          {
            text: 'Ben sadece çaycıyım Müfettiş, kimseye karışmam.', flag: 'stayedPassive',
            reply: ['Öyle ya. Bu şehirde herkes sadece bir şey zaten. İyi geceler.'],
          },
        ],
      },
    ],
  },
]);

export const ENDINGS = Object.freeze({
  uyanis: {
    title: 'Uyanış',
    lines: [
      'Merve verileri Galata vericisinden yayınlıyor. Selim\'in drone\'ları on dakika boyunca hiçbir şey görmüyor.',
      'Güneş doğarken İstanbul sokaklarında yeniden gerçek çay kokusu yükseliyor.',
    ],
  },
  sessiz: {
    title: 'Sessiz Anlaşma',
    lines: [
      'Müfettiş dükkânı kapatmıyor. Şehir Vektör-9\'un kontrolünde kalıyor.',
      'Sen yine her gece saat üçte, gizlice çay demlemeye devam ediyorsun.',
    ],
  },
  muhurlu: {
    title: 'Mühürlü Kepenk',
    lines: [
      'Şafak sökmeden siber devriyeler kapıya dayanıyor. Bakır semaver soğuyor.',
      'Dükkânın camına kırmızı bir lazer mührü vuruluyor.',
    ],
  },
});

/** GDD 4.4. Güven yüksek ama şüphe tam 3 ise hiçbir koşul tutmaz; o durum Sessiz Anlaşma sayılır. */
export function resolveEnding({ trustScore, suspicionScore }) {
  if (suspicionScore >= 4) return 'muhurlu';
  if (trustScore >= 5 && suspicionScore <= 2) return 'uyanis';
  return 'sessiz';
}

const GRADE_LABELS = Object.freeze({ kusursuz: 'Kusursuz', idare: 'İdare Eder', hatali: 'Hatalı' });
const GRADE_EFFECTS = Object.freeze({ kusursuz: { trust: 2 }, idare: { trust: 1 }, hatali: { suspicion: 1 } });

/**
 * Bardağı müşterinin gizli tarifiyle karşılaştırır.
 * Kusursuz: her ölçüt tutar. İdare Eder: tek küçük kusur. Hatalı: birden çok kusur ya da ağır hata
 * (yarım bardak, yasaklı malzeme, dem istenirken yalnızca sıcak su).
 */
export function judgeTea(recipe, tea) {
  const missing = recipe.needs.filter((id) => !tea.ingredients.includes(id));
  const forbidden = tea.ingredients.filter((id) => recipe.forbids.includes(id));
  const extra = tea.ingredients.filter((id) => !recipe.needs.includes(id) && !recipe.forbids.includes(id));
  const wrongStrength = tea.kind !== recipe.kind;
  const underfilled = tea.totalFill < recipe.minFill - 0.5; // panelde %75 görünen bardak yeterli sayılır
  const onlyWater = tea.kind === 'su' && recipe.kind !== 'acik';
  const flaws = missing.length + extra.length + (wrongStrength ? 1 : 0) + (underfilled ? 1 : 0);

  let grade = 'kusursuz';
  if (tea.isHalf || forbidden.length > 0 || onlyWater || flaws > 1) grade = 'hatali';
  else if (flaws === 1) grade = 'idare';
  return { grade, missing, forbidden, extra, wrongStrength, underfilled };
}

/* ================================================================== */
/* 2. KARAKTER MODELLERİ                                               */
/* ================================================================== */

/**
 * Yatay kesitlerden low-poly gövde örer.
 * sections: [y, yarıGenişlik, yarıDerinlik, xKayma, zKayma]; squareness 2 elips, büyüdükçe köşeli.
 */
function loft(sections, { sides = 12, squareness = 2, capped = true } = {}) {
  const power = 2 / squareness;
  const ring = ([y, rx, rz, ox = 0, oz = 0]) => Array.from({ length: sides }, (_, i) => {
    const a = ((i + 0.5) / sides) * Math.PI * 2;
    const [s, c] = [Math.sin(a), Math.cos(a)];
    return new THREE.Vector3(ox + Math.sign(s) * Math.abs(s) ** power * rx, y, oz + Math.sign(c) * Math.abs(c) ** power * rz);
  });
  const rings = sections.map(ring);
  const triangles = [];
  for (let r = 1; r < rings.length; r++) {
    for (let i = 0; i < sides; i++) {
      const j = (i + 1) % sides;
      const [a, b, c, d] = [rings[r - 1][i], rings[r - 1][j], rings[r][i], rings[r][j]];
      triangles.push(a, b, c, c, b, d);
    }
  }
  if (capped) {
    const center = ([y, , , ox = 0, oz = 0]) => new THREE.Vector3(ox, y, oz);
    const [low, high] = [center(sections[0]), center(sections.at(-1))];
    for (let i = 0; i < sides; i++) {
      const j = (i + 1) % sides;
      triangles.push(low, rings[0][j], rings[0][i], high, rings.at(-1)[i], rings.at(-1)[j]);
    }
  }
  const geometry = new THREE.BufferGeometry().setFromPoints(triangles);
  geometry.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(triangles.length * 2), 2));
  geometry.computeVertexNormals();
  return geometry;
}

const matte = (color, extra = {}) => new THREE.MeshStandardMaterial({ color, roughness: 0.8, flatShading: true, ...extra });

/** Yere değen siluetin alt yarısı: bacaklar ve ayakkabılar (çoğunlukla tezgâhın arkasında kalır). */
function addLegs(group, material, shoes) {
  for (const side of [-1, 1]) {
    group.add(mesh(loft([[0.06, 0.055, 0.06], [0.5, 0.068, 0.075], [0.95, 0.09, 0.095]], { sides: 8 }), material, { position: [side * 0.09, 0, 0] }));
    group.add(mesh(new RoundedBoxGeometry(0.1, 0.075, 0.24, 1, 0.02), shoes, { position: [side * 0.09, 0.038, 0.04] }));
  }
}

const HUMAN_HEAD = [
  [0, 0.028, 0.03, 0, 0.05], [0.022, 0.05, 0.058, 0, 0.032], [0.062, 0.066, 0.08, 0, 0.014], [0.12, 0.076, 0.093],
  [0.17, 0.075, 0.093, 0, -0.004], [0.213, 0.06, 0.077, 0, -0.008], [0.238, 0.026, 0.036, 0, -0.01],
];

/**
 * İki kemikli kol: el nereye giderse dirsek ona göre bükülür.
 * Bardağı kavramak, tezgâha yaslanmak ve yürürken sallanmak aynı çözücüyü kullanır.
 */
function createArm(side, shoulder, { sleeve, cuff, hand, thickness }) {
  const upper = 0.31;
  const lower = 0.3;
  const group = new THREE.Group();
  const upperMesh = mesh(loft([[-0.02, thickness, thickness], [upper * 0.5, thickness * 0.94, thickness * 0.94], [upper + 0.02, thickness * 0.8, thickness * 0.8]], { sides: 8 }), sleeve);
  const lowerMesh = new THREE.Group();
  lowerMesh.add(mesh(loft([[-0.02, thickness * 0.8, thickness * 0.8], [lower - 0.045, thickness * 0.68, thickness * 0.68]], { sides: 8 }), sleeve));
  lowerMesh.add(mesh(loft([[lower - 0.05, thickness * 0.76, thickness * 0.76], [lower - 0.02, thickness * 0.72, thickness * 0.72]], { sides: 8 }), cuff));
  const palm = new THREE.Group();
  palm.add(mesh(new RoundedBoxGeometry(0.066, 0.07, 0.036, 1, 0.012), hand, { position: [0, 0.03, 0] }));
  palm.add(mesh(new RoundedBoxGeometry(0.062, 0.055, 0.028, 1, 0.011), hand, { position: [0, 0.075, 0.012], rotation: [0.5, 0, 0] }));
  palm.add(mesh(new THREE.CapsuleGeometry(0.0105, 0.034, 3, 6), hand, { position: [-side * 0.037, 0.04, 0.012], rotation: [0.3, 0, side * 0.55] }));
  mergeStatic(palm);
  palm.position.y = lower - 0.03;
  lowerMesh.add(palm);
  group.add(upperMesh, lowerMesh);

  const up = new THREE.Vector3(0, 1, 0);
  const pole = new THREE.Vector3(side * 0.34, -0.8, -0.5);
  const reach = new THREE.Vector3();
  const bend = new THREE.Vector3();
  const elbow = new THREE.Vector3();
  const wrist = new THREE.Vector3();
  const direction = new THREE.Vector3();
  const solve = (target) => {
    reach.subVectors(target, shoulder);
    const distance = THREE.MathUtils.clamp(reach.length(), 0.12, upper + lower - 0.004);
    reach.normalize();
    const along = (upper * upper + distance * distance - lower * lower) / (2 * distance);
    const height = Math.sqrt(Math.max(0, upper * upper - along * along));
    bend.copy(pole).addScaledVector(reach, -pole.dot(reach)).normalize();
    elbow.copy(shoulder).addScaledVector(reach, along).addScaledVector(bend, height);
    wrist.copy(shoulder).addScaledVector(reach, distance);
    upperMesh.position.copy(shoulder);
    upperMesh.quaternion.setFromUnitVectors(up, direction.subVectors(elbow, shoulder).normalize());
    lowerMesh.position.copy(elbow);
    lowerMesh.quaternion.setFromUnitVectors(up, direction.subVectors(wrist, elbow).normalize());
  };
  return { group, solve };
}

/** K-44: gri trençkotlu, şapkalı android. Yüzünde tek optik sensör ve ağız yerine ses çubukları. */
function buildK44() {
  // Tavan lambası kehribar olduğu için koyu kumaşlar maviye çekik seçildi; ekranda koyu gri ve siyah görünür
  const coat = matte('#39475c');
  const lining = matte('#222b3a', { side: THREE.DoubleSide });
  const ceramic = matte('#93a7bd', { roughness: 0.42, metalness: 0.25 });
  const steel = matte('#6d7884', { roughness: 0.35, metalness: 0.85 });
  const glass = new THREE.MeshStandardMaterial({ color: '#05080c', roughness: 0.12, metalness: 0.4 });
  const felt = matte('#1d2431');
  const brass = matte('#b08d4a', { metalness: 0.8, roughness: 0.4 });

  const body = new THREE.Group();
  body.add(mesh(loft([
    [0.28, 0.25, 0.2], [0.7, 0.215, 0.165], [1.0, 0.19, 0.14], [1.04, 0.19, 0.14], [1.2, 0.215, 0.15],
    [1.36, 0.232, 0.142], [1.44, 0.205, 0.122], [1.49, 0.1, 0.09],
  ], { sides: 14, squareness: 2.4 }), coat));
  body.add(mesh(loft([[0.985, 0.2, 0.15], [1.045, 0.2, 0.15]], { sides: 14, squareness: 2.4 }), lining));
  body.add(mesh(new RoundedBoxGeometry(0.06, 0.05, 0.02, 1, 0.006), brass, { position: [0.02, 1.015, 0.152] }));
  for (const side of [-1, 1]) {
    // Yakalar ve apoletler
    body.add(mesh(loft([[0, 0.012, 0.006], [0.1, 0.052, 0.008], [0.2, 0.03, 0.008]], { sides: 6 }), lining, {
      position: [side * 0.058, 1.225, 0.158], rotation: [-0.1, side * 0.22, -side * 0.26],
    }));
    body.add(mesh(new RoundedBoxGeometry(0.1, 0.014, 0.05, 1, 0.005), lining, { position: [side * 0.165, 1.455, 0], rotation: [0, 0, -side * 0.34] }));
    for (const y of [1.1, 1.18]) body.add(mesh(new THREE.CylinderGeometry(0.011, 0.011, 0.01, 10), brass, { position: [side * 0.06, y, 0.153], rotation: [Math.PI / 2, 0, 0] }));
  }
  // Kalkık yaka: önü açık
  body.add(mesh(new THREE.CylinderGeometry(0.125, 0.1, 0.11, 14, 1, true, 0.62, Math.PI * 2 - 1.24), lining, { position: [0, 1.51, -0.006] }));
  // Boyun kabloları
  body.add(mesh(new THREE.CylinderGeometry(0.034, 0.04, 0.13, 10), steel, { position: [0, 1.52, 0] }));
  for (const [x, z] of [[-0.042, 0.016], [0.042, 0.016], [0, 0.044]]) {
    body.add(mesh(new THREE.CylinderGeometry(0.0075, 0.0075, 0.13, 6), glass, { position: [x, 1.52, z] }));
  }
  addLegs(body, lining, glass);

  const head = new THREE.Group();
  head.add(mesh(loft([
    [0, 0.045, 0.05, 0, 0.022], [0.03, 0.064, 0.074, 0, 0.012], [0.09, 0.075, 0.088], [0.16, 0.077, 0.09], [0.2, 0.07, 0.08],
  ], { sides: 12, squareness: 2.8 }), ceramic));
  head.add(mesh(new RoundedBoxGeometry(0.118, 0.056, 0.03, 2, 0.012), glass, { position: [0, 0.122, 0.079] }));
  for (const side of [-1, 1]) {
    head.add(mesh(new THREE.CylinderGeometry(0.023, 0.026, 0.02, 14), steel, { position: [side * 0.079, 0.11, 0], rotation: [0, 0, Math.PI / 2] }));
    head.add(mesh(new THREE.BoxGeometry(0.0022, 0.07, 0.004), glass, { position: [side * 0.044, 0.05, 0.079], rotation: [0.1, 0, side * 0.1] }));
  }
  // Eski gazetecinin fötr şapkası
  const hat = new THREE.Group();
  hat.position.set(0, 0.178, -0.004);
  hat.rotation.set(0.05, 0, 0.05);
  hat.add(mesh(loft([[0, 0.142, 0.158], [0.008, 0.15, 0.166], [0.014, 0.142, 0.158]], { sides: 20 }), felt));
  hat.add(mesh(loft([[0.01, 0.088, 0.103], [0.075, 0.08, 0.096], [0.108, 0.062, 0.084], [0.1, 0.02, 0.06]], { sides: 14 }), felt));
  hat.add(mesh(loft([[0.012, 0.09, 0.105], [0.036, 0.087, 0.102]], { sides: 14 }), glass));
  head.add(hat);
  mergeStatic(head);

  const glow = neonMaterial(PALETTE.cyan, 2.2);
  const eye = new THREE.Group();
  eye.position.set(0, 0.123, 0.097);
  eye.add(mesh(new THREE.TorusGeometry(0.0195, 0.0032, 8, 24), glow, { cast: false, receive: false }));
  eye.add(mesh(new THREE.SphereGeometry(0.0105, 14, 10), glow, { scale: [1, 1, 0.5], cast: false, receive: false }));
  for (const x of [-0.041, 0.041]) eye.add(mesh(new THREE.SphereGeometry(0.0034, 8, 6), glow, { position: [x, 0, -0.002], cast: false, receive: false }));
  mergeStatic(eye);
  head.add(eye);

  const bars = [-2, -1, 0, 1, 2].map((i) => {
    const bar = mesh(new THREE.BoxGeometry(0.0052, 0.007, 0.004), glow, { position: [i * 0.0105, 0.046, 0.0855], cast: false, receive: false });
    head.add(bar);
    return bar;
  });

  const cyan = new THREE.Color(PALETTE.cyan);
  const warm = new THREE.Color('#FFB02E');
  const tint = cyan.clone();
  return {
    body, head,
    headY: 1.55,
    scale: 1.02,
    mouth: new THREE.Vector3(0, 1.6, 0.1),
    shoulder: { x: 0.205, y: 1.4 },
    arm: { sleeve: coat, cuff: lining, hand: steel, thickness: 0.056 },
    animate({ dt, t, talk, warmth }) {
      // Titreyen optik sensör; hatırlayınca maviden sıcak sarıya döner
      tint.lerp(warmth > 0 ? warm : cyan, 1 - Math.exp(-dt * 1.6));
      const flutter = Math.sin(t * 31) * Math.sin(t * 7.3) > 0.62 ? 0.55 : 1;
      glow.color.copy(tint).multiplyScalar((2 + Math.sin(t * 2.4) * 0.25) * (warmth > 0 ? 1 : flutter));
      eye.position.x = Math.sin(t * 0.7) * 0.004 + (warmth > 0 ? 0 : Math.sin(t * 37) * 0.0006);
      bars.forEach((bar, i) => {
        bar.scale.y = 0.4 + talk * Math.abs(Math.sin(t * (11 + i * 2.7) + i * 1.9)) * 3;
      });
    },
  };
}

/** Merve "Gölge": siyah deri ceket, asimetrik saç, dar magenta vizör, omzunda veri diski. */
function buildMerve() {
  const leather = matte('#1b2133', { roughness: 0.34, metalness: 0.15 });
  const seam = matte('#1a181f', { roughness: 0.4, side: THREE.DoubleSide });
  const skin = matte('#b3978a', { roughness: 0.7 });
  const lips = matte('#8d4a45');
  const hair = matte('#1d1724', { roughness: 0.5 });
  const streak = matte('#c2226e', { roughness: 0.5, emissive: '#7a0d40', emissiveIntensity: 0.6 });
  const fabric = matte('#4a5070');
  const steel = matte('#8c93a3', { metalness: 0.85, roughness: 0.3 });
  const glow = neonMaterial(PALETTE.magenta, 1.6);

  const body = new THREE.Group();
  body.add(mesh(loft([
    [0.88, 0.165, 0.125], [0.95, 0.158, 0.122], [1.12, 0.165, 0.125], [1.28, 0.188, 0.132], [1.38, 0.19, 0.12], [1.43, 0.165, 0.105], [1.475, 0.085, 0.08],
  ], { sides: 12, squareness: 2.3 }), leather));
  body.add(mesh(loft([[0.86, 0.17, 0.13], [0.905, 0.17, 0.13]], { sides: 12, squareness: 2.3 }), seam));
  body.add(mesh(new THREE.CylinderGeometry(0.105, 0.084, 0.1, 12, 1, true, 0.75, Math.PI * 2 - 1.5), seam, { position: [0, 1.49, -0.004] }));
  body.add(mesh(loft([[1.43, 0.07, 0.066, 0, 0.012], [1.475, 0.074, 0.07, 0, 0.012], [1.53, 0.056, 0.056]], { sides: 10 }), fabric));
  body.add(mesh(new THREE.CylinderGeometry(0.04, 0.044, 0.1, 10), skin, { position: [0, 1.53, 0] }));
  // Çapraz fermuar ve neon şeritler
  body.add(mesh(new THREE.BoxGeometry(0.008, 0.45, 0.008), steel, { position: [-0.026, 1.165, 0.131], rotation: [-0.03, 0, 0.13] }));
  for (const side of [-1, 1]) {
    body.add(mesh(new THREE.BoxGeometry(0.075, 0.007, 0.007), glow, { position: [side * 0.115, 1.3, 0.121], rotation: [0, side * 0.35, side * 0.22], cast: false, receive: false }));
  }
  // Omuz askısı ve veri diski çantası
  body.add(mesh(new RoundedBoxGeometry(0.03, 0.44, 0.012, 1, 0.005), seam, { position: [0.0, 1.2, 0.134], rotation: [-0.07, 0, -0.5] }));
  body.add(mesh(new RoundedBoxGeometry(0.13, 0.16, 0.06, 2, 0.014), steel, { position: [0.17, 1.02, 0.115], rotation: [0, 0.35, -0.12] }));
  body.add(mesh(new THREE.TorusGeometry(0.034, 0.005, 8, 24), glow, { position: [0.182, 1.025, 0.148], rotation: [0, 0.35, 0], cast: false, receive: false }));
  addLegs(body, seam, leather);

  const head = new THREE.Group();
  head.add(mesh(loft(HUMAN_HEAD.map(([y, rx, rz, ox, oz]) => [y, rx * 0.94, rz * 0.96, ox, oz]), { sides: 14 }), skin));
  head.add(mesh(new THREE.ConeGeometry(0.0115, 0.03, 4), skin, { position: [0, 0.088, 0.092], rotation: [-0.35, Math.PI / 4, 0] }));
  // Asimetrik küt saç: bir yanı çene hizasında, diğer yanı kısa
  head.add(mesh(loft([
    [0.06, 0.077, 0.052, 0.006, -0.046], [0.13, 0.084, 0.082, 0, -0.03], [0.185, 0.083, 0.094, 0, -0.012], [0.225, 0.067, 0.084, 0, -0.006], [0.256, 0.026, 0.036, 0, -0.01],
  ], { sides: 14 }), hair));
  head.add(mesh(loft([[-0.012, 0.014, 0.034], [0.06, 0.02, 0.05], [0.19, 0.02, 0.058]], { sides: 8 }), hair, { position: [-0.072, 0, 0.004], rotation: [0, 0, -0.05] }));
  head.add(mesh(loft([[0, 0.006, 0.012], [0.09, 0.01, 0.02], [0.19, 0.009, 0.024]], { sides: 6 }), streak, { position: [-0.084, 0.0, 0.034], rotation: [0, 0, -0.06] }));
  head.add(mesh(new RoundedBoxGeometry(0.112, 0.04, 0.03, 1, 0.012), hair, { position: [-0.012, 0.189, 0.066], rotation: [-0.5, 0, 0.14] }));
  // Vizör çerçevesi
  head.add(mesh(new THREE.CylinderGeometry(0.0905, 0.0905, 0.03, 20, 1, true, -1.25, 2.5), seam, { position: [0, 0.128, 0.0], scale: [0.88, 1, 1.02] }));
  for (const side of [-1, 1]) head.add(mesh(new RoundedBoxGeometry(0.012, 0.034, 0.05, 1, 0.004), steel, { position: [side * 0.078, 0.128, 0.012] }));
  mergeStatic(head);
  const visor = mesh(new THREE.CylinderGeometry(0.093, 0.093, 0.0135, 24, 1, true, -1.05, 2.1), glow, {
    position: [0, 0.128, 0.0], scale: [0.88, 1, 1.02], cast: false, receive: false,
  });
  const mouth = mesh(new RoundedBoxGeometry(0.03, 0.0075, 0.012, 1, 0.003), lips, { position: [0, 0.046, 0.086], cast: false });
  head.add(visor, mouth);

  const base = new THREE.Color(PALETTE.magenta);
  return {
    body, head,
    headY: 1.535,
    scale: 0.985,
    mouth: new THREE.Vector3(0, 1.585, 0.095),
    shoulder: { x: 0.168, y: 1.375 },
    arm: { sleeve: leather, cuff: seam, hand: skin, thickness: 0.047 },
    animate({ t, talk, warmth }) {
      const scan = 0.88 + Math.sin(t * 5.2) * 0.12;
      glow.color.copy(base).multiplyScalar((warmth > 0 ? 2.2 : 1.6) * scan);
      visor.scale.y = 1 + Math.sin(t * 2.1) * 0.08;
      mouth.scale.y = 1 + talk * Math.abs(Math.sin(t * 12.5)) * 1.9;
    },
    restless: 1.5, // sürekli arkasını kollar
  };
}

/** Müfettiş Selim: köşeli omuzlu siyah takım, kırmızı parlayan şirket rozeti, yorgun yüz. */
function buildSelim() {
  const suit = matte('#151b2b', { roughness: 0.62 });
  const lapel = matte('#0b0e18', { roughness: 0.4 });
  const shirt = matte('#aab6cc', { roughness: 0.7 });
  const tie = matte('#5a1218', { roughness: 0.5 });
  const skin = matte('#a88d80', { roughness: 0.72 });
  const shade = matte('#6a4c42');
  const hair = matte('#2e2b2c', { roughness: 0.55 });
  const grey = matte('#77757a');
  const white = matte('#d9d4cb', { flatShading: false, roughness: 0.4 });
  const iris = matte('#1a1210', { flatShading: false, roughness: 0.2 });
  const steel = matte('#7e8794', { metalness: 0.85, roughness: 0.3 });
  const glow = neonMaterial('#FF2A2A', 1.45);

  const body = new THREE.Group();
  body.add(mesh(loft([
    [0.8, 0.195, 0.14], [1.0, 0.178, 0.13], [1.1, 0.182, 0.132], [1.28, 0.222, 0.145], [1.4, 0.246, 0.135], [1.445, 0.236, 0.118], [1.485, 0.095, 0.085],
  ], { sides: 16, squareness: 3.3 }), suit));
  // Gömlek üçgeni, kravat ve yakalar
  body.add(mesh(loft([[0, 0.006, 0.004], [0.2, 0.058, 0.006], [0.23, 0.05, 0.006]], { sides: 6 }), shirt, { position: [0, 1.225, 0.152], rotation: [-0.09, 0, 0] }));
  body.add(mesh(loft([[-0.03, 0.004, 0.004], [0.02, 0.019, 0.005], [0.17, 0.012, 0.005], [0.195, 0.017, 0.007]], { sides: 6 }), tie, { position: [0, 1.25, 0.16], rotation: [-0.1, 0, 0] }));
  for (const side of [-1, 1]) {
    body.add(mesh(loft([[-0.03, 0.005, 0.005], [0.1, 0.034, 0.007], [0.16, 0.046, 0.007], [0.225, 0.022, 0.007]], { sides: 6 }), lapel, {
      position: [side * 0.046, 1.2, 0.161], rotation: [-0.09, side * 0.08, -side * 0.25],
    }));
    body.add(mesh(new RoundedBoxGeometry(0.044, 0.038, 0.014, 1, 0.004), shirt, { position: [side * 0.031, 1.478, 0.072], rotation: [-0.4, 0, side * 0.5] }));
  }
  body.add(mesh(new THREE.CylinderGeometry(0.052, 0.057, 0.1, 12), skin, { position: [0, 1.53, 0] }));
  // Yakadaki Vektör-9 rozeti: altıgen
  body.add(mesh(new THREE.CylinderGeometry(0.0225, 0.0225, 0.007, 6), steel, { position: [0.102, 1.335, 0.158], rotation: [Math.PI / 2 - 0.1, 0, 0] }));
  addLegs(body, lapel, iris);
  mergeStatic(body);
  const badge = mesh(new THREE.CylinderGeometry(0.0165, 0.0165, 0.009, 6), glow, { position: [0.102, 1.335, 0.16], rotation: [Math.PI / 2 - 0.1, 0, 0], cast: false, receive: false });
  body.add(badge);

  const head = new THREE.Group();
  head.add(mesh(loft([
    [0, 0.036, 0.034, 0, 0.052], [0.022, 0.057, 0.062, 0, 0.032], [0.062, 0.07, 0.082, 0, 0.014], [0.12, 0.077, 0.094],
    [0.17, 0.076, 0.094, 0, -0.004], [0.213, 0.06, 0.077, 0, -0.008], [0.238, 0.026, 0.036, 0, -0.01],
  ], { sides: 14, squareness: 2.35 }), skin));
  head.add(mesh(new THREE.ConeGeometry(0.0145, 0.042, 4), skin, { position: [0, 0.092, 0.098], rotation: [-0.3, Math.PI / 4, 0] }));
  // Geriye taranmış saç, kırlaşmış şakaklar
  head.add(mesh(loft([
    [0.075, 0.074, 0.05, 0, -0.05], [0.14, 0.083, 0.078, 0, -0.032], [0.19, 0.081, 0.092, 0, -0.018], [0.232, 0.064, 0.084, 0, -0.006], [0.262, 0.03, 0.05, 0, -0.008],
  ], { sides: 14, squareness: 2.3 }), hair));
  for (const side of [-1, 1]) {
    head.add(mesh(new RoundedBoxGeometry(0.01, 0.06, 0.036, 1, 0.004), grey, { position: [side * 0.077, 0.13, 0.014] }));
    head.add(mesh(new RoundedBoxGeometry(0.014, 0.036, 0.022, 1, 0.005), skin, { position: [side * 0.082, 0.105, -0.008] }));
    head.add(mesh(new RoundedBoxGeometry(0.04, 0.0085, 0.014, 1, 0.003), hair, { position: [side * 0.031, 0.15, 0.092], rotation: [0, side * 0.2, side * -0.16] }));
    // Göz altı yorgunluğu
    head.add(mesh(new RoundedBoxGeometry(0.03, 0.005, 0.006, 1, 0.002), shade, { position: [side * 0.031, 0.108, 0.09], rotation: [0, side * 0.2, side * 0.1] }));
  }
  head.add(mesh(new RoundedBoxGeometry(0.044, 0.009, 0.012, 1, 0.003), hair, { position: [0, 0.066, 0.096] })); // bıyık
  mergeStatic(head);

  const eyes = [-1, 1].map((side) => {
    const eye = new THREE.Group();
    eye.position.set(side * 0.031, 0.127, 0.084);
    eye.rotation.y = side * 0.2;
    eye.add(mesh(new THREE.SphereGeometry(0.0125, 14, 10), white, { scale: [1.05, 0.62, 0.6], cast: false }));
    // Sağ gözü şirket implantı: rozetle aynı kırmızı
    eye.add(mesh(new THREE.SphereGeometry(0.0062, 12, 8), side > 0 ? glow : iris, { position: [0, 0, 0.0052], scale: [1, 1, 0.6], cast: false, receive: false }));
    head.add(eye);
    return eye;
  });
  const mouth = mesh(new RoundedBoxGeometry(0.034, 0.0065, 0.01, 1, 0.002), shade, { position: [0, 0.047, 0.0925], cast: false });
  head.add(mouth);

  const base = new THREE.Color('#FF2A2A');
  return {
    body, head,
    headY: 1.55,
    scale: 1.045,
    mouth: new THREE.Vector3(0, 1.597, 0.1),
    shoulder: { x: 0.216, y: 1.395 },
    arm: { sleeve: suit, cuff: shirt, hand: skin, thickness: 0.054 },
    animate({ t, talk, warmth }) {
      const pulse = 0.8 + Math.sin(t * 2.6) * 0.2;
      glow.color.copy(base).multiplyScalar((warmth > 0 ? 0.55 : 1.45) * pulse);
      const blink = t % 4.7 < 0.13 ? 0.1 : 0.86;
      for (const eye of eyes) eye.scale.y = blink;
      mouth.scale.y = 1 + talk * Math.abs(Math.sin(t * 10.5)) * 2;
    },
    restless: 0.5,
  };
}

const BUILDERS = { k44: buildK44, merve: buildMerve, selim: buildSelim };

/** Modeli canlandırır: nefes, bakış, konuşma, yürüyüş ve bardağı kavrayan kollar. */
function createFigure(customer) {
  const parts = BUILDERS[customer.id]();
  const group = new THREE.Group();
  const upper = new THREE.Group(); // nefes ve yürüyüş salınımı bu grupta
  const { body, head, headY, shoulder, arm } = parts;
  mergeStatic(body);
  head.position.y = headY;
  upper.add(body, head);
  const arms = [-1, 1].map((side) => {
    const built = createArm(side, new THREE.Vector3(side * shoulder.x, shoulder.y, 0), arm);
    upper.add(built.group);
    return { ...built, side, hand: new THREE.Vector3(side * 0.26, 0.86, 0.05), goal: new THREE.Vector3() };
  });
  group.add(upper);
  group.scale.setScalar(parts.scale);
  group.visible = false;
  group.userData = { interactable: true, kind: 'customer', id: customer.id, label: customer.name };
  addHitbox(group, [0.66, 0.66, 0.34], [0, 1.53, 0]);

  const damp = THREE.MathUtils.damp;
  const cupWorld = new THREE.Vector3();
  let walk = 0;
  let talk = 0;
  let warmth = 0;
  let slump = 0;
  let mood = 0;

  return {
    group,
    head,
    hitbox: group.userData.hitbox,
    /** Ağzın dünya konumu: bardak buraya kalkar. */
    mouthPosition: () => group.localToWorld(parts.mouth.clone()),
    /** 1: ısındı, -1: soğudu, 0: nötr */
    setMood(value) {
      mood = value;
    },
    update(dt, t, { walking, talking, cup }) {
      walk = damp(walk, walking ? 1 : 0, 7, dt);
      talk = damp(talk, talking ? 1 : 0, 12, dt);
      warmth = damp(warmth, mood > 0 ? 1 : 0, 2, dt);
      slump = damp(slump, mood < 0 ? 1 : 0, 2, dt);
      const breath = Math.sin(t * 1.7);
      const stride = Math.sin(t * 7.2);
      const restless = parts.restless ?? 0.8;

      body.scale.set(1 + breath * 0.006, 1 + breath * 0.004, 1 + breath * 0.018);
      upper.position.y = Math.abs(stride) * 0.022 * walk + breath * 0.0025 - slump * 0.012;
      upper.rotation.set(walk * 0.05 + slump * 0.05 + talk * 0.012, stride * 0.05 * walk, Math.cos(t * 7.2) * 0.018 * walk + Math.sin(t * 0.6) * 0.008);

      const glance = Math.sin(t * 0.43 * restless) * Math.sin(t * 0.91 * restless);
      head.rotation.set(
        slump * 0.2 + Math.sin(t * 0.8) * 0.02 + talk * Math.sin(t * 5.1) * 0.035,
        glance * 0.22 * restless * (1 - talk * 0.75) * (1 - walk),
        Math.sin(t * 0.52) * 0.025 + talk * Math.sin(t * 2.9) * 0.02,
      );
      head.position.y = headY + breath * 0.002;

      for (const limb of arms) {
        const { side, goal, hand } = limb;
        if (walk > 0.35) {
          goal.set(side * 0.25, 0.87 + Math.abs(stride) * 0.02, 0.06 + stride * side * 0.17);
        } else if (cup && side > 0) {
          // Sağ el bardağı belinden kavrar
          cupWorld.copy(cup);
          group.worldToLocal(cupWorld);
          goal.set(cupWorld.x + 0.052, cupWorld.y + 0.075, cupWorld.z - 0.028);
        } else {
          // Tezgâhın kenarına yaslanan eller; konuşurken hafif jest
          goal.set(side * 0.21, 1.035 + talk * Math.max(0, Math.sin(t * 2.2 + side)) * 0.05, 0.33 + talk * Math.sin(t * 1.9 + side * 2) * 0.02);
        }
        const speed = cup && side > 0 ? 11 : 6;
        hand.set(damp(hand.x, goal.x, speed, dt), damp(hand.y, goal.y, speed, dt), damp(hand.z, goal.z, speed, dt));
        limb.solve(hand);
      }
      parts.animate({ dt, t, talk, warmth: mood > 0 ? warmth : 0 });
    },
  };
}

/* ================================================================== */
/* 3. ARAYÜZ: DİYALOG, SİPARİŞ KARTI, PUAN BİLDİRİMİ                   */
/* ================================================================== */

const TYPE_SPEED = 42; // saniyede harf
const PAUSES = { '.': 0.16, '!': 0.16, '?': 0.16, ',': 0.07, ';': 0.09, ':': 0.09 };
const TAP_GUARD = 0.18; // metni tamamlayan dokunuş, seçeneğe de basmış sayılmasın

const byId = (id) => document.getElementById(id);

function createDialogue() {
  const layer = byId('dialogue');
  const box = byId('dialogue-box');
  const nameLabel = byId('dialogue-name');
  const typed = byId('dialogue-typed');
  const rest = byId('dialogue-rest');
  const live = byId('dialogue-live');
  const list = byId('dialogue-choices');

  let line = null; // { text, shown, wait, choices, done, age, resolve }

  const paint = () => {
    const count = Math.floor(line.shown);
    typed.textContent = line.text.slice(0, count);
    rest.textContent = line.text.slice(count);
  };

  const settle = () => {
    line.shown = line.text.length;
    line.done = true;
    line.age = 0;
    paint();
    if (line.choices) list.classList.add('is-ready');
    else box.classList.add('is-waiting');
  };

  const answer = (index) => {
    const { resolve } = line;
    line = null;
    resolve(index);
  };

  const choose = (index) => {
    if (!line || !line.done || line.age < TAP_GUARD) return;
    if (!line.choices || !line.choices[index] || line.choices[index].locked) return;
    answer(index);
  };

  const advance = () => {
    if (!line) return;
    if (!line.done) settle();
    else if (!line.choices && line.age >= TAP_GUARD) answer(-1);
  };

  layer.addEventListener('pointerdown', (event) => {
    if (event.pointerType === 'mouse' && event.button !== 0) return;
    if (event.target.closest('button') && line && line.done) return;
    advance();
  });
  window.addEventListener('keydown', (event) => {
    if (!line || event.repeat) return;
    if (event.key >= '1' && event.key <= '3') choose(Number(event.key) - 1);
    else if ((event.key === 'Enter' || event.key === ' ') && !event.target.closest('#dialogue-choices')) {
      event.preventDefault();
      advance();
    }
  });

  return {
    isTyping: () => line !== null && !line.done,
    open(accent) {
      layer.style.setProperty('--accent', accent);
      layer.classList.add('is-open');
      layer.inert = false;
    },
    close() {
      layer.classList.remove('is-open');
      layer.inert = true;
    },
    /** Satırı daktiloyla yazar. Seçenek varsa seçilen sıra numarasını, yoksa -1 döndürür. */
    say({ name, text, choices = null }) {
      nameLabel.textContent = name;
      live.textContent = text;
      box.classList.toggle('is-narration', name === '');
      box.classList.toggle('has-choices', choices !== null);
      box.classList.remove('is-waiting');
      list.classList.remove('is-ready');
      list.replaceChildren(...(choices ?? []).map((choice, index) => {
        const button = document.createElement('button');
        button.type = 'button';
        button.textContent = choice.text;
        if (choice.locked) {
          button.disabled = true;
          const note = document.createElement('small');
          note.textContent = choice.locked;
          button.append(note);
        }
        button.addEventListener('click', () => choose(index));
        return button;
      }));
      return new Promise((resolve) => {
        line = { text, shown: 0, wait: 0, choices, done: false, age: 0, resolve };
        paint();
      });
    },
    update(dt) {
      if (!line) return;
      if (line.done) {
        line.age += dt;
        return;
      }
      line.wait -= dt;
      if (line.wait > 0) return;
      const before = Math.floor(line.shown);
      line.shown = Math.min(line.text.length, line.shown + dt * TYPE_SPEED);
      const after = Math.floor(line.shown);
      if (after === before) return;
      line.wait = PAUSES[line.text[after - 1]] ?? 0;
      paint();
      if (after >= line.text.length) settle();
    },
  };
}

function createOrderCard() {
  const card = byId('order-card');
  const toggle = byId('order-toggle');
  const title = byId('order-title');
  const body = byId('order-body');
  toggle.addEventListener('click', () => {
    toggle.setAttribute('aria-expanded', String(toggle.getAttribute('aria-expanded') !== 'true'));
  });
  return {
    show(customer) {
      card.style.setProperty('--accent', customer.accent);
      title.textContent = `Sipariş: ${customer.name}`;
      body.textContent = customer.reminder;
      toggle.setAttribute('aria-expanded', 'true');
      card.classList.add('is-open');
      card.inert = false;
    },
    hide() {
      card.classList.remove('is-open');
      card.inert = true;
    },
  };
}

function createScorePop() {
  const element = byId('score-pop');
  let left = 0;
  return {
    show(text, bad) {
      element.textContent = text;
      element.classList.toggle('is-bad', bad);
      element.classList.add('is-visible');
      left = 2.4;
    },
    update(dt) {
      if (left <= 0) return;
      left -= dt;
      if (left <= 0) element.classList.remove('is-visible');
    },
  };
}

/* ================================================================== */
/* 4. GECENİN AKIŞI                                                    */
/* ================================================================== */

const createGameState = () => ({
  trustScore: 0,
  suspicionScore: 0,
  cluesUnlocked: [],
  flags: [],
  correctTeas: 0,
  teas: [], // { customer, grade }
});

export function createStory({ stage, tea }) {
  const { scene, anchors, objects, hitboxes, renderer, camera } = stage;
  const state = createGameState();
  const timeline = createTimeline();
  const dialogue = createDialogue();
  const orderCard = createOrderCard();
  const scorePop = createScorePop();
  const cupWorld = new THREE.Vector3();

  // Müşterinin yüzüne vuran serin ışık: yalnızca biri tezgâhtayken yanar, boş sahnenin ışığı değişmez
  const faceLight = new THREE.SpotLight('#86AEFF', 0, 5, 0.3, 0.9, 2);
  faceLight.position.set(0.55, 1.95, 0.95);
  faceLight.target.position.set(anchors.customer.x, 1.42, anchors.customer.z);
  scene.add(faceLight, faceLight.target);

  const figures = new Map(CUSTOMERS.map((customer) => {
    const figure = createFigure(customer);
    scene.add(figure.group);
    renderer.compile(figure.group, camera, scene); // ilk görünüşte takılma olmasın
    return [customer.id, figure];
  }));

  let present = null; // sahnedeki müşteri figürü
  let walking = false;
  let deliver = null; // servis bekleyen müşterinin Promise çözücüsü

  const wait = (duration) => new Promise((resolve) => {
    timeline.run({ duration, onComplete: resolve });
  });

  /* ---- Geliş ve gidiş ---- */

  const swingDoor = (open) => new Promise((resolve) => {
    const from = objects.doorLeaf.rotation.y;
    const to = open ? -1.35 : 0;
    timeline.run({
      duration: open ? 0.7 : 0.9,
      onUpdate: (k) => { objects.doorLeaf.rotation.y = THREE.MathUtils.lerp(from, to, k); },
      onComplete: resolve,
    });
  });

  // Kapının arkasından başlar: figür eşikten geçerken görünür olur
  const route = new THREE.CatmullRomCurve3([
    new THREE.Vector3(anchors.door.x, 0, anchors.door.z - 0.95),
    new THREE.Vector3(anchors.door.x, 0, anchors.door.z),
    new THREE.Vector3(-1.35, 0, -1.4),
    anchors.customer.clone(),
  ]);
  const tangent = new THREE.Vector3();

  const walkRoute = (figure, entering) => new Promise((resolve) => {
    const { group } = figure;
    const startAngle = group.rotation.y;
    walking = true;
    timeline.run({
      duration: 3,
      ease: (k) => k * k * (3 - 2 * k) * 0.55 + k * 0.45,
      onUpdate: (k) => {
        const u = entering ? k : 1 - k;
        route.getPointAt(u, group.position);
        route.getTangentAt(u, tangent);
        const heading = Math.atan2(entering ? tangent.x : -tangent.x, entering ? tangent.z : -tangent.z);
        if (entering) {
          // Son adımlarda yüzünü oyuncuya döner
          group.rotation.y = heading * (1 - THREE.MathUtils.smoothstep(k, 0.72, 1));
        } else {
          const turn = Math.atan2(Math.sin(heading - startAngle), Math.cos(heading - startAngle));
          group.rotation.y = startAngle + turn * THREE.MathUtils.smoothstep(k, 0, 0.2);
        }
        if (k > 0.9) walking = false;
      },
      onComplete: () => {
        walking = false;
        resolve();
      },
    });
  });

  const enter = async (figure) => {
    await swingDoor(true);
    route.getPointAt(0, figure.group.position);
    figure.group.rotation.y = 0;
    figure.setMood(0);
    figure.group.visible = true;
    present = figure;
    const arrived = walkRoute(figure, true);
    await wait(1.3);
    swingDoor(false);
    await arrived;
  };

  const leave = async (figure) => {
    const gone = walkRoute(figure, false);
    await wait(1.2);
    await swingDoor(true);
    await gone;
    figure.group.visible = false;
    present = null;
    await swingDoor(false);
  };

  /* ---- Puanlar ---- */

  const applyEffect = ({ trust = 0, suspicion = 0, clue = null, flag = null }, prefix = '') => {
    state.trustScore += trust;
    state.suspicionScore += suspicion;
    if (flag && !state.flags.includes(flag)) state.flags.push(flag);
    const news = prefix ? [prefix] : [];
    if (trust) news.push(`Güven +${trust}`);
    if (suspicion) news.push(`Şüphe +${suspicion}`);
    if (clue && !state.cluesUnlocked.includes(clue)) {
      state.cluesUnlocked.push(clue);
      news.push(`İpucu: ${CLUES[clue].value}`);
    }
    if (news.length) scorePop.show(news.join(' · '), suspicion > 0);
  };

  /* ---- Senaryo oynatıcı ---- */

  const play = async (script, name, context) => {
    const resolveText = (text) => (typeof text === 'function' ? text(context) : text);
    for (const item of script) {
      if (typeof item === 'string') {
        await dialogue.say({ name, text: item });
      } else if (item.narration) {
        await dialogue.say({ name: '', text: item.narration });
      } else if (item.effect) {
        applyEffect(item.effect);
      } else if (item.when) {
        await play((item.when(context) ? item.then : item.otherwise) ?? [], name, context);
      } else {
        const options = item.choices.map((choice) => ({
          text: choice.text,
          locked: choice.needsTrust > state.trustScore ? `Güven ${choice.needsTrust} gerekir, sende ${state.trustScore}` : '',
        }));
        const picked = item.choices[await dialogue.say({ name, text: resolveText(item.text), choices: options })];
        applyEffect(picked);
        await play(picked.outcome ? picked.outcome(context) : picked.reply, name, context);
      }
    }
  };

  const talk = async (accent, scenes) => {
    tea.setSuspended(true);
    dialogue.open(accent);
    await scenes();
    dialogue.close();
    tea.setSuspended(false);
  };

  /* ---- Bir müşterinin ziyareti ---- */

  const visit = async (customer) => {
    const figure = figures.get(customer.id);
    const context = { state, verdict: null };
    await enter(figure);
    await wait(0.25);
    await talk(customer.accent, () => play(customer.meet, customer.name, context));

    // Çay hazırlama: diyalog kapalı, sipariş kartı açık
    orderCard.show(customer);
    hitboxes.push(figure.hitbox);
    const served = new Promise((resolve) => { deliver = resolve; });
    tea.openService(figure.group);
    const result = await served;
    tea.closeService();
    hitboxes.splice(hitboxes.indexOf(figure.hitbox), 1);
    orderCard.hide();

    await new Promise((resolve) => { tea.sip(figure.mouthPosition(), resolve); });
    context.verdict = judgeTea(customer.recipe, result);
    const { grade } = context.verdict;
    state.teas.push({ customer: customer.id, grade });
    if (grade === 'kusursuz') state.correctTeas += 1;
    figure.setMood(grade === 'kusursuz' ? 1 : grade === 'hatali' ? -1 : 0);
    applyEffect(GRADE_EFFECTS[grade], GRADE_LABELS[grade]);
    await wait(0.5);

    await talk(customer.accent, async () => {
      await play(customer.reactions[grade], customer.name, context);
      if (customer.after) await play(customer.after, customer.name, context);
    });
    tea.clearServed(0.2);
    await leave(figure);
  };

  /* ---- Gecenin kapanışı ---- */

  const epilogue = async () => {
    const ending = ENDINGS[resolveEnding(state)];
    const total = CUSTOMERS.length;
    await talk(PALETTE.amber, async () => {
      for (const text of ending.lines) await dialogue.say({ name: ending.title, text });
      await dialogue.say({
        name: ending.title,
        text: `Güven ${state.trustScore}, şüphe ${state.suspicionScore}, kusursuz çay ${state.correctTeas}/${total}.`,
        choices: [{ text: 'Geceyi yeniden yaşa', locked: '' }],
      });
    });
  };

  const runNights = async () => {
    for (;;) {
      Object.assign(state, createGameState());
      await wait(1.6);
      for (const customer of CUSTOMERS) {
        await visit(customer);
        await wait(0.8);
      }
      await epilogue();
    }
  };

  return {
    state,
    start() {
      runNights().catch((error) => {
        console.error(error);
        window.showFatal('Hikâye yarıda kaldı', 'Beklenmeyen bir hata oluştu. Sayfayı yenileyip geceye yeniden başla.');
      });
    },
    receiveTea(result) {
      if (!deliver) return;
      const resolve = deliver;
      deliver = null;
      resolve(result);
    },
    update(dt, t) {
      timeline.update(dt);
      dialogue.update(dt);
      scorePop.update(dt);
      faceLight.intensity = THREE.MathUtils.damp(faceLight.intensity, present ? 9 : 0, 1.8, dt);
      if (present) present.update(dt, t, { walking, talking: dialogue.isTyping(), cup: tea.cupPosition(cupWorld) });
    },
  };
}
