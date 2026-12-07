/* City engine – road traffic: cars that drive along the OSM road graph (CE.graph) in the right-hand lane.
   - Each car follows graph links node to node, picks the next link at a junction (bigger and straighter roads are
     more likely, no U-turns unless it is a dead end) and rounds the corner with a Bezier curve.
   - Speed: by road kind, slower before sharp turns, and it keeps its distance to the car ahead (also the player's).
   - Cars appear in a ring around the player (out of the near view) and vanish far behind, so the number stays fixed.
   - All cars of one body type are one InstancedMesh (one draw call); the player's car bumps into them. */
'use strict';
(function (CE) {
  // road kind -> [cruise speed m/s, choice weight at junctions]
  const KIND = {
    motorway: [27, 4], trunk: [22, 4], primary: [14, 3], secondary: [13.9, 2.6], tertiary: [12.5, 2],
    motorway_link: [16, 2], trunk_link: [14, 2], primary_link: [11, 2], secondary_link: [11, 1.8], tertiary_link: [10, 1.5],
    unclassified: [11, 1.2], residential: [9, 1], road: [8, 0.8], living_street: [4.5, 0.4], service: [5, 0.12]
  };
  const COLORS = ['#f2f2f0', '#f2f2f0', '#c9ccd0', '#b5b9bd', '#6f7378', '#2a2c30', '#1f2c4f', '#8c1f1f', '#2f4a3a', '#d8cdb5', '#5d7fa6', '#b04a2a', '#3c5c8c'];
  // body types: size and geometry proportions (Strategy by table)
  const TYPES = {
    car: { len: 4.3, wid: 1.78, hgt: 1.45, cab: 0.5, cabZ: -0.05, weight: 0.86 },
    van: { len: 5.0, wid: 1.95, hgt: 2.2, cab: 0.78, cabZ: -0.08, weight: 0.14 }
  };
  const ACC = 2.6, BRAKE = 6, GAP = 6.5, LOOK = 32;

  // one merged, vertex-coloured car body: white parts take the per-instance colour, dark parts stay dark
  function bodyGeometry(T) {
    const pos = [], nor = [], col = [];
    const add = (geo, x, y, z, c) => {
      geo = geo.toNonIndexed(); geo.translate(x, y, z);
      const P = geo.attributes.position.array, N = geo.attributes.normal.array;
      for (let i = 0; i < P.length; i += 3) { pos.push(P[i], P[i + 1], P[i + 2]); nor.push(N[i], N[i + 1], N[i + 2]); col.push(c[0], c[1], c[2]); }
    };
    const W = [1, 1, 1], GLASS = [0.12, 0.15, 0.19], DARK = [0.08, 0.08, 0.09], BUMP = [0.25, 0.25, 0.26];
    const low = T.hgt * 0.45, cabH = T.hgt - low - 0.35, cabL = T.len * T.cab;
    add(new THREE.BoxGeometry(T.wid, low, T.len), 0, 0.35 + low / 2, 0, W);
    add(new THREE.BoxGeometry(T.wid * 0.9, cabH, cabL), 0, 0.35 + low + cabH / 2, T.len * T.cabZ, GLASS);
    add(new THREE.BoxGeometry(T.wid * 0.92, 0.08, cabL * 0.96), 0, T.hgt + 0.02, T.len * T.cabZ, W);
    for (const s of [1, -1]) add(new THREE.BoxGeometry(T.wid * 1.01, 0.18, 0.12), 0, 0.42, s * T.len / 2, BUMP);
    for (const [sx, sz] of [[-1, 1], [1, 1], [-1, -1], [1, -1]])
      add(new THREE.CylinderGeometry(0.33, 0.33, 0.22, 10).rotateZ(Math.PI / 2), sx * T.wid / 2, 0.33, sz * T.len * 0.32, DARK);
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
    g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
    g.computeBoundingSphere();
    return g;
  }

  // lane centre offset to the right of the link direction (one-way streets: the middle)
  const laneOff = L => L.ow ? 0 : CE.clamp(L.hw * 0.45, 1.2, 2.2);
  const quad = (a, b, c, u) => (1 - u) * (1 - u) * a + 2 * (1 - u) * u * b + u * u * c;

  class Agent {
    constructor(type, color) { this.type = type; this.T = TYPES[type]; this.color = color; this.v = 0; this.y = 0; this.pitch = 0; this.stuck = 0; this.ghost = 0; this.bump = 0; }
    place(A, L, t) { this.prevA = null; this.prevL = null; this.A = A; this.L = L; this.t = t; this.N = null; }
  }

  CE.Traffic = class {
    constructor(scene, hf, n) {
      this.scene = scene; this.hf = hf; this.max = n; this.agents = []; this.enabled = true; this.filled = false;
      this.mat = new THREE.MeshLambertMaterial({ vertexColors: true });
      this.meshes = {};
      for (const [k, T] of Object.entries(TYPES)) {
        const m = new THREE.InstancedMesh(bodyGeometry(T), this.mat, n);
        m.setColorAt(0, new THREE.Color());        // creates the colour buffer: must run while count is still n
        m.instanceMatrix.setUsage(THREE.DynamicDrawUsage); m.instanceColor.setUsage(THREE.DynamicDrawUsage);
        m.count = 0; m.castShadow = true; m.frustumCulled = false; scene.add(m); this.meshes[k] = m;
      }
      this.dummy = new THREE.Object3D(); this.dummy.rotation.order = 'YXZ'; this.col = new THREE.Color();
      this.grid = new Map(); this.rand = CE.rng(20261207);
    }

    // ------------------------------------------------------------ geometry along the route
    // point and direction on link L (from node A) at distance s, in the lane
    onLink(A, L, s, out) {
      const B = L.to, dx = (B.x - A.x) / L.len, dz = (B.z - A.z) / L.len, o = laneOff(L);
      out.x = A.x + dx * s - dz * o; out.z = A.z + dz * s + dx * o; out.fx = dx; out.fz = dz; return out;
    }
    cornerLen(L, N) { return N ? Math.min(6, L.len * 0.45, N.len * 0.45) : 0; }
    // Bezier through the corner at the end of link L (from A) into link N
    corner(A, L, N, u, out) {
      const c = this.cornerLen(L, N), B = L.to, p0 = this.onLink(A, L, L.len - c, {}), p2 = this.onLink(B, N, c, {});
      const d = Math.max(0, p0.fx * p2.fx + p0.fz * p2.fz), oL = laneOff(L), oN = laneOff(N);
      const cx = B.x + (-p0.fz * oL - p2.fz * oN) / (1 + d), cz = B.z + (p0.fx * oL + p2.fx * oN) / (1 + d);
      out.x = quad(p0.x, cx, p2.x, u); out.z = quad(p0.z, cz, p2.z, u);
      const tx = 2 * (1 - u) * (cx - p0.x) + 2 * u * (p2.x - cx), tz = 2 * (1 - u) * (cz - p0.z) + 2 * u * (p2.z - cz), tl = Math.hypot(tx, tz) || 1;
      out.fx = tx / tl; out.fz = tz / tl; return out;
    }
    pose(a, out) {
      const cEnd = this.cornerLen(a.L, a.N), cStart = a.prevL ? this.cornerLen(a.prevL, a.L) : 0;
      if (a.N && a.t > a.L.len - cEnd) return this.corner(a.A, a.L, a.N, (a.t - (a.L.len - cEnd)) / (2 * cEnd), out);
      if (a.prevL && a.t < cStart) return this.corner(a.prevA, a.prevL, a.L, 0.5 + a.t / (2 * cStart), out);
      return this.onLink(a.A, a.L, a.t, out);
    }

    // ------------------------------------------------------------ choices
    pickNext(A, L) {
      const B = L.to, dx = (B.x - A.x) / L.len, dz = (B.z - A.z) / L.len;
      let total = 0; const opts = [];
      for (const N of B.links) {
        if (N.to === A) continue;
        const k = KIND[N.kind]; if (!k) continue;
        const ex = (N.to.x - B.x) / N.len, ez = (N.to.z - B.z) / N.len, dot = dx * ex + dz * ez;
        const w = k[1] * (0.35 + Math.max(0, dot) * 1.6);
        opts.push([N, w]); total += w;
      }
      if (!opts.length) return B.links.find(N => N.to === A && KIND[N.kind]) || null;    // dead end: turn back
      let r = this.rand() * total;
      for (const [N, w] of opts) if ((r -= w) <= 0) return N;
      return opts[opts.length - 1][0];
    }
    cruise(L) { return (KIND[L.kind] || KIND.residential)[0]; }

    // ------------------------------------------------------------ spawning
    spawn(fx, fz, r0, r1) {
      const ids = CE.graph.ids; if (!ids.length) return false;
      for (let tries = 0; tries < 30; tries++) {
        const nd = CE.graph.nodes.get(ids[Math.floor(this.rand() * ids.length)]), d = Math.hypot(nd.x - fx, nd.z - fz);
        if (d < r0 || d > r1) continue;
        const links = nd.links.filter(L => KIND[L.kind] && L.kind !== 'service' && L.kind !== 'living_street' && L.len > 8);
        if (!links.length) continue;
        const L = links[Math.floor(this.rand() * links.length)], t = this.rand() * L.len * 0.6, p = this.onLink(nd, L, t, {});
        if (this.near(p.x, p.z, 12).length) continue;
        const type = this.rand() < TYPES.van.weight ? 'van' : 'car';
        const a = new Agent(type, COLORS[Math.floor(this.rand() * COLORS.length)]);
        a.place(nd, L, t); a.N = this.pickNext(nd, L); a.v = this.cruise(L) * 0.7;
        a.x = p.x; a.z = p.z; a.fx = p.fx; a.fz = p.fz; a.y = this.groundY(p.x, p.z, this.hf.sample(p.x, p.z), L);
        this.agents.push(a); this.addToGrid(a);
        return true;
      }
      return false;
    }
    groundY(x, z, y, L) {
      const g = this.hf.sample(x, z);
      if (!L.bridge) return g;
      const d = CE.deckAt(x, z, y); return d !== null && d > g ? d : g;
    }

    // ------------------------------------------------------------ neighbours
    cell(x, z) { return Math.floor(x / 25) * 100003 + Math.floor(z / 25); }
    addToGrid(a) { const k = this.cell(a.x, a.z); let l = this.grid.get(k); if (!l) this.grid.set(k, l = []); l.push(a); }
    near(x, z, r) {
      const out = [];
      for (let cx = Math.floor((x - r) / 25); cx <= Math.floor((x + r) / 25); cx++)
        for (let cz = Math.floor((z - r) / 25); cz <= Math.floor((z + r) / 25); cz++) {
          const l = this.grid.get(cx * 100003 + cz); if (!l) continue;
          for (const a of l) if (Math.abs(a.x - x) < r && Math.abs(a.z - z) < r) out.push(a);
        }
      return out;
    }
    // free distance ahead of agent a (other cars and the player), Infinity when the road is clear
    gapAhead(a, players) {
      let best = Infinity;
      const test = (x, z, len) => {
        const rx = x - a.x, rz = z - a.z, ahead = rx * a.fx + rz * a.fz;
        if (ahead <= 0 || ahead > LOOK) return;
        const lat = Math.abs(rx * a.fz - rz * a.fx);
        if (lat < 2.3) best = Math.min(best, ahead - (len + a.T.len) / 2);
      };
      if (a.ghost <= 0) for (const o of this.near(a.x, a.z, LOOK)) if (o !== a) test(o.x, o.z, o.T.len);
      for (const p of players) test(p.x, p.z, p.T.len);
      return best;
    }

    // ------------------------------------------------------------ per frame
    // players: the player's car and, on foot, the person (cars keep their distance to both)
    update(dt, focus, players) {
      if (!this.enabled) return;
      dt = Math.min(dt, 0.05);
      const fx = focus.x, fz = focus.z;
      // keep the number of cars: drop far ones, add new ones in a ring out of the near view
      this.agents = this.agents.filter(a => Math.hypot(a.x - fx, a.z - fz) < 460);
      const inner = this.filled ? 170 : 25;
      for (let i = 0; i < 3 && this.agents.length < this.max; i++) if (!this.spawn(fx, fz, inner, 380)) break;
      if (this.agents.length >= this.max * 0.9) this.filled = true;

      const p = {};
      for (const a of this.agents) {
        // target speed: cruise, slow down before a sharp turn, keep the gap to the car ahead
        let target = this.cruise(a.L);
        if (a.N) {
          const ex = (a.N.to.x - a.L.to.x) / a.N.len, ez = (a.N.to.z - a.L.to.z) / a.N.len;
          const dx = (a.L.to.x - a.A.x) / a.L.len, dz = (a.L.to.z - a.A.z) / a.L.len, dot = dx * ex + dz * ez;
          const vTurn = 3.5 + (Math.min(target, this.cruise(a.N)) - 3.5) * Math.pow((dot + 1) / 2, 2);
          target = Math.min(target, Math.sqrt(vTurn * vTurn + 2 * 3 * Math.max(0, a.L.len - a.t)));
        } else target = Math.min(target, Math.sqrt(2 * 3 * Math.max(0, a.L.len - a.t - 2)));
        const gap = this.gapAhead(a, players) - GAP * 0.5;
        if (gap < Infinity) target = Math.min(target, Math.max(0, gap) * 0.8);
        if (a.bump > 0) { a.bump -= dt; target = 0; }
        a.v = a.v < target ? Math.min(target, a.v + ACC * dt) : Math.max(target, a.v - BRAKE * dt);
        // stuck behind another stuck car (crossing traffic): let it creep through after a while
        if (a.v < 0.3 && a.bump <= 0) { if ((a.stuck += dt) > 7) { a.ghost = 2.5; a.stuck = 0; } } else a.stuck = 0;
        if (a.ghost > 0) a.ghost -= dt;
        // move along the links
        a.t += a.v * dt;
        while (a.t >= a.L.len) {
          if (!a.N) { a.t = a.L.len; a.v = 0; a.dead = true; break; }
          a.t -= a.L.len; a.prevA = a.A; a.prevL = a.L; a.A = a.L.to; a.L = a.N; a.N = this.pickNext(a.A, a.L);
        }
        this.pose(a, p);
        a.x = p.x; a.z = p.z; a.fx = p.fx; a.fz = p.fz;
        const yf = this.groundY(a.x + a.fx * 1.6, a.z + a.fz * 1.6, a.y, a.L), yb = this.groundY(a.x - a.fx * 1.6, a.z - a.fz * 1.6, a.y, a.L);
        a.y = (yf + yb) / 2 - 0.02; a.pitch += (Math.atan2(yb - yf, 3.2) - a.pitch) * Math.min(1, dt * 8);
      }
      this.agents = this.agents.filter(a => !a.dead);
      this.grid.clear(); for (const a of this.agents) this.addToGrid(a);
      this.draw();
    }

    draw() {
      const counts = { car: 0, van: 0 }, d = this.dummy;
      for (const a of this.agents) {
        const m = this.meshes[a.type], i = counts[a.type]++;
        d.position.set(a.x, a.y, a.z); d.rotation.set(a.pitch, Math.atan2(a.fx, a.fz), 0); d.updateMatrix();
        m.setMatrixAt(i, d.matrix); m.setColorAt(i, this.col.set(a.color));
      }
      for (const [k, m] of Object.entries(this.meshes)) {
        m.count = counts[k]; m.instanceMatrix.needsUpdate = true; if (m.instanceColor) m.instanceColor.needsUpdate = true;
      }
    }

    // the player's car against the traffic: push it out like a wall, and the hit car stops for a moment
    collide(car) {
      if (!this.enabled) return 0;
      let hit = 0;
      for (const a of this.near(car.x, car.z, 8)) {
        if (Math.abs(car.y - a.y) > 2.5) continue;
        const h = a.T.len / 2 - a.T.wid / 2, ax = a.x - a.fx * h, az = a.z - a.fz * h, bx = a.x + a.fx * h, bz = a.z + a.fz * h, R = car.r + a.T.wid / 2;
        for (let k = 0; k < car.nc; k++) {
          const off = (k / (car.nc - 1) - 0.5) * (car.T.len - car.T.wid), px = car.x + Math.sin(car.th) * off, pz = car.z + Math.cos(car.th) * off, q = {};
          const dd = CE.segDist(px, pz, ax, az, bx, bz, q);
          if (dd >= R || dd < 1e-6) continue;
          const nx = (px - q.x) / dd, nz = (pz - q.z) / dd, pen = R - dd;
          car.x += nx * pen; car.z += nz * pen;
          const vn = car.vx * nx + car.vz * nz;
          if (vn < 0) { car.vx -= nx * vn * 1.3; car.vz -= nz * vn * 1.3; car.vx *= 0.8; car.vz *= 0.8; hit = Math.max(hit, -vn); }
          a.bump = 2.5; a.v *= 0.3;
        }
      }
      return hit;
    }

    setEnabled(on) {
      this.enabled = on;
      if (!on) { this.agents = []; this.grid.clear(); this.filled = false; this.draw(); }
      return on;
    }
  };
})(window.CE);
