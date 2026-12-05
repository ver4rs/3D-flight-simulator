/* City engine – street furniture: fences, walls, hedges and guard rails (OSM barrier ways), lamps, benches,
   bins, bus shelters, recycling containers, gates, bollards and zebra crossings (OSM nodes).
   OSM has few street lamps in most towns, so lamps are also placed along streets procedurally (marked below).
   Everything of one tile is merged into a few vertex-coloured meshes; solid things go into CE.walls. */
'use strict';
(function (CE) {
  const C = h => new THREE.Color(h);
  // barrier kind -> [height, thickness, colour, posts every n metres (0 = none), lifted strip from y]
  const BARRIER = {
    fence: [1.4, 0.05, C('#7d877a'), 2.5, 0], wall: [1.8, 0.3, C('#d6cfbf'), 0, 0], city_wall: [4, 0.8, C('#bdb3a0'), 0, 0],
    hedge: [1.5, 0.9, C('#4d7a38'), 0, 0], retaining_wall: [1.2, 0.35, C('#a9a59c'), 0, 0], guard_rail: [0.78, 0.1, C('#c2c6ca'), 2, 0.45],
    jersey_barrier: [0.8, 0.5, C('#cdc9c0'), 0, 0], handrail: [1.0, 0.05, C('#8a8f94'), 2, 0.85]
  };
  const COL = {
    pole: C('#4a4f55'), wood: C('#8a5a36'), metal: C('#3d4247'), bin: C('#3f5f3f'), glass: C('#9fc3d6'), roof: C('#5c6166'),
    sign: C('#f0c419'), post: C('#f08a1c'), green: C('#2f7d3a'), yellow: C('#e8c21c'), blue: C('#2d5fa8'), red: C('#c8312b'),
    white: C('#f2f2ee'), rack: C('#9aa0a6'), stripe: C('#f4f4f0')
  };
  // procedural lamps only along these streets
  const LAMP_ROADS = new Set(['trunk', 'primary', 'secondary', 'tertiary', 'unclassified', 'residential', 'living_street', 'road',
    'primary_link', 'secondary_link', 'tertiary_link', 'pedestrian']);
  const LAMP_STEP = 32;

  // Mesher: transformed copies of small template geometries into one non-indexed, vertex-coloured buffer
  class Mesher {
    constructor() { this.pos = []; this.nor = []; this.col = []; }
    part(geo, x, y, z, sx, sy, sz, ang, col) {
      const P = geo.attributes.position.array, N = geo.attributes.normal.array, c = Math.cos(ang), s = Math.sin(ang);
      for (let i = 0; i < P.length; i += 3) {
        const px = P[i] * sx, py = P[i + 1] * sy, pz = P[i + 2] * sz;
        this.pos.push(x + px * c + pz * s, y + py, z - px * s + pz * c);
        let nx = N[i] / sx, ny = N[i + 1] / sy, nz = N[i + 2] / sz; const l = Math.hypot(nx, ny, nz) || 1; nx /= l; ny /= l; nz /= l;
        this.nor.push(nx * c + nz * s, ny, -nx * s + nz * c); this.col.push(col.r, col.g, col.b);
      }
    }
    quad(a, b, c, d, n, col) {               // a b c d counter-clockwise seen from the normal side
      for (const v of [a, b, c, a, c, d]) { this.pos.push(v[0], v[1], v[2]); this.nor.push(n[0], n[1], n[2]); this.col.push(col.r, col.g, col.b); }
    }
    build(mat, order) {
      if (!this.pos.length) return null;
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.Float32BufferAttribute(this.pos, 3));
      g.setAttribute('normal', new THREE.Float32BufferAttribute(this.nor, 3));
      g.setAttribute('color', new THREE.Float32BufferAttribute(this.col, 3));
      g.computeBoundingSphere();
      const m = new THREE.Mesh(g, mat); m.castShadow = order === undefined; m.receiveShadow = true; m.renderOrder = order || 1;
      return m;
    }
  }
  CE.Mesher = Mesher;

  CE.StreetProps = class {
    constructor(scene, hf, U) {
      this.scene = scene; this.hf = hf; this.stats = { barriers: 0, props: 0, lamps: 0, procLamps: 0, zebras: 0 };
      this.box = new THREE.BoxGeometry(1, 1, 1).toNonIndexed();
      this.cyl = new THREE.CylinderGeometry(0.5, 0.5, 1, 8).toNonIndexed();
      this.mat = new THREE.MeshLambertMaterial({ vertexColors: true, side: THREE.DoubleSide });
      this.paint = new THREE.MeshLambertMaterial({ vertexColors: true, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -8 });
      // lamp heads glow at night (same night uniform as the windows)
      this.glow = new THREE.MeshLambertMaterial({ color: 0xfff4dc });
      this.glow.onBeforeCompile = sh => {
        sh.uniforms.uNight = U.uNight;
        sh.fragmentShader = sh.fragmentShader.replace('#include <common>', '#include <common>\nuniform float uNight;')
          .replace('#include <emissivemap_fragment>', '#include <emissivemap_fragment>\ntotalEmissiveRadiance += vec3(1.0, 0.82, 0.55) * uNight * 1.6;');
      };
      this._q = []; this._r = {};
    }

    // nearest road segment (optionally drivable only) within r metres: segment, distance, closest point
    near(x, z, r, carOnly) {
      let best = null, bd = r;
      for (const s of CE.roadSegs.query(x, z, r, this._q)) {
        if (carOnly && (!s.car || s.bridge)) continue;
        const d = CE.segDist(x, z, s.ax, s.az, s.bx, s.bz, this._r);
        if (d < bd) { bd = d; best = { s, d, x: this._r.x, z: this._r.z }; }
      }
      return best;
    }
    // turn local +z towards the nearest road
    facing(x, z) {
      const n = this.near(x, z, 30, false);
      return n && n.d > 0.05 ? Math.atan2(n.x - x, n.z - z) : CE.hash2(x, z) * 6.28;
    }
    solid(x, z, r, y0, h) { CE.walls.add({ ax: x - r, az: z, bx: x + r, bz: z, y0, y1: y0 + h }, x - r, z, x + r, z); }

    buildTile(d) {
      const solid = new Mesher(), glow = new Mesher(), paint = new Mesher();
      for (const b of d.br || []) this.barrier(b, solid);
      const pr = d.pr || {}, lamps = [];
      for (const [kind, list] of Object.entries(pr)) for (let i = 0; i < list.length; i += 2) {
        const x = list[i], z = list[i + 1];
        if (kind === 'zebra') { this.zebra(x, z, paint); continue; }
        if (kind === 'lamp') { lamps.push([x, z]); this.lamp(x, z, this.facing(x, z), solid, glow); this.stats.lamps++; continue; }
        this.prop(kind, x, z, solid); this.stats.props++;
      }
      this.streetLamps(d.r || [], lamps, solid, glow);
      for (const [m, mat, order] of [[solid, this.mat], [glow, this.glow], [paint, this.paint, 3]]) {
        const mesh = m.build(mat, order); if (mesh) this.scene.add(mesh);
      }
    }

    // a barrier way as a ribbon wall following the terrain, in pieces of at most 4 m
    barrier(b, M) {
      const [h0, t, col, postStep, lift] = BARRIER[b.k] || BARRIER.fence, h = b.h || h0, p = b.p, hf = this.hf;
      this.stats.barriers++;
      for (let i = 0; i + 3 < p.length; i += 2) {
        const ax = p[i], az = p[i + 1], bx = p[i + 2], bz = p[i + 3], L = Math.hypot(bx - ax, bz - az); if (L < 0.1) continue;
        const nx = -(bz - az) / L * t / 2, nz = (bx - ax) / L * t / 2, n = Math.ceil(L / 4);
        for (let k = 0; k < n; k++) {
          const x0 = ax + (bx - ax) * k / n, z0 = az + (bz - az) * k / n, x1 = ax + (bx - ax) * (k + 1) / n, z1 = az + (bz - az) * (k + 1) / n;
          const g0 = hf.sample(x0, z0), g1 = hf.sample(x1, z1), y0a = g0 + (lift ? lift * h : -0.3), y0b = g1 + (lift ? lift * h : -0.3);
          const ya = g0 + h, yb = g1 + h;
          const A = [x0 + nx, 0, z0 + nz], B = [x1 + nx, 0, z1 + nz], A2 = [x0 - nx, 0, z0 - nz], B2 = [x1 - nx, 0, z1 - nz];
          const ln = Math.hypot(nx, nz) || 1, N1 = [nx / ln, 0, nz / ln], N2 = [-nx / ln, 0, -nz / ln];
          M.quad([B[0], y0b, B[2]], [A[0], y0a, A[2]], [A[0], ya, A[2]], [B[0], yb, B[2]], N1, col);
          M.quad([A2[0], y0a, A2[2]], [B2[0], y0b, B2[2]], [B2[0], yb, B2[2]], [A2[0], ya, A2[2]], N2, col);
          M.quad([A[0], ya, A[2]], [A2[0], ya, A2[2]], [B2[0], yb, B2[2]], [B[0], yb, B[2]], [0, 1, 0], col);
          CE.walls.add({ ax: x0, az: z0, bx: x1, bz: z1, y0: Math.min(g0, g1) - 0.3, y1: Math.max(ya, yb) }, x0, z0, x1, z1);
        }
        if (postStep) for (let s = 0; s <= L; s += postStep) {
          const x = ax + (bx - ax) * s / L, z = az + (bz - az) * s / L, g = hf.sample(x, z);
          M.part(this.box, x, g + h / 2, z, 0.08, h, 0.08, 0, COL.metal);
        }
      }
    }

    lamp(x, z, ang, M, G) {
      const y = this.hf.sample(x, z), c = Math.cos(ang), s = Math.sin(ang);
      M.part(this.cyl, x, y + 3.5, z, 0.16, 7, 0.16, ang, COL.pole);
      M.part(this.box, x + s * 0.7, y + 6.95, z + c * 0.7, 0.07, 0.07, 1.5, ang, COL.pole);
      G.part(this.box, x + s * 1.45, y + 6.85, z + c * 1.45, 0.32, 0.12, 0.55, ang, COL.white);
      this.solid(x, z, 0.12, y, 7);
    }

    // Procedural (not from OSM): one lamp every ~32 m on the right side of lit streets, skipped near OSM lamps,
    // other roads, buildings and lamps already placed.
    streetLamps(roads, osmLamps, M, G) {
      const placed = osmLamps.slice(), q = [];
      const free = (x, z) => {
        for (const l of placed) if ((l[0] - x) ** 2 + (l[1] - z) ** 2 < 14 * 14) return false;
        for (const s of CE.roadSegs.query(x, z, 12, q)) if (CE.segDist(x, z, s.ax, s.az, s.bx, s.bz) < s.hw + 0.4) return false;
        for (const w of CE.walls.query(x, z, 4, q)) if (CE.segDist(x, z, w.ax, w.az, w.bx, w.bz) < 1.0) return false;
        return true;
      };
      for (const w of roads) {
        if (!LAMP_ROADS.has(w.k) || w.b || w.t) continue;
        const hw = (CE.ROAD[w.k] || [7])[0] / 2, p = w.p;
        let next = 10 + CE.hash2(p[0], p[1]) * 10;
        for (let i = 0, acc = 0; i + 3 < p.length; i += 2) {
          const ax = p[i], az = p[i + 1], bx = p[i + 2], bz = p[i + 3], L = Math.hypot(bx - ax, bz - az); if (L < 0.01) continue;
          const ex = (bx - ax) / L, ez = (bz - az) / L;
          while (next <= acc + L) {
            const t = next - acc, x = ax + ex * t - ez * (hw + 0.9), z = az + ez * t + ex * (hw + 0.9);   // right side
            if (free(x, z)) { placed.push([x, z]); this.lamp(x, z, Math.atan2(ez, -ex), M, G); this.stats.procLamps++; }
            next += LAMP_STEP;
          }
          acc += L;
        }
      }
    }

    prop(kind, x, z, M) {
      const hf = this.hf, box = this.box, cyl = this.cyl;
      let ang = this.facing(x, z);
      if (kind === 'bus') {                    // stops are often mapped on the road itself: move to the kerb, right side
        const n = this.near(x, z, 15, true);
        if (n && n.d < n.s.hw + 1.2) {
          const L = Math.hypot(n.s.bx - n.s.ax, n.s.bz - n.s.az) || 1, ex = (n.s.bx - n.s.ax) / L, ez = (n.s.bz - n.s.az) / L;
          x = n.x - ez * (n.s.hw + 2); z = n.z + ex * (n.s.hw + 2); ang = Math.atan2(ez, -ex);
        }
      }
      const y = hf.sample(x, z), c = Math.cos(ang), s = Math.sin(ang);
      const at = (ox, oz) => [x + ox * c + oz * s, z - ox * s + oz * c];   // local offset -> world
      const put = (g, ox, oy, oz, sx, sy, sz, col) => { const [px, pz] = at(ox, oz); M.part(g, px, y + oy, pz, sx, sy, sz, ang, col); };
      switch (kind) {
        case 'bench':
          put(box, 0, 0.45, 0, 1.8, 0.07, 0.45, COL.wood); put(box, 0, 0.75, -0.22, 1.8, 0.35, 0.05, COL.wood);
          put(box, -0.75, 0.22, 0, 0.07, 0.45, 0.42, COL.metal); put(box, 0.75, 0.22, 0, 0.07, 0.45, 0.42, COL.metal);
          break;
        case 'bin': put(cyl, 0, 0.4, 0, 0.5, 0.8, 0.5, COL.bin); break;
        case 'post': put(box, 0, 0.6, 0, 0.08, 1.2, 0.08, COL.pole); put(box, 0, 1.1, 0, 0.4, 0.55, 0.3, COL.post); break;
        case 'bike': for (let k = -2; k <= 2; k++) put(box, k * 0.6, 0.4, 0, 0.05, 0.8, 0.6, COL.rack); break;
        case 'bollard': put(cyl, 0, 0.45, 0, 0.2, 0.9, 0.2, COL.metal); this.solid(x, z, 0.1, y, 0.9); break;
        case 'gate':
          put(box, -2, 0.6, 0, 0.12, 1.2, 0.12, COL.metal); put(box, 2, 0.6, 0, 0.12, 1.2, 0.12, COL.metal);
          put(box, -1, 1.0, 0, 2, 0.1, 0.1, COL.red); put(box, 1, 1.0, 0, 2, 0.1, 0.1, COL.white);
          break;
        case 'recycle':
          put(box, -1.3, 0.7, 0, 1.2, 1.4, 1.0, COL.green); put(box, 0, 0.7, 0, 1.2, 1.4, 1.0, COL.yellow); put(box, 1.3, 0.7, 0, 1.2, 1.4, 1.0, COL.blue);
          { const [ax, az] = at(-1.9, 0), [bx, bz] = at(1.9, 0); CE.walls.add({ ax, az, bx, bz, y0: y, y1: y + 1.4 }, ax, az, bx, bz); }
          break;
        case 'bus':
          put(box, 0, 2.5, 0, 3.4, 0.1, 1.7, COL.roof); put(box, 0, 1.3, -0.8, 3.4, 2.2, 0.05, COL.glass);
          put(box, -1.7, 1.3, 0, 0.05, 2.2, 1.6, COL.glass); put(box, 1.7, 1.3, 0, 0.05, 2.2, 1.6, COL.glass);
          put(box, 0, 0.45, -0.6, 2.4, 0.06, 0.35, COL.wood);
          put(cyl, 2.4, 1.3, 0.6, 0.08, 2.6, 0.08, COL.pole); put(box, 2.4, 2.45, 0.6, 0.5, 0.5, 0.05, COL.sign);
          { const [ax, az] = at(-1.7, -0.8), [bx, bz] = at(1.7, -0.8); CE.walls.add({ ax, az, bx, bz, y0: y, y1: y + 2.5 }, ax, az, bx, bz); }
          break;
      }
    }

    // zebra stripes across the nearest drivable road (stripes run along the road, 0.5 m wide, 0.5 m apart)
    zebra(x, z, M) {
      const n = this.near(x, z, 6, true); if (!n) return;
      const s = n.s, L = Math.hypot(s.bx - s.ax, s.bz - s.az) || 1, ex = (s.bx - s.ax) / L, ez = (s.bz - s.az) / L, nx = -ez, nz = ex;
      const yOff = (CE.ROAD[s.kind] || [0, 0, 0.26])[2] + 0.02, hf = this.hf, count = Math.max(2, Math.floor(s.hw * 2 / 1.0));
      for (let k = 0; k < count; k++) {
        const o = -s.hw + 0.5 + k * 1.0 + 0.25;
        const P = (along, across) => { const px = n.x + ex * along + nx * (o + across), pz = n.z + ez * along + nz * (o + across); return [px, hf.sample(px, pz) + yOff, pz]; };
        M.quad(P(-1.5, -0.25), P(-1.5, 0.25), P(1.5, 0.25), P(1.5, -0.25), [0, 1, 0], COL.stripe);
      }
      this.stats.zebras++;
    }
  };
})(window.CE);
