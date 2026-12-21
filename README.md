# Gece Vardiyası: 2089 Çay Ocağı

2089 İstanbul'unda, Balat'taki gizli bir çay ocağında geçen 3D hikâye oyunu. Three.js ile yazıldı, yatay telefon ekranı önceliklidir. Modeller ve dokular kodla üretilir.

## Çalıştırma

```bash
python3 -m http.server 8000
```

Bilgisayarda `http://localhost:8000`, aynı Wi-Fi'deki telefonda `http://<bilgisayarın IP adresi>:8000` adresini aç. Three.js CDN'den yüklendiği için internet gerekir.

## Dosyalar

| Dosya | Görevi |
|---|---|
| `index.html` | Sayfa, Three.js importmap, arayüz öğeleri |
| `style.css` | Arayüz stilleri, dikey ekran uyarısı |
| `src/main.js` | Oyun döngüsü, ekran boyutu, modüllerin bağlanması |
| `src/scene.js` | 3D sahne, ışık, kamera, yağmur, buhar |
| `src/teaSystem.js` | Dokunma, dolum, malzemeler, bardak paneli |
| `src/story.js` | Müşteriler, diyaloglar, sipariş değerlendirme, puanlar, finaller |

## Durum

- [x] Faz 1: Sahne ve atmosfer
- [x] Faz 2: Mobil altyapı ve çay hazırlama
- [x] Faz 3: Müşteriler, diyalog ve hikâye
- [ ] Faz 4: Ses ve görsel cila
- [ ] Faz 5: Başlangıç ekranı, defter ve finaller
- [ ] Faz 6: Optimizasyon ve son kontroller
