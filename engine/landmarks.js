/* City engine – hand-made landmarks and driving routes (cities/<id>/landmarks.json, baked to data/landmarks.js).
   Each object type has its own builder (a small Factory registry: BUILD[type]); all solid parts are merged into one
   vertex-coloured mesh, signs get their own canvas-texture meshes. Routes are drawn as chevrons on the road and
   on the maps; the HUD shows the distance left. */
'use strict';
(function (CE) {
  const C = h => new THREE.Color(h);
  const DEG = Math.PI / 180;
  const DARK = C('#20262c'), GLASS = C('#2f4454'), TYRE = C('#1b1d1f'), STEEL = C('#8d969c'), WHITE = C('#f4f4f2');

  // local frame of an object: x = length axis (compass bearing `rot`), z = to its right, y up
  class Frame {
    constructor(o, hf) {
      this.x = o.x; this.z = o.z; this.y = hf.sample(o.x, o.z);
      this.ang = Math.PI / 2 - (o.rot || 0) * DEG; this.c = Math.cos(this.ang); this.s = Math.sin(this.ang);
    }
    at(lx, lz) { return [this.x + lx * this.c + lz * this.s, this.z - lx * this.s + lz * this.c]; }
  }

  CE.Landmarks = class {
    constructor(scene, hf, data) {
      this.scene = scene; this.hf = hf; this.data = data || { places: [], objects: [], routes: [] };
      this.mat = new THREE.MeshLambertMaterial({ vertexColors: true, side: THREE.DoubleSide });
      this.paint = new THREE.MeshLambertMaterial({ vertexColors: true, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -8 });
      const G = (g) => g.toNonIndexed();
      this.box = G(new THREE.BoxGeometry(1, 1, 1));
      this.cylX = G(new THREE.CylinderGeometry(0.5, 0.5, 1, 14).rotateZ(Math.PI / 2));        // axis along local x
      this.cylZ = G(new THREE.CylinderGeometry(0.5, 0.5, 1, 12).rotateX(Math.PI / 2));        // wheels
      this.cylY = G(new THREE.CylinderGeometry(0.5, 0.5, 1, 8));
      this.noseX = G(new THREE.ConeGeometry(0.5, 1, 14).rotateZ(-Math.PI / 2));               // tip towards +x
      this.tailX = G(new THREE.ConeGeometry(0.5, 1, 14).rotateZ(Math.PI / 2));                // tip towards -x
      this.ball = G(new THREE.SphereGeometry(0.5, 10, 6));
      const M = new CE.Mesher(), P = new CE.Mesher();
      for (const o of this.data.objects) {
        const build = BUILD[o.type];
        if (build) build.call(this, o, new Frame(o, hf), M, P); else console.warn('landmarks: unknown type', o.type);
      }
      for (const [m, mat, order] of [[M, this.mat], [P, this.paint, 3]]) { const mesh = m.build(mat, order); if (mesh) scene.add(mesh); }
      this.routes = this.data.routes.map(r => this.makeRoute(r));
      this.active = null;
    }

    place(id) { return this.data.places.find(p => p.id === id); }
    placeByKey(code) { return this.data.places.find(p => p.key === code); }
    route(id) { return this.routes.find(r => r.id === id); }

    // a box in the object frame: centre (lx, lz), bottom at height y0 above the object's ground, size along x/y/z
    part(M, F, geo, lx, y0, lz, sx, sy, sz, col, turn = 0) {
      const [x, z] = F.at(lx, lz); M.part(geo, x, F.y + y0 + sy / 2, z, sx, sy, sz, F.ang + turn, col);
    }
    walls(F, lx0, lz0, lx1, lz1, h) {                 // collision rectangle in the object frame
      const c = [F.at(lx0, lz0), F.at(lx1, lz0), F.at(lx1, lz1), F.at(lx0, lz1)];
      for (let i = 0; i < 4; i++) {
        const [ax, az] = c[i], [bx, bz] = c[(i + 1) % 4];
        CE.walls.add({ ax, az, bx, bz, y0: F.y - 1, y1: F.y + h }, ax, az, bx, bz);
      }
    }
    sign(F, text, colors, lx, y, lz, w, h) {
      const cv = document.createElement('canvas'); cv.width = 1024; cv.height = 256;
      const g = cv.getContext('2d');
      g.fillStyle = '#ffffff'; g.fillRect(0, 0, 1024, 256);
      g.font = 'bold 190px "Arial Rounded MT Bold", "Trebuchet MS", Arial, sans-serif'; g.textBaseline = 'middle';
      const chars = [...text], widths = chars.map(ch => g.measureText(ch).width), total = widths.reduce((a, b) => a + b, 0);
      let x = (1024 - total) / 2;
      chars.forEach((ch, i) => { g.fillStyle = colors[i % colors.length]; g.fillText(ch, x, 136); x += widths[i]; });
      const tex = new THREE.CanvasTexture(cv); tex.anisotropy = 4;
      const mat = new THREE.MeshBasicMaterial({ map: tex });
      for (const side of [1, -1]) {                   // readable from both sides
        const m = new THREE.Mesh(new THREE.PlaneGeometry(w, h), mat);
        const [px, pz] = F.at(lx, lz + side * 0.17);
        m.position.set(px, F.y + y, pz); m.rotation.y = F.ang + (side > 0 ? 0 : Math.PI);
        this.scene.add(m);
      }
    }

    // ---------------------------------------------------------------- routes
    makeRoute(r) {
      const p = r.p, pts = [], cum = [0];
      for (let i = 0; i < p.length; i += 2) pts.push([p[i], p[i + 1]]);
      for (let i = 1; i < pts.length; i++) cum.push(cum[i - 1] + Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]));
      // chevrons every 7 m, pointing along the route, just above the road surface
      const pos = [], step = 7, hw = 1.1, len = 1.6;
      let seg = 0;
      for (let d = 4; d < cum[cum.length - 1] - 2; d += step) {
        while (cum[seg + 1] < d) seg++;
        const [ax, az] = pts[seg], [bx, bz] = pts[seg + 1], L = cum[seg + 1] - cum[seg] || 1, t = (d - cum[seg]) / L;
        const fx = (bx - ax) / L, fz = (bz - az) / L, x = ax + (bx - ax) * t, z = az + (bz - az) * t, y = this.hf.sample(x, z) + 0.45;
        const rx = -fz, rz = fx;                       // right-hand normal
        const tip = [x + fx * len / 2, z + fz * len / 2], back = [x - fx * len / 2, z - fz * len / 2];
        for (const sgn of [1, -1]) {                   // two arms of the V, each a thin quad
          const ox = rx * hw * sgn, oz = rz * hw * sgn, w = 0.32;
          const a = [tip[0], tip[1]], b = [back[0] + ox, back[1] + oz];
          const nx = -(b[1] - a[1]), nz = b[0] - a[0], nl = Math.hypot(nx, nz) || 1, kx = nx / nl * w, kz = nz / nl * w;
          pos.push(a[0], y, a[1], b[0], y, b[1], b[0] + kx, y, b[1] + kz, a[0], y, a[1], b[0] + kx, y, b[1] + kz, a[0] + kx, y, a[1] + kz);
        }
      }
      const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
      const mesh = new THREE.Mesh(g, new THREE.MeshBasicMaterial({ color: 0x18e0ff, transparent: true, opacity: 0.9, side: THREE.DoubleSide, depthWrite: false }));
      mesh.renderOrder = 4; mesh.visible = false; this.scene.add(mesh);
      return { id: r.id, name: r.name, to: r.to, pts, cum, len: cum[cum.length - 1], mesh };
    }
    setActive(route) {
      if (this.active) this.active.mesh.visible = false;
      this.active = route || null;
      if (this.active) this.active.mesh.visible = true;
      return this.active;
    }
    // metres still to drive: from the closest point of the route to its end
    remaining(x, z) {
      const r = this.active; if (!r) return null;
      let best = 1e18, left = r.len, q = {};
      for (let i = 0; i + 1 < r.pts.length; i++) {
        const [ax, az] = r.pts[i], [bx, bz] = r.pts[i + 1], d = CE.segDist(x, z, ax, az, bx, bz, q);
        if (d < best) { best = d; left = r.len - r.cum[i] - Math.hypot(q.x - ax, q.z - az); }
      }
      return { left, off: best };
    }
  };

  // ---------------------------------------------------------------- object builders
  const BUILD = {
    // modern entrance building: storeys with window bands, a wider glass top floor, an overhanging roof slab, a sign
    entrance_tower(o, F, M) {
      const w = o.w, d = o.d, n = o.storeys, sh = o.storey, body = n * sh, wall = C(o.wall), glass = C(o.glass);
      this.part(M, F, this.box, 0, 0, 0, w, body, d, wall);
      for (let k = 0; k < n; k++) {
        const y = k * sh + (k ? 0.95 : 0.25), h = k ? 1.5 : 2.6;
        for (const s of [1, -1]) {
          this.part(M, F, this.box, 0, y, s * (d / 2 + 0.03), w * 0.84, h, 0.08, glass);
          this.part(M, F, this.box, s * (w / 2 + 0.03), y, 0, 0.08, h, d * 0.7, glass);
        }
      }
      const cw = w + 2.4, cd = d + 2.4, ch = 3.6, crown = C(o.crown);
      this.part(M, F, this.box, 0, body, 0, cw, ch, cd, crown);
      for (let x = -cw / 2; x <= cw / 2 + 0.01; x += 2.4)                        // mullions
        for (const s of [1, -1]) this.part(M, F, this.box, x, body, s * (cd / 2 + 0.04), 0.14, ch, 0.1, WHITE);
      this.part(M, F, this.box, 0, body + ch, 0, w + 5, 0.55, d + 5, C(o.slab));
      const top = body + ch + 0.55;
      this.part(M, F, this.cylY, w * 0.32, top, -d * 0.1, 0.25, 6, 0.25, STEEL);   // mast
      this.part(M, F, this.box, 0, top, d / 2 - 0.5, w * 0.62, 0.3, 0.3, STEEL);   // sign frame
      for (const x of [-w * 0.25, w * 0.25]) this.part(M, F, this.box, x, top, d / 2 - 0.5, 0.18, 0.5, 0.18, STEEL);
      if (o.sign) this.sign(F, o.sign, o.sign_letters || ['#e5332a'], 0, top + 0.5 + 1.25, d / 2 - 0.5, w * 0.62, 2.5);
      this.walls(F, -w / 2, -d / 2, w / 2, d / 2, top);
    },
    // rooflight strips along a hall roof
    skylights(o, F, M) {
      const col = C(o.color), frame = C('#d9dcdf');
      for (const s of [1, -1]) {
        this.part(M, F, this.box, 0, o.base, s * o.gap / 2, o.len, 0.35, o.width + 0.5, frame);
        this.part(M, F, this.box, 0, o.base + 0.35, s * o.gap / 2, o.len - 0.6, 0.45, o.width, col);
        this.part(M, F, this.box, 0, o.base + 0.8, s * o.gap / 2, o.len - 0.6, 0.25, o.width * 0.4, col);
      }
    },
    // a parked airliner on its landing gear (or a bare fuselage when span is 0)
    airliner(o, F, M) {
      const L = o.len, r = L * 0.075, body = C(o.body), stripe = C(o.stripe), fin = C(o.fin);
      const wings = o.span > 0, y0 = wings ? 1.1 : 0.45, yc = y0 + r;           // fuselage bottom / centre
      const B = (geo, lx, y, lz, sx, sy, sz, col, turn) => this.part(M, F, geo, lx, y, lz, sx, sy, sz, col, turn);
      B(this.cylX, 0, y0, 0, L * 0.7, 2 * r, 2 * r, body);
      B(this.noseX, L * 0.35 + L * 0.06, y0, 0, L * 0.12, 2 * r, 2 * r, body);
      B(this.tailX, -L * 0.35 - L * 0.08, y0 + r * 0.25, 0, L * 0.16, 1.5 * r, 1.5 * r, body);
      for (const s of [1, -1]) {
        B(this.box, -L * 0.02, yc - r * 0.15, s * r * 0.97, L * 0.7, r * 0.22, 0.06, stripe);     // cheat line
        B(this.box, -L * 0.02, yc + r * 0.25, s * r * 0.9, L * 0.6, r * 0.14, 0.06, DARK);       // windows
      }
      B(this.box, L * 0.38, yc + r * 0.35, 0, 0.6, r * 0.3, r * 1.3, DARK);                     // cockpit
      if (wings) {
        const chord = L * 0.17, half = o.span / 2;
        for (const s of [1, -1]) {
          B(this.box, -L * 0.04 - half * 0.18, yc - r * 0.6, s * (r + half / 2), chord, 0.3, half, body, s * 0.32);
          if (o.engines === 'wing') B(this.cylX, L * 0.04 - half * 0.1, yc - r * 1.3, s * half * 0.45, L * 0.13, 1.1, 1.1, C('#d9dbdc'));
        }
        const gear = [[L * 0.28, 0], [-L * 0.05, r * 1.4], [-L * 0.05, -r * 1.4]];
        for (const [gx, gz] of gear) { B(this.cylY, gx, 0.45, gz, 0.18, y0 - 0.2, 0.18, STEEL); B(this.cylZ, gx, 0, gz, 0.8, 0.8, 0.45, TYRE); }
      } else {
        for (const gx of [-L * 0.25, L * 0.2]) B(this.box, gx, 0, 0, 1.2, y0 + 0.2, r * 1.6, C('#7c7f80'));   // stands
      }
      if (o.engines === 'rear') for (const s of [1, -1]) B(this.cylX, -L * 0.3, yc + r * 0.1, s * (r + 0.55), L * 0.16, 1.15, 1.15, C('#e6e7e6'));
      const fh = L * 0.2, fc = L * 0.15, fx = -L * 0.42;
      B(this.box, fx, yc + r * 0.6, 0, fc, fh, 0.26, fin);
      B(this.box, fx - fc * 0.2, yc + r * 0.6 + fh * 0.6, 0, fc * 0.75, fh * 0.4, 0.27, fin);
      if (o.fin_flag) {                              // white-blue-red bands on the fin
        const band = fh * 0.18;
        [['#ffffff', 0.72], ['#1f4e9c', 0.54], ['#c8312b', 0.36]].forEach(([col, k]) =>
          B(this.box, fx - fc * 0.05, yc + r * 0.6 + fh * k, 0, fc * 0.8, band, 0.3, C(col)));
      }
      const tailY = o.tail === 't' ? yc + r * 0.6 + fh - 0.15 : yc + r * 0.3, ts = L * 0.42;
      B(this.box, fx - fc * 0.15, tailY, 0, fc * 0.7, 0.22, ts, o.tail === 't' ? fin : body);
      this.walls(F, -L * 0.5, -r, L * 0.45, r, yc + r);
    },
    // vintage fire engine with two water tanks
    fire_truck(o, F, M) {
      const red = C(o.color), B = (geo, lx, y, lz, sx, sy, sz, col) => this.part(M, F, geo, lx, y, lz, sx, sy, sz, col);
      B(this.box, 0, 0.75, 0, 8.4, 0.5, 2.3, DARK);
      B(this.box, 3.3, 1.2, 0, 1.9, 2.0, 2.4, red);
      B(this.box, 4.27, 2.05, 0, 0.06, 0.8, 2.1, GLASS);
      B(this.box, 3.9, 0.7, 0, 1.0, 0.7, 2.45, red);
      for (const tx of [-0.4, -2.9]) {
        B(this.cylX, tx, 1.3, 0, 2.4, 2.0, 2.0, red);
        B(this.ball, tx, 2.9, 0, 1.0, 0.7, 1.0, red);
      }
      B(this.box, 1.4, 1.25, 0, 1.3, 1.4, 2.3, C('#c9cdd0'));        // gas bottle rack
      B(this.box, 1.0, 2.75, 0, 0.12, 0.12, 2.0, STEEL);              // water cannon
      for (const wx of [3.1, -1.6, -3.0]) for (const s of [1, -1]) B(this.cylZ, wx, 0.05, s * 1.05, 1.15, 1.15, 0.45, TYRE);
      this.walls(F, -4.2, -1.2, 4.3, 1.2, 3.3);
    },
    // steel scaffold tower: corner posts, rings every 2.5 m and a top platform
    lattice_tower(o, F, M) {
      const h = o.h, w = o.w, col = C(o.color);
      for (const sx of [1, -1]) for (const sz of [1, -1]) this.part(M, F, this.box, sx * w / 2, 0, sz * w / 2, 0.22, h, 0.22, col);
      for (let y = 2.5; y < h; y += 2.5) for (const s of [1, -1]) {
        this.part(M, F, this.box, 0, y, s * w / 2, w, 0.14, 0.14, col);
        this.part(M, F, this.box, s * w / 2, y, 0, 0.14, 0.14, w, col);
      }
      this.part(M, F, this.box, 0, h, 0, w + 0.6, 0.25, w + 0.6, col);
      for (let y = 0.6; y < h; y += 2.5) this.part(M, F, this.box, 0, y, 0, w * 0.8, 0.12, 1.0, STEEL);   // stair landings
      this.walls(F, -w / 2, -w / 2, w / 2, w / 2, h);
    },
    // asphalt with two rows of painted bays, following the terrain
    parking(o, F, M, P) {
      const asphalt = C('#55585c'), line = C(o.color), hf = this.hf, cell = 4;
      const q = (lx0, lz0, lx1, lz1, lift, col) => {
        const pts = [[lx0, lz0], [lx1, lz0], [lx1, lz1], [lx0, lz1]].map(([a, b]) => { const [x, z] = F.at(a, b); return [x, hf.sample(x, z) + lift, z]; });
        P.quad(pts[0], pts[3], pts[2], pts[1], [0, 1, 0], col);
      };
      for (let a = -o.w / 2; a < o.w / 2 - 0.01; a += cell) for (let b = -o.d / 2; b < o.d / 2 - 0.01; b += cell)
        q(a, b, Math.min(a + cell, o.w / 2), Math.min(b + cell, o.d / 2), 0.12, asphalt);
      for (const row of [-1, 1]) for (let a = -o.w / 2 + 1; a <= o.w / 2 - 1; a += o.bay)
        q(a - 0.06, row * o.d / 4 - 2.5, a + 0.06, row * o.d / 4 + 2.5, 0.16, line);
    }
  };
})(window.CE);
