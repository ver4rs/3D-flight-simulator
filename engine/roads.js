/* City engine – roads: ribbons draped on the terrain (or carried by a bridge deck), lane markings,
   rails, plus lookup grids for street names, nearest road and bridge decks, and the road graph. */
'use strict';
(function (CE) {
  const C = h => new THREE.Color(h);
  const COL = {
    car: C('#4a4d52'), svc: C('#5a5d61'), ped: C('#cfc6b4'), foot: C('#d9cfbd'), track: C('#9b8a6c'),
    mark: C('#f0f0ea'), markY: C('#e8c547'), rail: C('#8d9298'), railBed: C('#6e6a63'), deck: C('#a8a49c')
  };
  // highway -> [width m, surface, y offset, centre line]
  const ROAD = {
    motorway: [15, 'car', 0.3, 1], trunk: [13, 'car', 0.3, 1], primary: [11, 'car', 0.3, 1], secondary: [10, 'car', 0.28, 1],
    tertiary: [8.5, 'car', 0.27, 1], unclassified: [7, 'car', 0.26, 0], residential: [7, 'car', 0.26, 0], living_street: [6, 'car', 0.25, 0],
    road: [6, 'car', 0.25, 0], busway: [7, 'svc', 0.25, 0], construction: [6, 'svc', 0.22, 0],
    motorway_link: [7.5, 'car', 0.29, 0], trunk_link: [7.5, 'car', 0.29, 0], primary_link: [7, 'car', 0.29, 0], secondary_link: [7, 'car', 0.28, 0], tertiary_link: [7, 'car', 0.27, 0],
    service: [4.5, 'svc', 0.22, 0], track: [3, 'track', 0.2, 0],
    pedestrian: [6, 'ped', 0.18, 0], footway: [2.2, 'foot', 0.15, 0], path: [1.8, 'foot', 0.14, 0], cycleway: [2.2, 'foot', 0.15, 0],
    steps: [2.2, 'foot', 0.15, 0], bridleway: [2, 'foot', 0.14, 0]
  };
  CE.ROAD = ROAD;
  const CAR_KINDS = new Set(['motorway', 'trunk', 'primary', 'secondary', 'tertiary', 'unclassified', 'residential', 'living_street', 'road',
    'motorway_link', 'trunk_link', 'primary_link', 'secondary_link', 'tertiary_link', 'service']);
  CE.CAR_KINDS = CAR_KINDS;

  CE.walls = new CE.SegmentGrid(16);      // building outlines (filled by buildings.js)
  CE.roadSegs = new CE.SegmentGrid(30);   // every road segment: { ax, az, bx, bz, hw, name, kind, car }
  CE.decks = new CE.SegmentGrid(20);      // bridge segments with deck heights

  /* Road graph over OSM node ids: directed links (one-way streets have one direction only) with the road kind,
     half width and one-way flag, used by the traffic (engine/traffic.js). Ways of later tiles join earlier ones
     through their shared OSM nodes. */
  CE.RoadGraph = class {
    constructor() { this.nodes = new Map(); this.ids = []; }
    node(id, x, z) {
      let nd = this.nodes.get(id);
      if (!nd) { this.nodes.set(id, nd = { id, x, z, links: [] }); this.ids.push(id); }
      return nd;
    }
    addWay(way, pts, hw) {
      const ids = way.n; if (!ids || ids.length !== pts.length) return;
      const info = { kind: way.k, hw, ow: !!way.o, bridge: !!way.b };
      for (let i = 0; i < ids.length; i++) this.node(ids[i], pts[i][0], pts[i][1]);
      for (let i = 0; i + 1 < ids.length; i++) {
        const a = this.nodes.get(ids[i]), b = this.nodes.get(ids[i + 1]), len = Math.hypot(b.x - a.x, b.z - a.z);
        if (len < 0.05) continue;
        if (way.o !== -1) a.links.push({ to: b, len, ...info });
        if (way.o !== 1) b.links.push({ to: a, len, ...info });
      }
    }
  };
  CE.graph = new CE.RoadGraph();

  const _q = [], _r = {};
  // height of a bridge deck under (x, z) close to height y, or null
  CE.deckAt = (x, z, y) => {
    let best = null;
    for (const d of CE.decks.query(x, z, 12, _q)) {
      if (CE.segDist(x, z, d.ax, d.az, d.bx, d.bz, _r) > d.hw + 0.5) continue;
      const h = d.ya + (d.yb - d.ya) * _r.t;
      if (h > y - 3 && h < y + 2.5 && (best === null || h > best)) best = h;
    }
    return best;
  };
  CE.streetAt = (x, z) => {
    let best = 25, name = '';
    for (const s of CE.roadSegs.query(x, z, 25, _q)) { if (!s.name) continue; const d = CE.segDist(x, z, s.ax, s.az, s.bx, s.bz); if (d < best) { best = d; name = s.name; } }
    return name;
  };
  // nearest drivable road point with its heading
  CE.nearestRoad = (x, z, maxR = 300) => {
    let best = Infinity, res = null;
    for (let r = 40; r <= maxR && !res; r *= 2) {
      for (const s of CE.roadSegs.query(x, z, r, _q)) {
        if (!s.car || s.bridge) continue;
        const d = CE.segDist(x, z, s.ax, s.az, s.bx, s.bz, _r) - (s.main ? 15 : 0);   // prefer proper streets
        if (d < best) { best = d; res = { x: _r.x, z: _r.z, th: Math.atan2(s.bx - s.ax, s.bz - s.az), seg: s }; }
      }
    }
    return res;
  };

  /* Builder: road and rail ribbons of one tile (vertex-coloured triangles), merged into one mesh. */
  CE.RoadBuilder = class {
    constructor(hf, ground) { this.hf = hf; this.ground = ground; this.pos = []; this.col = []; }
    tri(a, b, c, col) {
      // keep triangles facing up so they are lit like the ground
      if ((b[2] - a[2]) * (c[0] - a[0]) - (b[0] - a[0]) * (c[2] - a[2]) < 0) [b, c] = [c, b];
      this.pos.push(a[0], a[1], a[2], b[0], b[1], b[2], c[0], c[1], c[2]);
      for (let k = 0; k < 3; k++) this.col.push(col.r, col.g, col.b);
    }
    side(a, b, c, col) {        // vertical faces (bridge edges): no flip
      this.pos.push(a[0], a[1], a[2], b[0], b[1], b[2], c[0], c[1], c[2]);
      for (let k = 0; k < 3; k++) this.col.push(col.r, col.g, col.b);
    }
    // ribbon of width w along pts; heights from the terrain or from o.deck(t in 0..1)
    ribbon(pts, w, yOff, col, o = {}) {
      const hf = this.hf, step = o.step || 5, sp = [];
      for (let i = 0; i < pts.length - 1; i++) {
        const a = pts[i], b = pts[i + 1], L = Math.hypot(b[0] - a[0], b[1] - a[1]), n = Math.max(1, Math.ceil(L / step));
        for (let k = 0; k < n; k++) sp.push([a[0] + (b[0] - a[0]) * k / n, a[1] + (b[1] - a[1]) * k / n]);
      }
      sp.push(pts[pts.length - 1]);
      const n = sp.length; if (n < 2) return;
      const cum = [0]; for (let i = 1; i < n; i++) cum.push(cum[i - 1] + Math.hypot(sp[i][0] - sp[i - 1][0], sp[i][1] - sp[i - 1][1]));
      const total = cum[n - 1] || 1, L = [], R = [];
      for (let i = 0; i < n; i++) {
        const p = sp[i], q0 = sp[Math.max(0, i - 1)], q1 = sp[Math.min(n - 1, i + 1)];
        let dx = q1[0] - q0[0], dz = q1[1] - q0[1]; const l = Math.hypot(dx, dz) || 1; dx /= l; dz /= l;
        const nx = -dz, nz = dx, hw = w / 2, off = o.off || 0;
        const cx = p[0] + nx * off, cz = p[1] + nz * off;
        const lx = cx + nx * hw, lz = cz + nz * hw, rx = cx - nx * hw, rz = cz - nz * hw;
        let yl, yr;
        if (o.deck) yl = yr = o.deck(cum[i] / total) + yOff;
        else { const yc = hf.sample(cx, cz); yl = Math.max(hf.sample(lx, lz), yc - 0.3) + yOff; yr = Math.max(hf.sample(rx, rz), yc - 0.3) + yOff; }
        L.push([lx, yl, lz]); R.push([rx, yr, rz]);
      }
      for (let i = 0; i < n - 1; i++) {
        if (o.dash && Math.floor((cum[i] + cum[i + 1]) / 2 / o.dash) % 2) continue;
        this.tri(L[i], R[i], R[i + 1], col); this.tri(L[i], R[i + 1], L[i + 1], col);
        if (o.skirt) {
          const d = v => [v[0], v[1] - o.skirt, v[2]];
          this.side(L[i], L[i + 1], d(L[i + 1]), COL.deck); this.side(L[i], d(L[i + 1]), d(L[i]), COL.deck);
          this.side(R[i], d(R[i + 1]), R[i + 1], COL.deck); this.side(R[i], d(R[i]), d(R[i + 1]), COL.deck);
        }
      }
      if (o.caps) for (const k of [0, n - 1]) {         // round ends hide the gaps at junctions
        const c = sp[k], r = w / 2, N = 10, y = o.deck ? o.deck(k ? 1 : 0) + yOff : hf.sample(c[0], c[1]) + yOff, cc = [c[0], y, c[1]];
        for (let s = 0; s < N; s++) {
          const a0 = s / N * Math.PI * 2, a1 = (s + 1) / N * Math.PI * 2;
          const p0 = [c[0] + Math.cos(a0) * r, 0, c[1] + Math.sin(a0) * r], p1 = [c[0] + Math.cos(a1) * r, 0, c[1] + Math.sin(a1) * r];
          p0[1] = o.deck ? y : hf.sample(p0[0], p0[2]) + yOff; p1[1] = o.deck ? y : hf.sample(p1[0], p1[2]) + yOff;
          this.tri(cc, p0, p1, col);
        }
      }
    }

    addRoad(way) {
      if (way.t) return;                                 // tunnels: not drawn for now
      const spec = ROAD[way.k]; if (!spec) return;
      const pts = []; for (let i = 0; i < way.p.length; i += 2) pts.push([way.p[i], way.p[i + 1]]);
      let [w, surf, yOff, centre] = spec;
      if (way.ln && surf === 'car') w = Math.max(w, way.ln * 3.3 + 1);
      const col = COL[surf], car = CAR_KINDS.has(way.k), hf = this.hf;
      let deck = null;
      if (way.b) {                                       // bridge: straight deck between the terrain heights at both ends
        const ya = hf.sample(pts[0][0], pts[0][1]) + 0.2, yb = hf.sample(pts[pts.length - 1][0], pts[pts.length - 1][1]) + 0.2;
        const lift = (way.l || 1) * 0.5;
        deck = t => ya + (yb - ya) * t + Math.sin(t * Math.PI) * lift;
      }
      this.ribbon(pts, w, yOff, col, { caps: !way.b, deck, skirt: deck ? 1.2 : 0 });
      if (centre && car && !way.o && w >= 7) this.ribbon(pts, 0.18, yOff + 0.03, COL.mark, { dash: 3, deck: deck && (t => deck(t) + 0.03) });
      this.ground.paintLine(way.p, w, surf === 'car' ? '#7d7c78' : surf === 'svc' ? '#8a8781' : '#d3cab8');

      let cum = 0; const total = pts.reduce((s, p, i) => i ? s + Math.hypot(p[0] - pts[i - 1][0], p[1] - pts[i - 1][1]) : 0, 0) || 1;
      for (let i = 0; i < pts.length - 1; i++) {
        const [ax, az] = pts[i], [bx, bz] = pts[i + 1], len = Math.hypot(bx - ax, bz - az);
        CE.roadSegs.add({ ax, az, bx, bz, hw: w / 2, name: way.nm || '', kind: way.k, car, bridge: !!way.b, main: w >= 8.5 }, ax - w, az - w, bx + w, bz + w);
        if (deck) CE.decks.add({ ax, az, bx, bz, hw: w / 2, ya: deck(cum / total) + yOff, yb: deck((cum + len) / total) + yOff }, ax - w, az - w, bx + w, bz + w);
        cum += len;
      }
      if (car) CE.graph.addWay(way, pts, w / 2);
    }

    addRail(way) {
      if (way.t) return;
      const pts = []; for (let i = 0; i < way.p.length; i += 2) pts.push([way.p[i], way.p[i + 1]]);
      this.ribbon(pts, 3.2, 0.12, COL.railBed, {});
      for (const off of [-0.72, 0.72]) this.ribbon(pts, 0.12, 0.3, COL.rail, { off });
      this.ground.paintLine(way.p, 3, '#8c867c');
    }

    build(material) {
      if (!this.pos.length) return null;
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.Float32BufferAttribute(this.pos, 3));
      g.setAttribute('color', new THREE.Float32BufferAttribute(this.col, 3));
      g.computeVertexNormals(); g.computeBoundingSphere();
      const m = new THREE.Mesh(g, material); m.receiveShadow = true; m.renderOrder = 1;
      return m;
    }
  };

  CE.makeRoadMaterial = () => new THREE.MeshLambertMaterial({ vertexColors: true, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -4 });
})(window.CE);
