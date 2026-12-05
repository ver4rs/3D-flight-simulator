# Ako postaviť otvorený svet skutočného mesta v prehliadači

Tutoriál podľa rozboru hry **Grand Theft Bratislava (GTB)** od Brani_Dev
(https://brani-dev.itch.io/grand-theft-bratislava, verzia 0.5 z 24. 11. 2026).
Cieľ: vedieť rovnakým postupom postaviť iné mesto, napríklad Liptovský Mikuláš.

> Rozbor som robil zo zverejneného buildu hry na itch.io (štruktúra súborov, dáta, poradie načítania,
> sekcie kódu). Kód GTB sem nekopírujem. Ukážky nižšie sú vlastné a len ilustrujú princíp.
> Hra je autorova a fanúšikovská paródia: neberieme jej názov, postavy, modely ani texty, iba postup.

---

## 1. Čo GTB je v číslach

| Vec | Hodnota |
|---|---|
| Platforma | jedna HTML stránka, beží v prehliadači aj na mobile, hosting itch.io (HTML5 zip) |
| Kód | jeden `<script type="module">` s ~8 500 riadkami (~710 kB). Pôvodne viac súborov (`02_world.js`, `07_places.js`…), ktoré build spojí do jedného |
| Knižnice | **three.js 0.160** (grafika), **cannon-es 0.20** (iba ragdolly postáv), `GLTFLoader`, `BufferGeometryUtils`; všetko z CDN jsDelivr cez import map |
| Mapa | zjednotenie **dlaždíc 1 × 1 km**, dnes ~58 km² (začínalo 5 × 5 km) |
| Mierka | 1 jednotka = 1 meter, os **x = východ**, **z = juh**, `y` = výška |
| Dáta | predpečené `data/*.js` súbory (terén, dlaždice OSM, modely, zvuky, lesy, rieky, pamiatky) |
| Vývoj | podľa autora „vibe coding“ s AI (kód, grafika, zvuky, texty) + vlastné modely z Blenderu |

Hlavná myšlienka: **mesto sa negeneruje náhodne, ale z otvorených mapových dát**, a na to sa
nalepí arkádová hra (autá, chodci, polícia, misie). Všetko, čo je „bratislavské“, je buď v dátach,
alebo v malých ručne písaných tabuľkách (pamiatky, štart, výnimky).

---

## 2. Architektúra

```
index.html
├─ CSS + HTML: načítavacia obrazovka, menu, HUD, minimapa, veľká mapa, dotykové tlačidlá
├─ data/                       ← všetko vyrobené vopred skriptami (offline)
│  ├─ terrain.js    4,3 MB     výšková mriežka (Uint16, base64) z lidaru DMR 5.0 / 3.5
│  ├─ tile_X_Z.js   200–300 kB jedna 1 km dlaždica OSM (budovy, cesty, zeleň, stromy…)
│  ├─ landmarks.js  7 kB       súradnice pamiatok, semaforov, staníc, depa, hraníc mapy (area)
│  ├─ models.js     1,4 MB     modely z Blenderu (.glb v base64)
│  ├─ sounds.js     3,8 MB     nahraté zvuky (base64)
│  ├─ forest.js     26 kB      bitová maska lesov po 8 m
│  └─ rivers.js     1 kB       osi riek
└─ <script type="module">      ← engine + hra, sekcie v tomto poradí:
   CONFIG → UTILS → STORAGE → OVERPASS → TERRAIN → RENDERER → SPATIAL GRIDS → GROUND
   → MINIMAP → MATERIALS → PALETTES → TILE BUILDER → LANDMARKS → RIVERS → MODELS
   → NETWORKS (cesty, chodníky, električky) → VEHICLES → CAR PHYSICS → HUMANS → RAGDOLLS
   → PARTICLES → AUDIO → JOBS → PLACES → … obsahové moduly … → INPUT → GAME STATE
   → PLAYER → COLLISIONS → AI → BUSTED/WASTED → CAMERA/SKY/HUD → MAIN LOOP → BOOT
```

Každý obsahový modul (práce, kasíno, Pentagón, električky…) je samostatná sekcia, ktorá
sa zapojí do spoločných funkcií (`addHeat`, `showMsg`, `NET`, `player`) a do hlavnej slučky.
Na ladenie ich vystavuje na `window` (`GTB`, `GTBP`, `GTBUI`…).

**Trik s `data/*.js`:** každý dátový súbor je obyčajný skript, ktorý sa zapíše do
`window.GTB_DATA`:

```js
// data/tile_0_0.js (vygenerované)
(window.CITY_DATA = window.CITY_DATA || { tiles: {} }).tiles['0_0'] = { elements: [ /* … */ ] };
```

Takto sa dáta načítajú aj zo súboru (`file://`), kde Chrome blokuje `fetch()`. Presne toto
už robíme v `data/liptov/data.js`. Dlaždice sa dočítavajú vkladaním `<script src>` za behu.

---

## 3. Dátový pipeline (offline, raz pre každé mesto)

Toto je **najdôležitejšia časť**. Keď máš dobré dáta, engine je pre každé mesto rovnaký.

### 3.1 Vymedzenie územia

1. Zvoľ **stred** (napr. námestie) → `CENTER = { lat, lon }`.
2. Zvoľ **dlaždice 1 km**, ktoré budú hrateľné → `tools/area.json`:
   ```json
   { "tiles": [[-2,-2],[-1,-2],[0,-2],[0,-1],[0,0],[1,0]], "x0": -2500, "x1": 1500, "z0": -2500, "z1": 500 }
   ```
   Index dlaždice: `tx = floor((x + 500) / 1000)`, takže dlaždica `0_0` má stred v `CENTER`.
   Tvar mapy nemusí byť štvorec: pridávaš iba dlaždice, kde sa niečo deje (GTB pridalo Kamzík,
   Dúbravku…). Mapa sa dá rozširovať po kúskoch bez zmeny zvyšku.
3. **Projekcia:** GTB používa jednoduchú lokálnu (ekvirektangulárnu) projekciu okolo stredu:
   ```js
   const M_LAT = 110574, M_LON = 111320 * Math.cos(CENTER.lat * Math.PI / 180);
   const proj   = (lat, lon) => [(lon - CENTER.lon) * M_LON, -(lat - CENTER.lat) * M_LAT];
   const unproj = (x, z) => ({ lat: CENTER.lat - z / M_LAT, lon: CENTER.lon + x / M_LON });
   ```
   Na 10 km stačí. Náš Liptov skript používa presnejšie UTM 34N; obe cesty sú v poriadku,
   len všetky vrstvy (terén, OSM, ortofoto) musia ísť cez **tú istú** projekciu.

### 3.2 OpenStreetMap: budovy, cesty, zeleň

Jedna Overpass požiadavka na dlaždicu (bbox v poradí juh, západ, sever, východ). Toto je náš
návrh: GTB má v kóde podobnú, semafory a čerpacie stanice má upečené zvlášť v `landmarks.js`
a `building:part` dopĺňa pri pečení.

```
[out:json][timeout:120];
(
  way["building"](bbox);
  relation["building"]["type"="multipolygon"](bbox);
  way["building:part"](bbox);                        // zložitejšie budovy po častiach
  way["highway"](bbox);
  way["railway"="tram"](bbox);
  way["leisure"~"^(park|garden|pitch|playground)$"](bbox);
  way["landuse"~"^(grass|forest|meadow|cemetery|allotments|orchard)$"](bbox);
  way["natural"~"^(wood|scrub|water|sand|beach)$"](bbox);
  node["natural"="tree"](bbox);
  node["highway"="traffic_signals"](bbox);
  node["amenity"~"^(hospital|police|fuel)$"](bbox);
  way["amenity"~"^(hospital|police|fuel)$"](bbox);
);
out body geom;
```

Pečenie (Python skript, vzor je `tools/fetch_liptov_data.py`):

- Súradnice preveď na metre **už v skripte** a ulož ako ploché pole `xz: [x0,z0,x1,z1,…]`
  zaokrúhlené na 0,1 m. Ušetrí to veľa miesta aj práce v prehliadači.
- Ponechaj iba značky, ktoré hra číta (`building`, `building:levels`, `height`, `roof:shape`,
  `building:colour`, `highway`, `lanes`, `oneway`, `bridge`, `layer`, `name`, `surface`…).
- Pre každú cestu ulož aj **ID uzlov** (potrebné na graf križovatiek).
- Jeden výstup na dlaždicu: `data/tile_X_Z.js`.
- Overpass má limity: dotazy posielaj pomaly, s opakovaním a záložnými servermi
  (GTB má v kóde 3 servery a 7 pokusov). Do hry dávaj **predpečené** dáta, nie živé dotazy.
  GTB má živé sťahovanie (s cache v IndexedDB) len ako záložný režim.

### 3.3 Terén

| Krajina | Zdroj | Poznámka |
|---|---|---|
| Slovensko | **DMR 5.0 / DMR 3.5** z lidaru, ÚGKK SR (INSPIRE WCS) | to isté, čo už sťahujeme pre Liptov |
| kdekoľvek | **AWS Terrain Tiles** (Terrarium PNG, zoom 14) | výška = `R·256 + G + B/256 − 32768`; GTB to má ako záložný zdroj |

Formát v hre: mriežka `nx × nz` s krokom `res` (GTB: 5 m na desktope, 10 m na mobile),
uložená ako `Uint16` s `scale` a `off` (`výška = hodnota · scale + off`), v base64.

Úpravy terénu, ktoré GTB robí:
- **vyhladenie** (2 priechody 3 × 3), aby autá nedrncali,
- **zníženie** tak, aby najnižšie 3 % územia boli na nule,
- **ručné zárezy (`CUTS`)**: lidar je vyhladený a „zasype“ cesty v záreze pod mostom.
  Pre konkrétne miesto sa terén pozdĺž čiary prehĺbi s plynulými svahmi,
- **koryto rieky**: pozdĺž osi rieky sa terén vyreže a vloží sa vodná plocha.

Dôležité: funkcia na výšku musí presne kopírovať triangulácie meshu terénu
(rovnaká uhlopriečka v štvorci), inak autá „plávajú“ alebo sa zabárajú.

```js
// height at (x, z) on the same two triangles the ground mesh uses
sample(x, z) {
  const fx = (x - this.x0) / this.res, fz = (z - this.z0) / this.res;
  const i = Math.floor(fx), j = Math.floor(fz), u = fx - i, v = fz - j;
  const h00 = this.at(i, j), h10 = this.at(i + 1, j), h01 = this.at(i, j + 1), h11 = this.at(i + 1, j + 1);
  return u + v <= 1 ? h00 + (h10 - h00) * u + (h01 - h00) * v
                    : h11 + (h01 - h11) * (1 - u) + (h10 - h11) * (1 - v);
}
```

### 3.4 Ďalšie vrstvy

- **Lesy:** kompletné lesné multipolygóny z OSM sa upečú do bitovej masky po 8 m
  (`tools/bake_forest.py` → 26 kB). Z masky sa maľuje zem a minimapa a sadia stromy.
- **Rieky:** osi `waterway=river` pre celé územie (+300 m okraj).
- **Pamiatky a body záujmu (`landmarks.js`):** ručne vybrané súradnice: hrad, UFO, čerpacie
  stanice, semafory, stanovištia taxíkov, hasiči, depá, zaparkované autá, hranica mapy.
- **Modely (`models.js`):** dominanty z Blenderu exportované ako `.glb`, vložené ako base64.
  Pri načítaní sa materiály prevedú na jednoduchý `MeshLambertMaterial` s `flatShading`
  (low-poly vzhľad, rýchle) a materiály s menom `window` dostanú nočné svietenie.
  OSM budovy, ktoré model nahrádza, sa vynechajú zoznamom ich OSM ID (`MODEL_SKIP`).
- **Zvuky (`sounds.js`):** nahraté vzorky (štart motora, električka, dvere) v base64.
  Ostatné efekty sa syntetizujú cez Web Audio.

---

## 4. Engine krok za krokom

### 4.1 Renderer a scéna

- `WebGLRenderer` s tieňmi (`PCFSoftShadowMap`). Tieňová kamera iba ±95 m okolo hráča
  a slnko sa posúva s hráčom, takže tiene sú ostré aj vo veľkom meste.
- Hmla 300–1100 m a vzdialená rovina kamery 1700 m skryjú, že mesto ďalej nie je.
- **Profil kvality** podľa zariadenia (`matchMedia('(pointer: coarse)')` = mobil):

  | | Mobil | Desktop |
  |---|---|---|
  | chodci / autá | 34 / 26 | 70 / 46 |
  | tieňová mapa | 1024 | 2048 |
  | textúra zeme | 2048 px | 4096 px |
  | krok terénu | 10 m | 5 m |
  | pixel ratio | max 1,5 | max 2 |

### 4.2 Zem

- Mesh terénu je rozdelený na **kúsky po 200 × 200 bodov**, aby sa to, čo je mimo obrazovky,
  nekreslilo. Kúsky ďaleko od hrateľných dlaždíc sa vôbec nevytvoria.
- Farba zeme nie je ortofoto, ale **canvas namaľovaný z OSM** (parky, voda, lesy, cintoríny,
  plochy budov) a nalepený ako jedna textúra. Výhoda: žiadne licenčné problémy
  s ortofotom, jednotný kreslený štýl, malá veľkosť.
- Shader pridá jemný šum a tieňovanie svahov podľa normály (svahy sú vidno aj pod snehom).

### 4.3 Budovy

Pre každý pôdorys:

1. **Štýl** podľa značiek, plochy, počtu podlaží a vzdialenosti od centra:
   0 historický, 1 panelák, 2 kancelárie/veže, 3 priemysel a garáže, 4 kostol, 5 rodinný dom.
   (Napr. do 800 m od centra a pod 9 podlaží = historický dom.)
2. **Výška:** `height` → `building:levels` × výška podlažia štýlu → odhad podľa štýlu
   s deterministickým náhodným rozptylom podľa OSM ID (`hash(id)`), aby bol každý dom vždy rovnaký.
3. **Farba** z palety štýlu, alebo z `building:colour` (stlmená, aby ladila s paletou).
4. **Geometria:** extrúzia pôdorysu, steny dostanú UV v metroch (šírka okna × výška podlažia).
   Strecha plochá alebo šikmá podľa štýlu a `roof:shape`.
5. **Okná sú v shaderi, nie v geometrii.** Fasádny shader z UV vypočíta mriežku okien,
   rámy, prízemné výklady, náhodne rozsvietené okná v noci. Pre každý štýl iná logika
   (barokové okná s rímsami, panelákové pásy, sklenené fasády). Milióny okien za cenu
   jedného shadera.
6. **Kolízie:** každá hrana pôdorysu sa uloží ako úsečka do **priestorovej mriežky** (bunky 16 m).
7. Všetky budovy dlaždice sa zlúčia do niekoľkých veľkých geometrií (málo draw callov).

### 4.4 Cesty

- Tabuľka podľa `highway`: šírka, druh povrchu, rýchlosť
  (napr. `primary` 11 m, `residential` 7 m, `footway` 2,4 m).
- Cesta sa vykreslí ako **pás položený na teréne** (ribbon): os sa rozdelí po 6 m, v každom bode
  sa spočíta kolmica a výška terénu na ľavom aj pravom okraji. Rovnako sa kreslia
  prerušované čiary, koľajnice električiek a chodníky (s malým výškovým posunom, aby neblikali).
- **Mosty:** cesta s `bridge=yes` má vlastnú „palubu“ (výška lineárne medzi koncami), bočné
  zábradlia ako kolízne steny len v určitom výškovom pásme, aby autá pod mostom neboli zastavené.
- Vedľa ciest sa sadia lampy, stromy a značky; mriežka povrchov ciest zabezpečí, že nestoja na asfalte.

### 4.5 Siete a navigácia

- Z ciest sa postaví **graf** (`Net`): úseky, uzly podľa OSM ID, mriežka 100 m na hľadanie
  najbližšieho bodu. Samostatné siete pre autá, hlavné cesty, chodníky, električky.
- Jednosmerky z `oneway`.
- **A\*** nad grafom: GPS (fialová trasa na minimape), polícia, misie, preteky.

### 4.6 Fyzika auta (arkádová, vlastná)

Nepoužíva fyzikálny engine. V 3 podkrokoch za snímok:

1. Rýchlosť sa rozloží na **dopredu** (`vf`) a **do boku** (`vr`).
2. Plyn zvyšuje `vf` až po maximálnu rýchlosť, brzda a odpor ho znižujú, svah pridá gravitáciu.
3. Bočná rýchlosť exponenciálne klesá podľa **priľnavosti** (ručná brzda a ľad ju znížia → šmyk).
4. Zatáčanie je úmerné natočeniu kolies a rýchlosti, pri vysokej rýchlosti slabne.
5. Auto je pre kolízie **niekoľko kruhov za sebou**; každý sa vytlačí zo stien a náraz
   odrazí rýchlosť. Poškodenie ~ (rýchlosť nárazu)².
6. Výška sa ťahá za terénom; auto vzlietne iba vtedy, keď zem naozaj zmizne (skoky z rámp).

Typy vozidiel sú tabuľka parametrov (dĺžka, šírka, hmotnosť, zrýchlenie, max. rýchlosť,
priľnavosť, zatáčanie, nádrž). Tuning v garáži iba mení tieto čísla a vzhľad.

### 4.7 Ľudia, premávka, polícia

- **Postavy** sú poskladané z jednoduchých tvarov s náhodnou farbou pleti, vlasov a oblečenia.
  Po zrazení sa postava zmení na **ragdoll** v cannon-es.
- **Premávka:** autá idú po grafe, na križovatke si vyberú pokračovanie, držia odstup
  (kontrola voľného miesta vo svojom pruhu), čakajú, keď je križovatka obsadená,
  a rešpektujú **semafory** z OSM (uzly zoskupené podľa križovatky, dve striedajúce sa fázy).
  Autá vznikajú a zanikajú v okruhu okolo hráča, aby ich bolo stále rovnako veľa.
- **Polícia (hľadanosť):** „heat“ → hviezdičky. Trestný čin sa ráta, iba ak to niekto videl;
  svedkovia volajú s oneskorením. Policajti vidia hráča cez **test priamej viditeľnosti**
  (úsečka nesmie pretnúť stenu). Keď ho nevidia, prečesávajú kruh okolo posledného miesta.
  A\* sa prepočítava iba pre 2 autá za snímok (rozpočet výkonu). Počet áut podľa hviezd: 2, 3, 5, 7, 9.

### 4.8 Atmosféra

- **Čas dňa:** hodina 0–24, z nej výška slnka, farba oblohy a hmly (deň → zlatá hodina → noc),
  sila svetiel; spoločná uniforma `uNight` rozsvieti okná a lampy.
- **Sneh:** úprava existujúcich materiálov cez `onBeforeCompile` (biela na plochách hore),
  padajúci sneh = jeden `Points` mrak, ktorý sa v shaderi obtáča okolo kamery.
- **Poľadovica:** ~1 % ciest, vybrané deterministicky podľa polohy (vždy na rovnakých miestach).

### 4.9 Postupné načítanie (streaming)

1. Terén, rieky, modely, mesh zeme, pamiatky.
2. **2 dlaždice najbližšie k štartu** sa postavia hneď (počas načítavacej obrazovky).
3. Hra sa spustí a ostatné dlaždice sa dočítavajú **vždy najbližšia k hráčovi**.
4. Stavba dlaždice je **generátor** (`function*`), ktorý sa v hlavnej slučke posúva najviac
   **7 ms za snímok**. Mesto rastie bez sekania.

```js
const buildQueue = [];
function tick() {
  const t0 = performance.now();
  while (buildQueue.length && performance.now() - t0 < 7) {
    if (buildQueue[0].next().done) buildQueue.shift();
  }
  // … input, physics, AI, camera, render
}
function* buildTile(data) {
  for (const b of data.buildings) { addBuilding(b); yield; }
  for (const w of data.ways) { addWay(w); yield; }
  mergeAndAddToScene();
}
```

### 4.10 Hlavná slučka

`requestAnimationFrame` → `dt` orezané na 50 ms → stavba dlaždíc (7 ms) → vstup
(klávesnica, gamepad, dotyk) → hráč → polícia → premávka → kolízie → misie a obsah →
kamera, obloha, HUD, minimapa → render. Pauza zastaví celú simuláciu.

---

## 5. Herná vrstva (to, čo robí z mapy hru)

| Systém | Ako je spravený |
|---|---|
| Režimy hráča | chôdza, auto, bicykel/kolobežka, ragdoll, mŕtvy; `F` nastúpiť/vystúpiť |
| Práce | taxík, kamión, polícia, záchranka, hasiči: vozidlo čaká na stanovišti (z `landmarks`), marker v svete, GPS, odmena |
| Obsah | každá aktivita je vlastný modul (kasíno, plávanie, lanovka, trhy…) so vstupom „E – …“ na mieste |
| Peniaze a postup | peniaze, prenajaté byty = uloženie, garáže s autami, štatistiky v `localStorage` |
| Jazyk | zoznam dvojíc `[anglicky, slovensky]`, funkcia `tr()` |
| Ovládanie | klávesnica a myš, gamepad (štandardné mapovanie), dotykové tlačidlá na mobile |
| Komunita | hlasovanie o ďalšej funkcii (Cloudflare Worker + D1, jeden hlas na IP), patch notes v menu |

Zaujímavý detail: nápady sú očíslované (`[01]` … `[38]`) a každý má vlastnú sekciu kódu.
Backlog sa dá takto priamo prenášať do kódu po jednom.

---

## 6. Výkon: čo GTB robí, aby to išlo aj na mobile

1. Predpečené dáta namiesto spracovania v prehliadači (projekcia, filtrovanie značiek).
2. Zlúčené geometrie a vertex farby namiesto mnohých materiálov.
3. Okná a detaily fasád v shaderi.
4. Opakujúce sa objekty (stromy, lampy) ako `InstancedMesh`.
5. Priestorové mriežky pre steny, cesty, názvy ulíc (žiadne prechádzanie všetkého).
6. Rozpočty za snímok (7 ms stavby, 2 výpočty trás).
7. Tiene iba okolo hráča, hmla a krátky dohľad.
8. Profil kvality podľa zariadenia.

---

## 7. Postup: nové mesto krok za krokom

### Fáza 0: Rozhodnutia (1 deň)
- [ ] Mesto, stred, hrateľné dlaždice (začni s 3 × 3 km, rozširuj neskôr).
- [ ] Žáner: voľná jazda / misie / let (náš Tilt Pilot) / turistický sprievodca.
- [ ] Štýl: low-poly s farbami z OSM (bez licenčných problémov) alebo ortofoto.

### Fáza 1: Dáta (2–3 dni)
- [ ] `tools/area.json` s dlaždicami.
- [ ] Skript `tools/fetch_city.py <mesto>`: OSM po dlaždiciach → `data/<mesto>/tile_X_Z.js`.
      Základ máme v `tools/fetch_liptov_data.py` (Overpass s fallbackom na `curl`, projekcia,
      odhad výšok podľa typu budovy).
- [ ] Terén: DMR 5.0 (Slovensko) alebo Terrarium (inde) → `terrain.js`.
- [ ] Lesy a rieky → `forest.js`, `rivers.js`.
- [ ] Kontrola: výšky budov, mosty, rieka, zladenie vrstiev (prekryť tieňovaný reliéf a OSM).

### Fáza 2: Svet bez hry (1 týždeň)
- [ ] Renderer, kamera, obloha, hmla, profil kvality.
- [ ] Mesh zeme + canvas s farbami z OSM.
- [ ] Budovy (štýly, výšky, fasádny shader), cesty (pásy na teréne), mosty, voda.
- [ ] Streaming dlaždíc s generátorom a 7 ms rozpočtom.
- [ ] Voľná kamera / let nad mestom na kontrolu (to už máme v `tilt_pilot_liptov.html`).

### Fáza 3: Pohyb (1 týždeň)
- [ ] Chôdza hráča, kolízie so stenami (mriežka úsečiek).
- [ ] Arkádové auto (rozklad rýchlosti, priľnavosť, ručná brzda, kolízne kruhy).
- [ ] Kamera za autom, minimapa, veľká mapa, názov ulice v HUD.

### Fáza 4: Život v meste (1–2 týždne)
- [ ] Graf ciest, A\*, GPS.
- [ ] Premávka (odstupy, križovatky, semafory z OSM), chodci na chodníkoch.
- [ ] Deň a noc, svietiace okná, počasie.

### Fáza 5: Hra (priebežne)
- [ ] Ciele a odmeny (misie, preteky, zbieranie predmetov).
- [ ] Postup a ukladanie.
- [ ] Miestne dominanty z Blenderu (`models.js`) a nahradenie ich OSM budov.
- [ ] Miestne vtipy a aktivity: to je to, čo robí hru „naším mestom“.

### Čo je pre mesto špecifické (a treba zmeniť)

| Vec | Kde |
|---|---|
| `CENTER`, dlaždice, hranice | `CONFIG`, `tools/area.json` |
| miesto štartu | `BOOT` (`SPAWN`) |
| pamiatky, stanovištia, depá | `landmarks.js` |
| modely dominánt a ID nahradených budov | `models.js`, `MODEL_SKIP` |
| zárezy terénu, špeciálne mosty | `CUTS`, mostové funkcie |
| palety farieb a pravidlá štýlov (napr. polomer historického centra) | `PALETTES / RULES` |
| texty, názvy miest, misie | obsahové moduly a preklady |

Všetko ostatné (renderer, terén, budovy, cesty, fyzika, AI, streaming) sa dá prebrať bez zmeny.
Preto sa oplatí od začiatku držať **engine oddelene od dát mesta**: jeden kód, viac priečinkov
`data/<mesto>/` a voľba mesta v URL (`?city=liptov`).

---

## 8. Ako to súvisí s naším projektom

| Máme | V GTB zodpovedá |
|---|---|
| `tools/fetch_liptov_data.py` (ZBGIS, DMR 5.0, OSM) | dátový pipeline (kap. 3) |
| `data/liptov/data.js` cez `<script>` | trik `window.GTB_DATA` |
| `tilt_pilot_liptov.html`: terén s ortofotom, vytiahnuté budovy | fázy 1–2 |
| three.js r128 lokálne | GTB používa 0.160 z CDN (moduly, import map) |

Čo nám chýba na úroveň GTB: dlaždice a streaming (dnes jeden 9,8 MB súbor), štýly budov
a fasádny shader, cesty ako geometria, kolízie, graf ciest, vozidlá, AI.
Najrýchlejšia cesta: rozdeliť Liptov na 1 km dlaždice, pridať do skriptu cesty a zeleň
z OSM a postupne ísť fázami 2–4.

---

## 9. Licencie a právne veci

- **OpenStreetMap (ODbL):** v hre uviesť „© prispievatelia OpenStreetMap“. Upečené dáta sú
  odvodená databáza, ktorá zostáva pod ODbL.
- **DMR 5.0 / 3.5, ÚGKK SR (CC BY 4.0):** uviesť zdroj.
- **Ortofoto ZBGIS:** pred zverejnením overiť podmienky (pozri `ANALYZA.md`). GTB ortofoto
  nepoužíva vôbec, zem maľuje z OSM.
- **Overpass API:** je to zdieľaná služba. Sťahovať raz, offline, s odstupmi, nie z hry
  u každého hráča.
- **Názov a obsah:** vlastný názov a vlastný štýl. Žiadne logá, postavy ani názvy cudzích hier.
  Skutočné firmy a ľudí v hre nepoužívať (GTB má všetko vymyslené a uvádza to).
- **Rádio:** živé streamy cudzích staníc sú právne citlivé; radšej vlastná hudba alebo bez nej.

---

## 10. Ako GTB vzniklo (podľa autora)

- Prvý „vibe coded“ projekt: kód, grafika, zvuky a texty s pomocou AI.
- Iterácie po malých verziách (0.4 → 0.42 → 0.5) s patch notes priamo v hre.
- Mapa rástla postupne: 25 km² → 55 km² → 58 km², vždy pridaním dlaždíc a aktivít v nových štvrtiach.
- Hráči hlasujú o ďalšej funkcii priamo v hre.

Pre nás: rovnaký prístup funguje, ak má AI jasné moduly a malé úlohy
(„pridaj semafory z OSM uzlov `highway=traffic_signals`, dve fázy na križovatku“),
a ak dátový pipeline aj engine zostanú oddelené od obsahu konkrétneho mesta.
