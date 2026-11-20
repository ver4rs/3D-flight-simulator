# Tilt Pilot – analýza kódu

Zdroj: Aditya Invents (https://www.adityainvents.in/project/73).
Analyzované súbory: `tilt_pilot.html` (hra) a `tilt_pilot_controller.ino.rtf` (firmvér ESP32).

> **Upozornenie:** oba súbory sú uložené cez TextEdit, takže to nie sú priamo spustiteľné zdrojáky.
> `tilt_pilot.html` je dokument z „Cocoa HTML Writer“, v ktorom je kód hry HTML-escapovaný
> v odstavcoch `<p class="p1">`. Firmvér je RTF dokument. Podrobnosti sú v časti 6.

---

## 1. Formát dát z ESP32

Sériová linka **115200 baud**, textové riadky ukončené `\n` (`Serial.println` / `printf`):

| Riadok | Kedy | Význam |
|---|---|---|
| `T,<roll>,<pitch>` | každých 10 ms (**100 Hz**) | uhly v **stupňoch**, formát `%.2f`, napr. `T,-12.34,5.67` |
| `BTN` | stlačenie tlačidla BOOT (GPIO 0) | iba hrana stlačenia, debounce 40 ms |
| `READY` | po nájdení a kalibrácii senzora | hra si pri ďalších dátach znova nastaví nulu |
| `ERR,<správa>` | senzor nenájdený alebo odpojený | opakuje sa raz za sekundu, kým sa senzor nenájde |

Ako firmvér počíta uhly:
- MPU6050 na adrese 0x68 alebo 0x69, I²C 400 kHz, SDA 21, SCL 22.
- Gyroskop ±500 °/s (65,5 LSB/°/s), akcelerometer ±2 g, DLPF ~44 Hz, interne 200 Hz.
- Pri štarte sa ~0,8 s (400 vzoriek) meria odchýlka (bias) gyroskopu. Doska musí byť v pokoji.
- Uhly z akcelerometra:
  - `roll = atan2(ay, az)` → rozsah ±180°
  - `pitch = atan2(-ax, √(ay²+az²))` → rozsah ±90°
- Komplementárny filter: `uhol = 0,98·(uhol + gyro·dt) + 0,02·akcel_uhol`.
  - roll sa integruje z gyro X, pitch z gyro Y.
- Ak čítanie zlyhá viac ako 20-krát po sebe, senzor sa považuje za stratený a firmvér prejde do režimu opakovaných pokusov.
- Teplota a os Z gyroskopu (yaw) sa nepoužívajú.

## 2. Príjem a spracovanie v hre

**Príjem dát:** Web Serial API (`navigator.serial`).
- `connect()` otvorí port na 115200 a nastaví `DTR` a `RTS` na `false`, aby sa ESP32 nereštartovalo ani neprešlo do bootloadera.
- `readLoop()` dekóduje bajty na text a delí ho na riadky.
- `onLine()` spracuje každý riadok: `T,` zapíše `sensor.roll/pitch` a čas prijatia, `BTN` zavolá `onAction(true)`, `READY` nastaví potrebu re-centra, `ERR` zobrazí toast.
- Senzor sa považuje za „živý“ (`sensorLive()`), ak je port pripojený a posledný paket prišiel pred menej ako 400 ms. Inak hra prepne na klávesnicu.

**Mapovanie na ovládanie lietadla** (`sensorInput()` → `input.roll/pitch` v rozsahu −1…1):
1. Odčíta sa nula z re-centra (`zeroRoll`, `zeroPitch`).
2. `cfg.swap` (predvolene **true**) prehodí osi roll a pitch.
   - Autor má MPU6050 na breadboarde otočený o 90°.
   - Os, ktorú firmvér posiela ako „pitch“, teda v hre zatáča.
3. `cfg.invRoll` a `cfg.invPitch` otočia smer osi.
4. **Mŕtva zóna 1,5°:** menšie hodnoty sú 0 a väčšie sa posunú o 1,5° bližšie k nule.
5. Hodnota sa vydelí `cfg.range` (predvolene **35°** = plná výchylka, nastaviteľné 15–60°) a oreže na ±1.

**Fyzika letu** (`updateFlight()`):
- **Roll → náklon a zatáčanie**
  - Náklon sa blíži k `input.roll · MAX_BANK` (1,1 rad, ~63°), vyhladenie `dt·5,5`.
  - Zatáčanie je úmerné náklonu: `yaw -= bank/MAX_BANK · TURN_RATE(1,9) · cfg.speed · dt`.
- **Pitch → stúpanie a klesanie**
  - Uhol sa blíži k `input.pitch · MAX_PITCH(0,62 rad) · cfg.climb`, vyhladenie `dt·4,5·cfg.climb`.
  - `cfg.climb` je predvolene 1,5 (nastaviteľné 100–180 %).
- **Výška:** minimum 3,2, maximum 300.
- **Rýchlosť:** `(48 + zachytené_kruhy·0,45) · cfg.speed`.
  - `cfg.speed` je predvolene 1,2 (nastaviteľné 80–180 %).
  - Hra sa postupne zrýchľuje. Rýchlosť sa nedá ovládať náklonom.
- **Vyhladzovanie:** na strane ESP32 je komplementárny filter, v hre vyhladenie náklonu a pitchu a kamera s `lerp`.

**Klávesnicový fallback, ktorý v kóde už je** (`updateInput()`):
- ←/→ alebo A/D a ↑/↓ alebo W/S nastavujú cieľ −1/0/1.
- Hodnota sa k cieľu vyhladzuje: `kb += (cieľ − kb) · dt·7`.
- Výsledok ide priamo do `input` a obchádza mŕtvu zónu, `range`, `swap` aj invert.

**Nastavenia:**
- Ukladajú sa do `localStorage` pod kľúčom `tiltpilot.cfg2`.
- Panel *Settings* ich zobrazuje vrátane „padu“ s bodkou, ktorý ukazuje aktuálny vstup.

## 3. Tlačidlo BOOT (riadok `BTN`) a ekvivalenty

- **Funkcia `onAction(fromBoard)`:**
  - **V menu alebo na obrazovke Game over** spustí hru (`startGame`). Ak prišiel príkaz z dosky, nezapína celú obrazovku, lebo prehliadač to bez gesta používateľa nepovolí.
  - **Počas letu:**
    - z dosky (`fromBoard = true`) urobí **re-center**, teda aktuálna poloha sa stane „rovným letom“,
    - z klávesnice (Enter/Space) nerobí nič.
- **Automatický re-center:**
  - po pripojení pri prvom pakete,
  - po správe `READY`,
  - pri štarte hry, ak je senzor živý.
- **Ďalšie klávesy:**
  - **C** – re-center,
  - **P** – pauza,
  - **M** – zvuk,
  - **F** – celá obrazovka.
  - Tlačidlá v UI: Connect, Full screen, Audio, Settings.

## 4. Herné pravidlá

| Prvok | Pravidlo |
|---|---|
| **TIME** | štart **60 s**, ubúda reálnym časom, **+5 s za každý kruh**; pod 10 s sa zvýrazní; pri 0 je koniec („TIME UP“) |
| **RINGS** | trasa má **30 kruhov** (`TOTAL`) náhodne rozložených po uliciach mesta, občas so zákrutou na križovatke, výška 18–95; naraz sú viditeľné 3 kruhy, pri aktuálnom je svetelný lúč a mimo obrazovky ukazuje šípka. Kruh je zachytený, ak je lietadlo bližšie ako 10 jednotiek od jeho stredu (`RING_R − 1`); ak ho lietadlo minie o viac ako 40 jednotiek, zobrazí sa „MISSED“ a hra prejde na ďalší kruh |
| **SCORE** | kruh = **50 × combo**; let tesne pri budove (bližšie ako 10 jednotiek) = **20 × combo bodov/s** a zobrazí sa „PROXIMITY“; po dokončení všetkých kruhov sa pripočíta **+10 bodov za každú zostávajúcu sekundu** |
| **COMBO** (vo videu „BONUS“) | násobič x1–x5. Rastie o 1, ak ďalší kruh príde do 9 s od predošlého. Pri minutí kruhu alebo náraze klesne na x1 |
| **LIVES** | **3 životy**; náraz do budovy (bližšie ako 2,3 jednotky od kvádra budovy) = −1 život, výbuch, otrasy kamery a obnovenie letu 150 jednotiek pred ďalším kruhom s **2,2 s nesmrteľnosťou** (lietadlo bliká); na štarte je 1,5 s nesmrteľnosť. Zem nie je smrteľná: lietadlo sa od nej odrazí pri výške 3,2 |
| **Koniec hry** | (a) čas = 0 → „FLIGHT OVER – TIME UP“, (b) 0 životov → „OUT OF LIVES – **CRASHED OUT**“, (c) prejdených všetkých 30 kruhov → „PERFECT RUN“ (ak sa zachytili všetky) alebo „FLIGHT OVER“ – COURSE COMPLETE |
| **BEST** | najlepšie skóre v `localStorage` (`tiltpilot.best`) |

V menu a na obrazovke Game over lietadlo samo letí rovno po ulici ako pozadie.

## 5. Štruktúra kódu (`tilt_pilot.html`)

Jeden HTML súbor: CSS v `<style>` (premenné `--panel`, `--gold`, `--hot`…), HTML s HUD a overlaymi,
three.js **r128** z `https://cdnjs.cloudflare.com/ajax/libs/three.js/r128/three.min.js`
a jeden IIFE skript v `'use strict'` rozdelený na sekcie:

1. **CONTROLLER**
   - Konfigurácia `cfg`.
   - Web Serial: `connect`, `readLoop`, `disconnect`, `onLine`.
   - Spracovanie vstupu: `recentre`, `sensorInput`, `sensorLive`, `deadzone`, `clamp`.
   - Klávesnica: listenery `keydown` a `keyup`.
2. **WORLD**
   - Nekonečné procedurálne mesto: bloky 104 jednotiek (`CELL`), cesta 36 jednotiek, vykresľuje sa 8 blokov okolo lietadla.
   - `rnd()` je deterministický hash. `getBlock()` s cache drží rovnaké budovy pre vykresľovanie aj kolízie.
   - Obloha a vzdialené hory.
   - Zem: cesty a prerušované čiary kreslí shader.
   - Budovy: jeden `InstancedMesh`, okná kreslí shader.
   - Parky, stromy, veže.
   - `buildCity()` prestavuje mesto pri prechode do iného bloku.
3. **PLANE, RINGS, EFFECTS**
   - Model lietadla poskladaný z primitív (vrtuľa `prop`).
   - 3 meshe kruhov, lúč `beam`, výbuch `boom`.
   - `buildCourse()` vytvára trasu.
4. **GAME STATE AND RULES**
   - Stav `state`: `'menu'`, `'playing'` alebo `'over'`; ďalej `paused`.
   - Priebeh hry: `startGame`, `endGame`, `onAction`, `placeRings`, `nextRing`, `crash`.
   - Simulácia: `updateInput`, `updateFlight`, `updateRules`, `updateCamera`.
5. **HUD, SOUND, LOOP**
   - HUD: `updateHud` (s cache textov, šípka na kruh), `toast`, `pop`, `flash`.
   - Syntetický zvuk cez WebAudio: motor, `blip`, `noise`, bez zvukových súborov.
   - `resize`.
   - Herná slučka **`frame()`** (`requestAnimationFrame`, `dt` max 50 ms):
     `updateInput` → (ak nie je pauza) `updateFlight` → `updateRules` (iba keď sa hrá) → `buildCity` → `updateCamera` → efekty → zvuk motora → `updateHud` → `render`.
   - Nakoniec napojenie tlačidiel a nastavení.

Externé zdroje: iba three.js z cdnjs. Fonty sú systémové, bez obrázkov a zvukových súborov.
Ak sa three.js nenačíta, zobrazí sa `#fatal`.

## 6. Problémy a nezrovnalosti

1. **`tilt_pilot.html` nie je spustiteľný.**
   - Ide o TextEdit/Cocoa HTML export: kód je escapovaný (`&lt;script&gt;`) v `<p>` tagoch, odsadenie je v `<span class="Apple-converted-space">` (NBSP).
   - Prehliadač zobrazí zdrojový kód ako text.
   - Treba ho dekódovať do čistého HTML (Fáza 2).
2. **Firmvér je `tilt_pilot_controller.ino.rtf`.** Arduino IDE ho neotvorí, treba z neho vytiahnuť čistý text do `.ino`.
3. **Závislosť od CDN.** Prvé spustenie potrebuje internet. Verzia r128 je stará, ale pevne určená a na cdnjs stále dostupná. *(Vyriešené v `tilt_pilot_keyboard.html`, pozri Úpravy → Offline.)*
4. **Web Serial** funguje iba v Chrome/Edge na desktope a iba v zabezpečenom kontexte (`https` alebo `localhost`). Cez `file://` nepôjde ani výber portu.
5. **Space/Enter počas letu z klávesnice nerobí nič.** Tlačidlo BOOT pri tom robí re-center. Klávesnica preto nie je úplný ekvivalent BOOT, re-center je na klávese C.
6. **Klávesnicový fallback obchádza spracovanie senzora** (mŕtva zóna, range, swap, invert). Správa sa teda inak než MPU6050 a pad v Settings ukazuje iný druh vstupu.
7. **`cfg.swap = true` je predvolené** kvôli orientácii senzora u autora. Pri inom uchytení MPU6050 by lietadlo zatáčalo pri predklone. Dá sa to vypnúť v Settings.
8. **Zhoda s videom:** v HUD je **COMBO**, nie „BONUS“. Ostatné sedí (SCORE, TIME, RINGS, LIVES, „CRASHED OUT“, celá obrazovka).
9. **Kolízie** sa kontrolujú iba s budovami v bloku, v ktorom je lietadlo. Pri prelete cez roh susedného bloku sa náraz môže nezaznamenať, čo je však skôr zhovievavé než chybné.
10. Chyby v konzole sa overia až po dekódovaní (Fáza 2). Statickou kontrolou som žiadne syntaktické chyby nenašiel.

## 7. Čo by sa dalo riadiť z adminu alebo načítať z backend API

**Herné parametre** (dnes konštanty v kóde):
- `TOTAL` – 30 kruhov,
- štartovací čas 60 s a bonus +5 s za kruh,
- počet životov 3,
- okno pre combo 9 s a maximum x5,
- body za kruh (50), za blízkosť budov (20/s) a za zvyšný čas (10/s),
- nesmrteľnosť (1,5 s a 2,2 s),
- základná rýchlosť (48) a jej nárast (0,45 za kruh),
- `MAX_BANK`, `MAX_PITCH`, `TURN_RATE`.

**Obtiažnosť ako predvoľby** (napr. Easy / Normal / Hard) = sady parametrov vyššie a predvolené `cfg.speed`, `cfg.climb`, `cfg.range`.

**Trasa:**
- seed náhodného generátora (rovnaká trasa pre všetkých, napr. „denná výzva“),
- alebo pevne definované trasy z API,
- vzhľad mesta (farby `PALETTE`, hmla, hustota budov).

**Texty a lokalizácia:**
- nadpisy overlayov („TILT PILOT“, „TIME UP“, „CRASHED OUT“…), nápoveda, toasty,
- napr. slovenčina a angličtina.

**Ukladanie skóre:**
- namiesto `localStorage` posielať výsledok (skóre, kruhy, čas, prezývka) na API,
- rebríček (leaderboard),
- ochrana proti podvádzaniu na serveri (rozumné limity skóre a času).

**Ovládanie:**
- predvolené rozloženie kláves,
- citlivosť klávesnice (rýchlosť nábehu a návratu náklonu),
- mŕtva zóna.

**Zapínanie funkcií:** zvuk, Web Serial ovládač, indikátor blízkosti budov, šípka na kruh.

---

## Úpravy

### Súbory

| Súbor | Stav |
|---|---|
| `tilt_pilot.html`, `tilt_pilot_controller.ino.rtf` | pôvodné súbory, **nezmenené** (TextEdit exporty) |
| `tilt_pilot_original.html` | čistý kód pôvodnej hry vytiahnutý z exportu, bez iných zmien |
| `tilt_pilot_controller.ino` | čistý kód firmvéru vytiahnutý z RTF (dá sa otvoriť v Arduino IDE) |
| `tilt_pilot_keyboard.html` | **upravená hra na ovládanie klávesnicou** |

### Čo sa zmenilo v `tilt_pilot_keyboard.html`

1. **Virtuálny MPU6050 (`virtualBoard`)**
   - Šípky a WASD nakláňajú pomyselnú dosku v stupňoch.
   - Každý snímok sa jej uhly pošlú do pôvodnej funkcie `onLine()` ako riadok `T,<roll>,<pitch>` (2 desatinné miesta, rovnaký formát ako `printf` vo firmvéri).
   - Klávesnica tak ide **rovnakou cestou ako senzor**: re-center, `swap`, invert, mŕtva zóna 1,5° a `cfg.range`.
   - Aby nastavenia „Swap“ a „Invert“ nemenili smer kláves, virtuálna doska ich vopred vyrovná.
   - Plná výchylka je `cfg.range + 1,5°`, teda tesne za mŕtvou zónou.
2. **Plynulý náklon**
   - Pri držaní klávesu sa uhol rovnomerne zväčšuje a plnú výchylku dosiahne za **0,4 s** (`KB_TILT_TIME`).
   - Po pustení sa vráti do stredu za **0,3 s** (`KB_LEVEL_TIME`).
   - Fyzika lietadla k tomu pridáva vlastné vyhladenie.
   - Pôvodný fallback (`kb`, ktorý obchádzal spracovanie senzora) je odstránený.
3. **Medzerník/Enter = tlačidlo BOOT**
   - V menu a na obrazovke Game over spustia hru.
   - Počas letu urobia re-center rovnako ako BOOT; pri klávesnici to okamžite vyrovná virtuálnu dosku.
4. **Rozlíšenie zdroja dát**
   - `sensorLive()` teraz počíta iba skutočné sériové dáta (`sensor.serialT`). Virtuálne riadky sa označujú parametrom `onLine(line, true)`.
   - Keď ESP32 posiela dáta, má prednosť pred klávesnicou a virtuálna doska nič neposiela.
   - Web Serial ovládanie zostalo zachované.
5. **UI**
   - Panel nápovedy vpravo dole je predvolene **skrytý**, zobrazí a skryje ho kláves **H**. Počas letu je priehľadnejší.
- Tlačidlo **Connect ESP32** je presunuté do panelu **Settings**. V lište a v menu nie je, lebo hra sa ovláda klávesnicou. Kód Web Serial zostal.
   - Štítok zdroja ukazuje `KEYBOARD · VIRTUAL MPU6050` alebo `ESP32 TILT`.
   - Upravený text v menu a titulok stránky.

### Ako spustiť

```
cd "/Applications/XAMPP/xamppfiles/htdocs/3D flight simulator"
/usr/bin/python3 -m http.server 8000
```

Potom v Chrome/Edge otvor http://localhost:8000/tilt_pilot_keyboard.html.

Poznámky:
- `python3` v `/usr/local/bin` je stará verzia 3.6 a na tomto macOS padá, preto treba použiť `/usr/bin/python3`.
- Alternatíva: zapnúť Apache v XAMPP a otvoriť http://localhost/3D%20flight%20simulator/tilt_pilot_keyboard.html.
- **Internet netreba.** three.js je uložený lokálne vo `vendor/three.r128.min.js`.
- Hru možno otvoriť aj bez servera, priamo ako súbor: dvojklik na `tilt_pilot_keyboard.html`
  alebo `open tilt_pilot_keyboard.html`.

### Offline

- Hra okrem three.js nepoužíva nič z internetu: fonty sú systémové, zvuk sa generuje v prehliadači a obrázky ani zvukové súbory nemá.
- Knižnica **three.js r128** je stiahnutá z cdnjs do `vendor/three.r128.min.js` (licencia MIT, hlavička licencie je v súbore).
- Integrita je overená: SHA-512 súboru sa zhoduje s hodnotou SRI, ktorú zverejňuje cdnjs:
  `sha512-dLxUelApnYxpLt6K2iomGngnHO83iUvZytA3YjDUCjT0HDOHKXnVYdf3hU4JjM8uEhxf9nD1/ey98U3t2vZ0qQ==`.
- `tilt_pilot_keyboard.html` ju načítava lokálne. Chybová hláška `#fatal` teraz upozorní, ak súbor chýba.
- Overené v Chrome so zablokovanými externými adresami cez `http://localhost` aj `file://`: three.js sa načíta (verzia 128) a hra sa vykreslí.
- `tilt_pilot_original.html` zostáva verné pôvodnej hre, a preto stále načítava three.js z CDN.

### Pozadie menu pri polovičnej rýchlosti

- V menu a na obrazovke Game over sa 3D svet kreslí iba **každý druhý snímok** (pri 60 Hz displeji 30 snímok/s).
- Počas hry sa kreslí každý snímok.
- Polovica práce grafickej karty v čase, keď sa nehrá.

### Kiosk režim (vždy celá obrazovka)

- Prehliadač stránke nedovolí prepnúť sa na celú obrazovku sama, vždy na to treba klik alebo klávesu.
- Preto sú pripravené spúšťače, ktoré otvoria Chrome v **kiosk režime**: celá obrazovka od štartu, bez lišty a kariet.
  - **macOS:** `start_kiosk.command` (dvojklik). Ukončenie: Cmd+Q.
  - **Windows** (napr. tablet iiyama): `start_kiosk.bat` (dvojklik). Ukončenie: Alt+F4.
- Kiosk používa vlastný profil Chrome (`TiltPilotKiosk`):
  - funguje, aj keď je Chrome už otvorený,
  - nastavenia hry (kvalita, vyhladzovanie…) sú v ňom oddelené od bežného Chrome.
- Zvuk sa v kiosku spustí bez kliknutia (`--autoplay-policy=no-user-gesture-required`).

### Ovládanie

| Akcia | Klávesy |
|---|---|
| Náklon doľava / doprava (zatáčanie) | ← → alebo A D |
| Nos hore / dole (stúpanie / klesanie) | ↑ ↓ alebo W S |
| Štart / reštart / re-center (BOOT) | Medzerník alebo Enter |
| Re-center | C |
| Pauza | P |
| Zvuk zap. / vyp. | M |
| Celá obrazovka | F |
| Skryť / zobraziť nápovedu | H |

Rýchlosť letu, silu stúpania a rozsah náklonu možno meniť v paneli **Settings**. Nastavenia sa ukladajú do `localStorage`.

### Kvalita vykresľovania

- V **Settings → Render quality** sa volí, koľko pixelov hra najviac kreslí v jednom snímku:

  | Voľba | Najviac pixelov |
  |---|---|
  | HD 720p | 1280 × 720 |
  | **Full HD 1080p (predvolené)** | 1920 × 1080 |
  | QHD 1440p | 2560 × 1440 |
  | Native | plné rozlíšenie displeja, najviac 2× (Retina) |

- Väčšie okno prehliadač len zväčší. Voľba platí hneď, bez obnovenia stránky.
- Dôvod: pôvodná hra na Retina displeji kreslila 2880 × 1800 (5,2 mil. pixelov) a na staršej grafike sekala.
- Voľba sa ukladá do `localStorage` (`tiltpilot.cfg2`), takže platí aj po reštarte prehliadača či počítača.
- Uloženie je viazané na adresu stránky. `file://`, `http://localhost:8000` a webhosting majú každý vlastné nastavenia.

### Vyhladzovanie hrán

- **Settings → Smooth edges (antialiasing)**, predvolene **vypnuté**.
- Zapína MSAA, ktoré zjemňuje schodíky na obrysoch (krídla, kruh, siluety budov) za cenu asi 10–30 % výkonu grafiky. Na okná a čiary na ceste nepôsobí, tie kreslí shader.
- Prehliadač túto voľbu berie iba pri vytvorení 3D plátna, preto sa prejaví až po **obnovení stránky**. Hra na to upozorní hlásením.
- Ukladá sa natrvalo spolu s ostatnými nastaveniami.

### Poradie kreslenia

- Vrstvy scény sa kreslia odpredu dozadu (konštanta `ORDER`): lietadlo, kruhy a parky → budovy → zem → hory → obloha.
- Grafická karta potom pri pixeloch, ktoré už zakryla budova, vôbec nespustí shader zeme, hôr ani oblohy (test hĺbky, „early-z“).
- Pôvodne sa obloha a hory kreslili ako prvé a zem s budovami v náhodnom poradí, takže sa veľa pixelov počítalo zbytočne.
- Vzhľad je rovnaký.
- Poradie je nastavené priamo na kužeľoch hôr, nie na ich skupine. V three.js má `renderOrder` skupiny (`Group`) prednosť pred `renderOrder` všetkých ostatných objektov.

### Overenie

- Hru som spustil v Chrome bez okna a simuloval stláčanie kláves.
- Pri držaní → sa náklon lietadla plynule zväčšoval: 3°, 12°, 39°, maximum ~62°.
- Po pustení sa plynule vrátil na 0°.
- W zdvihne nos. Medzerník vycentruje. H skryje nápovedu.
- V konzole nie sú chyby hry. Objavili sa iba upozornenia prehliadača, že zvuk a celá obrazovka potrebujú skutočné gesto používateľa; pri hraní sa neobjavia.

---

## Voľný let nad Liptovským Mikulášom (`tilt_pilot_liptov.html`)

Druhá kópia hry, v ktorej lietadlo letí nad skutočným mestom. Nemá kruhy, skóre, čas ani životy, je to len voľný let.

### Dáta

| Dáta | Zdroj | Rozlíšenie |
|---|---|---|
| Ortofoto | ZBGIS ortofoto WMS (`zbgisws.skgeodesy.sk/zbgis_ortofoto_wms`) | 4096 × 4096 px na 6 × 6 km, ~1,5 m/px |
| Terén | DMR 5.0 z lidaru, INSPIRE WCS (`inspirews.skgeodesy.sk/geoserver/el/ows`) | mriežka 512 × 512, ~12 m |
| Budovy | OpenStreetMap cez Overpass API | 10 969 pôdorysov |

- **Územie:** štvorec 6 × 6 km so stredom v centre mesta (49,083° N, 19,612° E), v súradniciach ETRS89 / UTM 34N (EPSG:3046). 1 jednotka v hre = 1 meter.
- **Výšky:** WCS vracia výšky nad elipsoidom. Skript ich prepočíta na nadmorské výšky (Bpv) podľa bodových dotazov na službu ZBGIS LLS_DMR5. Rozdiel je ~42,5 m, počíta sa ako medián z 3 bodov. Centrum mesta tak vychádza na 575,8 m n. m. (oficiálne 575,5 m).
- **Výška budov:** v OSM má zadanú výšku alebo počet podlaží len ~8 % budov. Ostatné majú výšku odhadnutú podľa typu (`HEIGHT_BY_TYPE` v skripte).
- **Zladenie vrstiev** som overil porovnaním tieňovaného reliéfu s ortofotom: Váh, diaľnica D1 aj kopce sedia.

### Príprava dát

```
/usr/bin/python3 tools/fetch_liptov_data.py            # stiahne všetko (~1–2 min)
/usr/bin/python3 tools/fetch_liptov_data.py --bundle-only
```
Druhý príkaz len znova zabalí `data.js` zo stiahnutých súborov.

- Skript používa iba štandardnú knižnicu Pythonu.
- Overpass v systémovom Pythone na macOS zlyhá na starom LibreSSL, preto skript automaticky prepne na `curl`.
- Voľby `--size`, `--ortho` a `--grid` menia veľkosť územia a rozlíšenie.
- Výsledok sa uloží do `data/liptov/`:
  - `data.js` (9,8 MB) obsahuje všetko pre hru: meta údaje, terén v base64, ortofoto ako data URL a budovy. Načíta sa obyčajnou značkou `<script>`, preto hra funguje aj priamo zo súboru (`file://`). Chrome tam inak blokuje `fetch()` aj textúry z disku.
  - `meta.json` sú údaje o území.
  - Surové súbory (`ortho.jpg`, `terrain.bin`, `buildings.json`) git ignoruje.

### Hra

- **Svet:**
  - terén z DMR 5.0 s ortofotom ako textúrou,
  - budovy vytiahnuté z pôdorysov OSM do výšky a zlúčené do jedného objektu,
  - obloha s dennými farbami,
  - plochá krajina okolo mapy, ktorá sa stráca v hmle (hmla 1,8–5,2 km).
- **Menu:** autopilot krúži nad mestom vo výške 820 m n. m., polomer 1,3 km. Kreslí sa každý druhý snímok.
- **Let:**
  - Take off (Enter, Medzerník alebo BOOT) prevezme lietadlo priamo z autopilota.
  - **Esc** vráti hru do menu a autopilot sa vráti na kruh.
  - Zem lietadlo zastaví, ale nespôsobí náraz.
  - Budovami sa dá preletieť.
  - Pri okraji mapy (350 m pred koncom) hra lietadlo otočí späť a ukáže hlásenie.
- **HUD:** zemepisná šírka a dĺžka (približne, z posunu od stredu), výška nad terénom, rýchlosť v km/h a nadmorská výška.
- **Prevzaté z klávesnicovej verzie bez zmeny:** ovládanie (virtuálna doska, Web Serial v Settings), Settings (kvalita, vyhladzovanie), poradie kreslenia.
- **Spustenie:** dvojklik na súbor, alebo http://localhost:8000/tilt_pilot_liptov.html.

### Licencia a zdroj

- V hre je dole zobrazené: „Ortofoto © GKÚ Bratislava, NLC · DMR 5.0 © ÚGKK SR (CC BY 4.0) · Budovy © OpenStreetMap contributors (ODbL)“.
- **Pozor pred zverejnením na webe:**
  - Služby ÚGKK uvádzajú licenciu CC BY 4.0.
  - Staršie licenčné podmienky ortofota (PDF z roku 2018) však zakazujú šíriť dáta v pôvodnej podobe.
  - `data.js` obsahuje ortofoto, preto to treba pred nahraním na webhosting overiť na ÚGKK. Alternatívou je načítavať ortofoto priamo zo služby ZBGIS.

### Overenie

- Hru som spustil v Chrome bez okna, zo súboru (`file://`). V konzole nie sú chyby.
- Autopilot krúži vo výške 820 m n. m., teda 235 m nad terénom.
- Take off a šípka dole spustia klesanie (766 m n. m., 182 m nad terénom).
- HUD ukazuje 49,08° N, 19,63° E.
- Snímka zobrazuje mesto, ulice, budovy a kopce na severe.
- Kreslenie na procesore (SwiftShader) trvá niekoľko sekúnd na snímok, takže výkon treba overiť v reálnom Chrome.

