# Changelog – City Engine

Všetky zmeny na branchi `feature/city-engine` (priečinok `3D flight simulator-city`).
Formát podľa [Keep a Changelog](https://keepachangelog.com/), najnovšie hore.
Postup a pozadie sú v [TUTORIAL_MESTO.md](TUTORIAL_MESTO.md).

---

## [0.1.0] – 2026-12-05 · Prvé hrateľné mesto: Liptovský Mikuláš

Fázy 1–3 z tutoriálu: dáta, svet a jazda autom. Ešte bez premávky, chodcov a misií.

### Pridané

#### Dátový nástroj `tools/city/fetch_city.py`
- Jeden nástroj pre ľubovoľné mesto: `/usr/bin/python3 tools/city/fetch_city.py <mesto>`.
  Nastavenie mesta je v `cities/<mesto>/city.json` (stred, dlaždice, zdroj terénu, polomer historického centra, štart).
- **Terén** (dve stratégie, volí sa v `city.json`):
  - `dmr5`: lidar DMR 5.0 z INSPIRE WCS ÚGKK SR, prepočet z elipsoidických výšok na nadmorské podľa 3 bodov ZBGIS (medián),
  - `terrarium`: AWS Terrain Tiles (zoom 14, ~9 m) pre mestá mimo Slovenska; obsahuje vlastný dekodér PNG (bez knižníc).
  - Výstup: mriežka po 5 m (1121 × 1121 pre Mikuláš), `Uint16` s krokom 2 cm, v base64.
- **OpenStreetMap**: jedna Overpass požiadavka na celé územie (2 záložné servery, opakovanie), rozdelenie do dlaždíc 1 × 1 km:
  - budovy vrátane multipolygónov a dvorov, so štýlom (historický, panelák, moderný, priemysel, kostol, dom), výškou a typom strechy
    (výška: `height` → `building:levels` → odhad podľa štýlu, stále rovnaký pre to isté OSM ID),
  - cesty (druh, jednosmerky, mosty, tunely, vrstva, pruhy, názov, ID uzlov pre graf), koľajnice,
  - plochy pre zem (lesy, parky, lúky, voda, polia, cintoríny, námestia…) a vodné toky so šírkou,
  - stromy a semafory ako body.
- Každý dátový súbor je obyčajný skript, ktorý sa zapíše do `window.CITY_DATA`, takže engine nepotrebuje `fetch()`.
- Stiahnuté surové dáta sa ukladajú do `cities/<mesto>/data/.cache/` (git ich ignoruje). `--offline` znova spracuje cache bez internetu.
- Iba štandardná knižnica Pythonu; ak systémový Python na macOS nezvládne HTTPS, prepne na `curl`.

#### Dáta Liptovského Mikuláša (`cities/liptovsky-mikulas/`)
- 5 × 5 km (25 dlaždíc) okolo Námestia osloboditeľov, terén 560,7–746,4 m n. m.
- 8 976 budov, 4 899 ciest, 1 096 plôch, 133 vodných tokov, 304 stromov z OSM, 27 semaforov.
- Spolu 6,0 MB: `city.js` 3,8 MB (terén, plochy, toky) a 25 súborov `tile_X_Z.js` (7–260 kB).

#### Engine (`engine/`, stránka `city.html`)
Klasické skripty bez build kroku, three.js r128 z `vendor/` (offline), všetko v mennom priestore `window.CE`.

| Súbor | Čo robí |
|---|---|
| `core.js` | projekcia (zhodná s nástrojom), profil kvality mobil/desktop, priestorová mriežka úsečiek, event bus (Observer), pomocné funkcie |
| `terrain.js` | `Heightfield` (výška presne podľa trojuholníkov meshu), zem v kúskoch 1 km, plátno zeme 4096 px namaľované z OSM (slúži aj ako minimapa), šum v shaderi |
| `buildings.js` | `BuildingBuilder` (Builder): extrúzia pôdorysov s dvormi, ploché strechy, sedlové strechy pre 4-uholníky, valbové do ťažiska, steny do kolíznej mriežky; fasádny shader s oknami podľa štýlu, výkladmi na prízemí a svietiacimi oknami v noci |
| `roads.js` | `RoadBuilder`: cesty ako pásy položené na teréne, zaoblené konce na križovatkách, stredové čiary, koľajnice, mosty s rovnou palubou a bočnicami; mriežky pre názvy ulíc, najbližšiu cestu a paluby mostov; graf ciest z OSM uzlov |
| `props.js` | stromy z OSM + rozsiate v lesoch a parkoch (pevný seed, mimo ciest), listnaté a ihličnaté, `InstancedMesh` po 1 km kúskoch |
| `sky.js` | denný čas (1 deň = 24 min, `T` zrýchli), slnko s tieňmi okolo hráča, farba oblohy a hmly, nočná uniforma pre okná |
| `vehicle.js` | arkádová fyzika auta: rozklad rýchlosti dopredu/do boku, priľnavosť, ručná brzda (šmyk), svahy, 3 podkroky, kolízie radou kruhov so stenami, skoky, náklon podľa terénu; 3 typy vozidiel ako tabuľka |
| `world.js` | streaming dlaždíc (najbližšia k hráčovi ako prvá), stavba dlaždice ako generátor s rozpočtom 7 ms na snímok |
| `controls.js` | klávesnica a gamepad, kamera: blízko / ďaleko / zhora, voľný dron |
| `hud.js` | rýchlosť, názov ulice, nadmorská výška, čas, FPS, kruhová minimapa, veľká mapa |
| `main.js` | štart (`city.html?city=<mesto>`), načítanie, hlavná slučka, hmla podľa výšky kamery |

#### Ovládanie
| Akcia | Klávesy |
|---|---|
| Jazda | W A S D alebo šípky, gamepad (spúšte, ľavá páčka) |
| Ručná brzda | Medzerník |
| Kamera | C (blízko → ďaleko → zhora) |
| Dron | V; potom W A S D pohyb, šípky otáčanie, Q / E výška, Shift rýchlo |
| Mapa | M |
| Späť na cestu | R |
| Zrýchliť čas | držať T |

### Overené (Chrome, lokálny server)
- Mesto sa načíta bez chýb v konzole, 2 dlaždice pri štarte, ostatné postupne.
- Stavba všetkých 25 dlaždíc trvá spolu ~0,75 s čistého času (rozložené do snímok).
- Celé mesto: ~1,85 mil. trojuholníkov, 164 draw callov, 14 060 rozsiatych stromov.
- Auto: 0 → 66 km/h za 4 s; šmyk pri ručnej brzde 11 m/s oproti 2,7 m/s bez nej; náraz do budovy auto zastaví.
- Mosty: na palube auto ide po palube, pod mostom po teréne.
- Noc: okná sa rozsvietia, obloha stmavne.

### Známe obmedzenia
- Tunely sa nekreslia. Nízke mosty (pod ~2,5 m) môžu auto „vytiahnuť“ na palubu aj zospodu.
- Valbové strechy pri nepravidelných pôdorysoch nahrádza plochá strecha.
- Voda je zatiaľ len farba na zemi (bez hladiny a odrazov).
- Výkon na mobile a v reálnom (nie automatizovanom) prehliadači som ešte nemeral.
- Spustenie priamo zo súboru (`file://`) by malo fungovať (len `<script>` značky), ale zatiaľ nie je overené.

### Ďalšie kroky (podľa tutoriálu)
1. Premávka po grafe ciest so semaformi z OSM, A* trasy a GPS.
2. Chodci na chodníkoch, hráč pešo, nastupovanie do áut.
3. Hladina vody, lampy, lepšie strechy, tunely.
4. Herná vrstva: ciele, misie, ukladanie postupu.

### Ako spustiť
```bash
cd "/Applications/XAMPP/xamppfiles/htdocs/3D flight simulator-city"
/usr/bin/python3 -m http.server 8123
```
Potom v Chrome otvoriť http://localhost:8123/city.html (alebo cez XAMPP `http://localhost/3D%20flight%20simulator-city/city.html`).

### Ako pridať ďalšie mesto
1. Skopírovať `cities/liptovsky-mikulas/city.json` do `cities/<nove-mesto>/city.json` a zmeniť `id`, `name`, `center`, `tiles`
   (mimo Slovenska `"terrain": { "source": "terrarium" }`).
2. `/usr/bin/python3 tools/city/fetch_city.py <nove-mesto>`
3. Otvoriť `city.html?city=<nove-mesto>`.

### Licencie
- Mapové dáta © prispievatelia OpenStreetMap (ODbL), terén DMR 5.0 © ÚGKK SR (CC BY 4.0); zobrazené v hre vpravo hore.
- three.js r128 (MIT) je v `vendor/`.
