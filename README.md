# car_data_fetcher

`auto-data.net` uzerinden marka, model, generation, variant ve variant spec verilerini toplayan Node.js script seti.

Bu repo scrape isini asama asama yapar. Her asama kendi JSON ciktisini uretir. Uzun suren asamalarda resume/checkpoint mantigi vardir.

## Gereksinimler

- Node.js 20+
- npm

Kurulum:

```bash
npm install
```

## Veri Akisi

Genel sira su sekildedir:

1. `brands.json` uret
2. marka logolarini indir
3. `models.json` uret
4. model gorsellerini indir
5. `generations.json` uret
6. `variants.json` uret
7. `variant_specs.json` uret
8. `variants.json` verisini normalize et
9. generation gorsellerini indir

## Scriptler

### 1. Brand listesi

Komut:

```bash
npm run fetch:brands
```

Urettigi dosya:

- `brands.json`

Format:

```json
[
  {
    "id": "200",
    "name": "Abarth",
    "image": "https://www.auto-data.net/img/logos/Abarth.png",
    "url": "https://www.auto-data.net/en/abarth-brand-200"
  }
]
```

### 2. Brand logolari

Komut:

```bash
npm run download:brand-images
```

Girdi:

- `brands.json`

Cikti klasoru:

- `brands_logos/`

Kaydetme mantigi:

- dosya adi URL'deki son parcadir
- ornek: `https://www.auto-data.net/img/logos/Acura.png`
- cikti: `brands_logos/Acura.png`

Opsiyonel env:

- `BRAND_IMAGE_LIMIT=10`
- `BRAND_IMAGE_OVERWRITE=1`

### 3. Model listesi

Komut:

```bash
npm run fetch:models
```

Girdi:

- `brands.json`

Urettigi dosya:

- `models.json`

Format:

```json
[
  {
    "brandId": "200",
    "id": "2152",
    "name": "124 Spider",
    "url": "https://www.auto-data.net/en/abarth-124-spider-model-2152",
    "image": "https://www.auto-data.net/images/f49/Abarth-124-GT_thumb.jpg",
    "sop": "2016",
    "eop": "2019"
  }
]
```

### 4. Model gorselleri

Komut:

```bash
npm run download:model-images
```

Girdi:

- `models.json`

Cikti klasoru:

- `models_images/`

Davranis:

- sadece full image indirilir
- `*_thumb.*` URL'i otomatik olarak full image URL'ine cevrilir
- relative path korunur

Ornek:

- kaynak: `https://www.auto-data.net/images/f49/Abarth-124-GT_thumb.jpg`
- indirilen: `models_images/f49/Abarth-124-GT.jpg`

Opsiyonel env:

- `MODEL_IMAGE_LIMIT=10`
- `MODEL_IMAGE_OVERWRITE=1`

### 5. Generation listesi

Komut:

```bash
npm run fetch:generations
```

Girdi:

- `models.json`

Urettigi dosyalar:

- `generations.json`
- `generations.ndjson`
- `generations-progress.json`

`generations.ndjson` ara kayit dosyasidir.

`generations-progress.json` hangi modelde kalindigini tutar.

Opsiyonel env:

- `GENERATION_LIMIT=10`
- `GENERATION_RESET=1`
- `GENERATION_CHECKPOINT_INTERVAL=25`

### 6. Variant listesi

Komut:

```bash
npm run fetch:variants
```

Girdi:

- `generations.json`

Urettigi dosyalar:

- `variants.json`
- `variants.ndjson`
- `variants-progress.json`

Bu asamada `variants.json` ham scrape formatindadir. Yani bir generation icin ortak `images` array ve onun altinda `variants` listesi tutulur.

Ham format ornegi:

```json
[
  {
    "brandId": "382",
    "modelId": "3882",
    "generationId": "10939",
    "images": [
      "https://www.auto-data.net/images/f73/212-T01.jpg"
    ],
    "variants": [
      {
        "id": "55798",
        "name": "Changfeng 2.0T GDI (252 Hp) 4WD Automatic",
        "url": "https://www.auto-data.net/en/212-t01-changfeng-2.0t-gdi-252hp-4wd-automatic-55798",
        "sop": "2024",
        "eop": null
      }
    ]
  }
]
```

Opsiyonel env:

- `VARIANT_LIMIT=10`
- `VARIANT_RESET=1`
- `VARIANT_CHECKPOINT_INTERVAL=25`

### 7. Variant specs

Komut:

```bash
npm run fetch:variant-specs
```

Girdi:

- `variants.json`
- `variant-specs-request-headers.txt`

Urettigi dosyalar:

- `variant_specs.json`
- `variant_specs.ndjson`
- `variant_specs-progress.json`

Bu asama cookie/header gerektirebilir. Tarayicidan alinmis raw request header bloklarini `variant-specs-request-headers.txt` dosyasina yapistir.

Desteklenen formatlar:

```text
cookie
foo=bar; baz=qux
referer
https://www.auto-data.net/en/example
```

veya

```text
cookie: foo=bar; baz=qux
referer: https://www.auto-data.net/en/example
```

Opsiyonel env:

- `VARIANT_SPECS_LIMIT=10`
- `VARIANT_SPECS_RESET=1`
- `VARIANT_SPECS_CHECKPOINT_INTERVAL=25`
- `VARIANT_SPECS_COOKIE='...'`
- `AUTO_DATA_COOKIE='...'`

### 8. Variant verisini normalize et

Komut:

```bash
npm run normalize:variants
```

Girdi:

- `generations.json`
- `variants.json`

Yaptigi isler:

1. `variants.json` icindeki group formatini flat variant listesine cevirir
2. group icindeki `images` array'ini `generationId` eslesmesi ile `generations.json` icine tasir
3. generation icindeki eski tekil `image` alanini kaldirir
4. duplicate image URL'leri temizler
5. backup olusturur

Olusan backup dosyalari:

- `generations.backup.json`
- `variants.backup.json`

Normalize edilmis `variants.json` ornegi:

```json
[
  {
    "brandId": "382",
    "modelId": "3882",
    "generationId": "10939",
    "id": "55798",
    "name": "Changfeng 2.0T GDI (252 Hp) 4WD Automatic",
    "url": "https://www.auto-data.net/en/212-t01-changfeng-2.0t-gdi-252hp-4wd-automatic-55798",
    "sop": "2024",
    "eop": null
  }
]
```

Normalize edilmis `generations.json` ornegi:

```json
[
  {
    "brandId": "382",
    "modelId": "3882",
    "id": "10939",
    "name": "212 T01",
    "bodyType": ["SUV"],
    "url": "https://www.auto-data.net/en/212-t01-generation-10939",
    "images": [
      "https://www.auto-data.net/images/f73/212-T01_thumb.jpg",
      "https://www.auto-data.net/images/f73/212-T01.jpg"
    ],
    "sop": "2024",
    "eop": null
  }
]
```

### 9. Generation gorselleri

Komut:

```bash
npm run download:generation-images
```

Girdi:

- `generations.json`

Cikti klasoru:

- `generations_images/`

Davranis:

- bu script yalnizca normalize edilmis `generations.json` ile calisir
- her generation kaydinda dolu bir `images[]` array bekler
- `images` yoksa veya bossa isleme baslamaz ve once `npm run normalize:variants` calistirman gerektigini soyler
- relative path korunur

Ornek:

- `generations_images/f49/Abarth-124-GT_thumb.jpg`
- `generations_images/f49/Abarth-124-GT.jpg`

Opsiyonel env:

- `GENERATION_IMAGE_LIMIT=10`
- `GENERATION_IMAGE_OVERWRITE=1`

## Onerilen Calistirma Sirasi

Tam akis icin:

```bash
npm install
npm run fetch:brands
npm run download:brand-images
npm run fetch:models
npm run download:model-images
npm run fetch:generations
npm run fetch:variants
npm run fetch:variant-specs
npm run normalize:variants
npm run download:generation-images
```

## Test Icin Kismi Calistirma

Uzun suren adimlari once limit ile test etmek daha guvenlidir.

Ornekler:

```bash
GENERATION_LIMIT=5 npm run fetch:generations
VARIANT_LIMIT=5 npm run fetch:variants
VARIANT_SPECS_LIMIT=2 npm run fetch:variant-specs
MODEL_IMAGE_LIMIT=5 npm run download:model-images
GENERATION_IMAGE_LIMIT=5 npm run download:generation-images
```

## Resume ve Reset

Uzun suren adimlarda islem yarida kesilirse ayni komutu tekrar calistirarak devam edebilirsin.

Bastan baslamak icin ilgili reset env degiskenini kullan:

```bash
GENERATION_RESET=1 npm run fetch:generations
VARIANT_RESET=1 npm run fetch:variants
VARIANT_SPECS_RESET=1 npm run fetch:variant-specs
```

## Notlar

- `variants.json` scrape sonrasi ham formatta olabilir. Tuketim icin `normalize:variants` adimi tavsiye edilir.
- `variant_specs.json` icin header/cookie ihtiyaci olabilir.
- Model image downloader sadece full image indirir.
- Generation image downloader `normalize:variants` sonrasi calistirilmalidir.
- Generation image downloader thumb ve full image birlikte indirir.
- Brand logo downloader URL'deki orijinal dosya adini kullanir.