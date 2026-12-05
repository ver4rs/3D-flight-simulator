/* City engine – core: namespace, math helpers, projection, quality profile, spatial grid, event bus.
   Classic script (no modules) so the engine also runs from file://. Everything lives on window.CE. */
'use strict';
window.CE = window.CE || {};
(function (CE) {
  CE.TILE = 1000;                                         // tiles are 1 x 1 km, tile 0_0 is centred on the city centre
  CE.tileOf = v => Math.floor((v + CE.TILE / 2) / CE.TILE);

  CE.clamp = (v, a, b) => v < a ? a : v > b ? b : v;
  CE.lerp = (a, b, t) => a + (b - a) * t;
  CE.smooth = t => t <= 0 ? 0 : t >= 1 ? 1 : t * t * (3 - 2 * t);
  CE.wrapAngle = a => { while (a > Math.PI) a -= 2 * Math.PI; while (a < -Math.PI) a += 2 * Math.PI; return a; };
  // deterministic 0..1 noise from two numbers (same place -> same tree, same colour on every run)
  CE.hash2 = (x, z) => { const s = Math.sin(x * 127.1 + z * 311.7) * 43758.5453; return s - Math.floor(s); };
  CE.hashId = id => CE.hash2(id % 100003, Math.floor(id / 100003));
  CE.rng = seed => () => { seed |= 0; seed = seed + 0x6D2B79F5 | 0; let t = Math.imul(seed ^ seed >>> 15, 1 | seed); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; };

  /* Local equirectangular projection around the city centre: x = east, z = south, metres.
     Must match tools/city/fetch_city.py (Projection). */
  CE.Projection = class {
    constructor(lat, lon) { this.lat0 = lat; this.lon0 = lon; this.mLat = 110574; this.mLon = 111320 * Math.cos(lat * Math.PI / 180); }
    proj(lat, lon) { return [(lon - this.lon0) * this.mLon, -(lat - this.lat0) * this.mLat]; }
    unproj(x, z) { return { lat: this.lat0 - z / this.mLat, lon: this.lon0 + x / this.mLon }; }
  };

  // Quality profile: phones and tablets (coarse pointer) get a lighter city.
  CE.MOBILE = matchMedia('(pointer: coarse)').matches;
  CE.Q = CE.MOBILE
    ? { pixelRatio: Math.min(devicePixelRatio, 1.5), shadow: 1024, groundPx: 2048, terrainStep: 2, trees: 15000, far: 1400, fogFar: 1100 }
    : { pixelRatio: Math.min(devicePixelRatio, 2), shadow: 2048, groundPx: 4096, terrainStep: 1, trees: 45000, far: 2600, fogFar: 2000 };

  /* Uniform grid for line segments (building walls, roads, bridge decks). query() returns every item
     near a point once (stamp de-duplication), without scanning the whole city. */
  CE.SegmentGrid = class {
    constructor(cell) { this.cell = cell; this.map = new Map(); this.items = []; this.stamp = 0; this.stamps = []; }
    key(cx, cz) { return (cx + 32768) * 65536 + (cz + 32768); }
    add(item, x0, z0, x1, z1) {
      const id = this.items.length, c = this.cell; this.items.push(item); this.stamps.push(0);
      for (let cx = Math.floor(Math.min(x0, x1) / c); cx <= Math.floor(Math.max(x0, x1) / c); cx++)
        for (let cz = Math.floor(Math.min(z0, z1) / c); cz <= Math.floor(Math.max(z0, z1) / c); cz++) {
          const k = this.key(cx, cz); let a = this.map.get(k); if (!a) this.map.set(k, a = []); a.push(id);
        }
      return id;
    }
    query(x, z, r, out) {
      out.length = 0; const s = ++this.stamp, c = this.cell;
      for (let cx = Math.floor((x - r) / c); cx <= Math.floor((x + r) / c); cx++)
        for (let cz = Math.floor((z - r) / c); cz <= Math.floor((z + r) / c); cz++) {
          const a = this.map.get(this.key(cx, cz)); if (!a) continue;
          for (const id of a) if (this.stamps[id] !== s) { this.stamps[id] = s; out.push(this.items[id]); }
        }
      return out;
    }
  };

  // distance from point to segment, with the projection parameter t (0..1)
  CE.segDist = (x, z, ax, az, bx, bz, res) => {
    const ex = bx - ax, ez = bz - az, L2 = ex * ex + ez * ez || 1e-9;
    const t = CE.clamp(((x - ax) * ex + (z - az) * ez) / L2, 0, 1), px = ax + ex * t, pz = az + ez * t;
    if (res) { res.t = t; res.x = px; res.z = pz; }
    return Math.hypot(x - px, z - pz);
  };

  // Observer: modules announce things (tile built, car spawned) without knowing who listens.
  CE.bus = {
    handlers: {},
    on(name, fn) { (this.handlers[name] = this.handlers[name] || []).push(fn); },
    emit(name, data) { for (const fn of this.handlers[name] || []) fn(data); }
  };

  CE.loadScript = src => new Promise((res, rej) => {
    const s = document.createElement('script'); s.src = src;
    s.onload = () => { s.remove(); res(); }; s.onerror = () => rej(new Error('missing ' + src));
    document.head.appendChild(s);
  });
  CE.sleep = ms => new Promise(r => setTimeout(r, ms));

  // soften a tagged OSM colour (e.g. "red", "#000") so it sits inside the low-poly palette
  CE.softColor = v => {
    if (!v) return null; v = String(v).toLowerCase().replace(/[\s_]/g, '');
    if (!/^#([0-9a-f]{3}|[0-9a-f]{6})$/.test(v) && THREE.Color.NAMES[v] === undefined) return null;
    const c = new THREE.Color(v), hsl = {}; c.getHSL(hsl);
    return c.setHSL(hsl.h, Math.min(hsl.s, 0.5), CE.clamp(hsl.l, 0.25, 0.85));
  };
})(window.CE);
