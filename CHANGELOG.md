# Changelog – City Engine

Všetky zmeny na branchi `feature/city-engine` (priečinok `3D flight simulator-city`).
Formát podľa [Keep a Changelog](https://keepachangelog.com/), najnovšie hore.
Postup a pozadie sú v [TUTORIAL_MESTO.md](TUTORIAL_MESTO.md).

---

## [0.6.0] – 2026-12-07 · Vystupovanie z auta a chôdza

### Pridané
- **F** vystúpi z auta (dverami vodiča, vľavo) a pri aute (do 4,5 m) nastúpi späť. Za jazdy nad ~10 km/h hra
  napíše „Najprv zastav“, ďaleko od auta povie, koľko metrov k nemu chýba.
- `engine/walker.js`: low-poly postava s animáciou chôdze. W/S chôdza dopredu a dozadu, A/D otáčanie, Shift beh
  (6 / 21 km/h). Nepreniká do budov, objektov parku, do zaparkovaného auta ani do áut z premávky; kráča po teréne
  aj po mostoch.
- Kamera pešo: bližšie a nižšie (4,2 m za postavou), C prepína blízko / ďaleko / zhora ako v aute.
- Autá v premávke zastavia pred chodcom rovnako ako pred autom; HUD ukazuje rýchlosť chôdze.
- P (skok k parku) najprv posadí postavu späť do auta.

### Opravené
- Odstavené auto (pri drone aj pešo) samo cúvalo: dostávalo brzdu, ktorá po zastavení funguje ako spiatočka.
  Teraz stojí na mieste, nekotúľa sa ani z kopca.

### Známe obmedzenia
- Nastúpiť sa dá len do vlastného auta, nie do áut z premávky. Do domov sa nevchádza, schody a skoky nie sú.

---

## [0.5.0] – 2026-12-07 · Premávka na cestách

### Pridané
- `engine/traffic.js`: autá jazdia po cestnej sieti z OSM (80 na počítači, 30 na mobile):
  - pravostranná premávka v pruhu (na jednosmerkách v strede), jednosmerky rešpektujú,
  - na križovatkách si vyberajú ďalšiu cestu (väčšie a rovnejšie cesty častejšie, otáčajú sa len v slepej ulici),
    zákruty prechádzajú plynulým oblúkom,
  - rýchlosť podľa typu cesty (hlavné 50 km/h, obytné ~32 km/h, obslužné ~18 km/h), pred ostrou zákrutou
    spomalia, držia odstup od auta pred sebou aj od hráča,
  - objavujú sa v kruhu 170 – 380 m okolo hráča a miznú ďaleko za ním, takže ich počet je stály,
  - dva typy (osobné auto, dodávka) v bežných farbách; všetky autá jedného typu sú jeden InstancedMesh.
- Zrážka hráča s autom: hráč sa odrazí ako od steny, zasiahnuté auto na chvíľu zastaví.
- Kláves **K** premávku vypne alebo zapne.
- `CE.RoadGraph` po novom ukladá pri každom spojení typ cesty, polovičnú šírku, jednosmerku a most.

### Známe obmedzenia
- Bez semaforov a prednosti v jazde: na križovatkách autá len spomalia a dajú prednosť autu priamo pred sebou;
  ak sa dve zaseknú, po 7 s jedno prejde.
- Autá nepredbiehajú a v noci nesvietia.

---

## [0.4.0] – 2026-12-05 · Fantázia Liptov Park a trasa do mesta

### Pridané
- **Fantázia Liptov Park** (Tehliarska / Tehelná, bývalá tehelňa ~1,9 km SZ od námestia), podľa Street View zo septembra
  2025 a leteckej fotosféry z októbra 2024 (len ako predloha, nič sa nekopíruje):
  - nová biela vstupná budova: tri podlažia s pásmi okien, širšie presklené najvyššie poschodie, presahujúca strešná doska
    a farebný nápis „fantázia“ na streche,
  - biela hala tehelne so svetlíkmi na streche, plochá biela nižšia budova pri vstupe, biely dom s červenou strechou,
  - tri vystavené lietadlá pred halou (dopravné lietadlo s motormi vzadu a pásmi bielo-modro-červenej na chvoste,
    menšie lietadlo s červeným chvostom, trup bez krídel), červené hasičské auto s dvomi cisternami, oceľová veža,
    parkovisko s namaľovanými miestami,
  - autá, lietadlá a budovy majú kolízie.
- **Trasa z parku na námestie** (2,9 km): vypočíta sa pri bake po cestách z OSM (len cesty pre autá, jednosmerky sa
  rešpektujú, hlavné cesty majú prednosť). V hre: modré šípky na ceste, čiara na minimape aj na veľkej mape (M),
  vzdialenosť do cieľa v hornom paneli a hlásenie pri príchode.
- Klávesy: **P** presunie auto k parku a zapne trasu, **N** trasu zapne alebo skryje.
- `cities/<id>/landmarks.json` (miesta, ručne robené objekty, trasy) → `data/landmarks.js`; `tools/city/landmarks.py`
  (Dijkstra nad OSM cestami), `engine/landmarks.js` (stavebnice objektov: `entrance_tower`, `skylights`, `airliner`,
  `fire_truck`, `lattice_tower`, `parking`). `--facades` po novom prepíše aj landmarks.
- `facades.json` vie prepísať aj výšku (`h`) a tvar strechy (`rf`, 0 = plochá).

### Známe obmedzenia
- Rozmery a polohy objektov v parku sú odhadnuté zo snímok (±5 m), interiér (atrakcie vnútri) sa nemodeluje.
- Vstupná budova bola na snímkach z 2025 ešte v lešení; ak sa odvtedy zmenila, stačí upraviť `landmarks.json`.
- Trasa vedie po cestách z OSM; zákazy odbočenia a dočasné uzávierky nepozná.

---

## [0.3.1] – 2026-12-05 · Fasády na uliciach okolo námestia

### Pridané
- `facades.json` má o 25 budov viac (spolu 54):
  - **Štúrova:** č. 1 – 13 na južnej strane, napr. červený dom č. 9, dom s oblúkovými oknami č. 7A; na severnej strane
    ružový dom č. 2 a zdobená vila Liptovskej knižnice.
  - **1. mája:** mätový dom č. 1B, okrový č. 1A, lososový č. 1, ružovofialový č. 3, zdobený dom č. 4 (OC Dana),
    budova ČSOB.
  - **M. Pišúta:** prvé domy od námestia (č. 1, 1A, 2, 3, 4).
  - **Tranovského:** Tolerančný evanjelický kostol (žltý s červenou strechou) a vila č. 6.
- Rovnaký postup ako pri námestí: farby odhadnuté okom zo Street View (2014, kostol a vila z používateľskej
  fotosféry z 2015), žiadne snímky sa do hry nedostali.

### Známe obmedzenia
- Na uliciach 1. mája a Štúrova sú panorámy husto vedľa seba a ulica sa zatáča, takže pri niekoľkých domoch na južnej
  strane 1. mája (č. 6, 10, 12) je priradenie farby ku konkrétnemu pôdorysu menej isté.
- Hotel Európa (Štúrova 15) a domy v druhom rade za Štúrovou ostali bez ručnej fasády; Street View tam ukazuje len
  interiéry.

---

## [0.3.0] – 2026-12-05 · Skutočné fasády na Námestí osloboditeľov

### Pridané
- `cities/liptovsky-mikulas/facades.json`: ručný popis 29 budov okolo námestia (podľa OSM ID): farba fasády, farba šambrán
  a ríms, farba prízemia, farba strechy, počet podlaží a štýl. Napríklad ružový dom č. 33, múzeum Janka Kráľa s arkádami,
  Pongrácovská kúria, modrý dom č. 14, ružový dom č. 20 so zelenou strechou, kostol sv. Mikuláša.
- Farby a podlažia som odhadol okom zo Street View (Google, snímky z 6/2014), ktorý slúžil len ako vizuálna predloha.
  Do hry sa nedostala žiadna fotka ani výrez, fasády sú stále kreslené shaderom. Severnú stranu námestia (č. 3–6)
  som videl len na rozmazanej fotosfére, tam sú farby menej isté. Priradenie farby ku konkrétnemu OSM pôdorysu môže byť pri
  úzkych domoch posunuté o jeden dom.
- Engine: fasádny shader má nové atribúty `ftrim` (farba šambrán) a `fgnd` (farba prízemia); `fl` nastaví výšku podlaží
  tak, aby počet radov okien sedel. Ručné farby sa nezmäkčujú ako farby z OSM tagov.
- `fetch_city.py --facades`: len znova aplikuje `facades.json` na hotové dlaždice (sekundy, bez lidaru a internetu).
  Plný bake ho aplikuje tiež.

### Ako pridať ďalšie budovy
1. Nájsť OSM ID budovy (napr. na openstreetmap.org → „Preskúmať prvky“ alebo v `.cache/osm-*.json`).
2. Pridať riadok do `facades.json`, napr. `"118281648": { "n": "33", "c": "#e8aaa8", "t": "#ffffff", "fl": 2 }`.
3. `/usr/bin/python3 tools/city/fetch_city.py liptovsky-mikulas --facades` a obnoviť stránku.

### Známe obmedzenia
- Mansardy s vikiermi, arkády, štíty a ornamenty sa zatiaľ kreslia len farbou, nie tvarom.

---

## [0.2.1] – 2026-12-05 · Strechy okolo dvorov a presnejšie zarovnanie budov

### Pridané
- **Strecha okolo dvora** (nový model `ring` v `tools/city/lidar.py`, kód tvaru 5): výška strechy rastie so vzdialenosťou
  od najbližšej steny (vonkajšej aj dvorovej), `rh × min(1, d / rw)`. Každé krídlo tak dostane valbovú strechu s hrebeňom
  v strede, aj okolo dvora a pri pôdorysoch v tvare L a U. Model sa skúša pre budovy s dvorom a nepravidelné pôdorysy (výplň obdĺžnika pod 80 %).
- Engine (`ringRoof` v `engine/buildings.js`): strecha sa vytrianguluje s dvorom a zjemní na ~1,2 m, každý vrchol dostane výšku podľa modelu.
- **Dvory z lidaru**: v OSM sú bloky v centre často nakreslené ako plný pôdorys. Skupina nízkych bodov (zem) vnútri budovy,
  ktorá sa nedotýka okraja, sa vyreže ako dvor (`yd` v dátach). Dvor má vnútorné fasády a na mape aj na zemi je vidieť.
- **Zarovnanie každej budovy zvlášť**: ak pôdorys po posune dlaždice ešte stojí sčasti na zemi (pod 92 % plochy nad 2 m),
  hľadá sa ďalší posun do 4 m, pri ktorom stojí na budove najviac jeho plochy. Napríklad budova OSM 118281658 tak namiesto
  plochej strechy dostala správnu sedlovú (odkvap 8,9 m, hrebeň 13 m).

### Výsledok pre Mikuláš
- 8 648 z 8 976 budov zmeraných (predtým 8 547): 4 487 plochých, 1 999 sedlových, 442 valbových, 214 ihlanových,
  1 342 pultových a 164 striech okolo dvora. Odhad z OSM ostal pri 328 budovách.
- Bake trvá ~7 minút (dorovnávanie každej budovy); `--facades` (nižšie) prepíše len fasády za pár sekúnd.

### Známe obmedzenia
- Veľké bloky so zloženou strechou (viac úrovní, rôzne výšky krídel v jednom OSM pôdoryse) ostávajú ploché v strednej výške.
  Riešením by bolo rozdeliť ich na časti (`building:part`) v OSM alebo podľa výšok z lidaru.

---

## [0.2.0] – 2026-12-05 · Skutočné budovy z lidaru a pouličné objekty

### Pridané

#### Skutočné výšky a strechy budov (`tools/city/lidar.py`)
- Nový zdroj dát: lidar ÚGKK SR z ručného exportu v ZBGIS MAPKA (Terén → Export údajov):
  **DMP 1.0** (povrch: budovy, stromy) a **DMR 5.0** (holý terén), oba po 1 m, okno 6,4 × 6,2 km, formát TIFF.
  Súbory `dmp1.tif`, `dmp1.tfw`, `dmr5.tif`, `dmr5.tfw` patria do `cities/<mesto>/data/.cache/lls/` (git ich ignoruje).
  Druhý cyklus (DMP 2.0 / DMR 6.0) pre Mikuláš ešte nie je zverejnený, preto 1. cyklus (sken 2019/20).
- Čítanie GeoTIFF bez knižníc: vlastný LZW dekodér pre dlaždicové float32 TIFF. Prvé spracovanie trvá ~90 s na súbor, potom sa číta z cache `*.f32`.
- Prevod súradníc WGS84 → S-JTSK (Krovák, EPSG:5514) priamo v Pythone. Overený na rohoch exportu (zhoda ~1 m).
  Herná projekcia → S-JTSK je kvadratická aproximácia (presnosť v centimetroch).
- **Automatické zarovnanie OSM na lidar**: pôdorysy v OSM sú voči lidaru posunuté o 2 m na západ a 5–7 m na juh.
  Nástroj posun nájde pre každú dlaždicu sám (posun, pri ktorom je vnútri pôdorysov najviac budovy) a použije ho pri meraní.
- Pre každú budovu: výška = DMP − DMR vnútri pôdorysu (bez okrajového pixelu), potom sa vyskúšajú modely striech
  (Strategy): plochá, sedlová (hrebeň pozdĺž alebo naprieč), valbová, ihlanová, pultová (4 smery).
  Každý model je „výška odkvapu + výška strechy × tvar“ v natočenom rámci pôdorysu; vyhrá ten s najmenšou robustnou chybou.
  Šikmá strecha musí byť jasne lepšia ako plochá, pultová ešte o 20 % lepšia (inak sa „hodí“ aj na polovicu sedlovej).
- Výsledok pre Mikuláš: **8 547 z 8 976 budov zmeraných** (predtým 8 148 výšok odhadnutých):
  4 542 plochých, 1 991 sedlových, 462 valbových, 227 ihlanových, 1 325 pultových striech.
  429 budov si nechalo odhad z OSM (v skene ešte neboli, alebo príliš malé).
- Do dát dlaždice pribudli polia `rs` (tvar strechy), `rh` (výška strechy), `ra` (smer hrebeňa). `h` je pri zmeraných budovách výška odkvapu.
- `fetch_city.py` lidar použije sám, keď sú súbory v `.cache/lls/`; inak ostanú odhady ako doteraz.

#### Strechy v engine (`engine/buildings.js`)
- `addMeasured()`: strecha ako „minimum rovín“ (rovnaká tabuľka `CE.ROOF_PLANES` ako v Pythone).
  Steny idú presne po streche: každá hrana sa rozdelí tam, kde ju pretína hrebeň alebo nárožie, takže štíty,
  valby aj nepravidelné pôdorysy (L, T) sú uzavreté bez medzier. Štíty majú okná ako zvyšok fasády.
- Plochy strechy: pôdorys orezaný (Sutherland–Hodgman) na oblasť každej roviny a triangulovaný.

#### Ploty, zábradlia a pouličné objekty (`engine/streetprops.js`)
- Z OSM: ploty, múry, živé ploty, oporné múry, zvodidlá, betónové zábrany, zábradlia (198 kusov).
  Idú po teréne, dajú sa do nich nabúrať (kolízna mriežka); ploty a zvodidlá majú stĺpiky.
- Z OSM bodov: lavičky (232), autobusové zastávky s prístreškom (102, zastávka nakreslená na ceste sa posunie
  na pravý okraj), kontajnery na triedený odpad (130), závory a brány (110), stojany na bicykle, smetné koše, poštové schránky,
  stĺpiky, pouličné lampy (50) a **priechody pre chodcov (389)** ako biele pruhy cez cestu.
- **Dopočítané lampy** (nie sú v OSM, v Mikuláši je zmapovaných len 50): každých ~32 m na pravej strane ulíc,
  nie bližšie ako 14 m k inej lampe, nie na ceste ani v budove. Spolu ~2 400. V noci svietia.
- Stromoradia z OSM (`natural=tree_row`) sa menia na stromy každých 8 m (stromov z OSM je teraz 3 156 namiesto 304).
- Overpass dotaz je rozšírený o tieto prvky; cache OSM má v názve hash dotazu, takže zmena dotazu stiahne dáta nanovo.

### Overené (Chrome, lokálny server)
- Bez chýb v konzole, všetkých 25 dlaždíc sa postaví (čistý čas ~2,1 s, rozložené do snímok).
- Šikmé strechy so štítmi a valbami sedia na pôdorysy, výšky zodpovedajú lidaru.
- Prechody ležia na ceste, lampy a zastávky stoja pri ceste, v noci lampy svietia.

### Známe obmedzenia
- Budovy s vnútorným dvorom (časť historického centra) majú zatiaľ plochú strechu vo zmeranej výške.
- Zložité strechy (mansardy, kombinácie viacerých hrebeňov na jednej budove) sa zjednodušia na najbližší model.
- Plotov je v OSM pre Mikuláš málo (146); vymýšľať ich nechcem. Ďalšie sa dajú doplniť priamo do OpenStreetMap a znova spustiť bake.
- Lidar je zo skenu 2019/20, novšie budovy majú výšku z odhadu.
- Farby striech sú zatiaľ z palety (nie z ortofotomapy).

### Licencie
- Zdroj produktov LLS: ÚGKK SR (CC BY 4.0), DMP 1.0 a DMR 5.0.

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
