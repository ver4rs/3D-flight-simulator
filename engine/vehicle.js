/* City engine – vehicles: arcade car physics (no physics engine) and a low-poly car mesh.
   Velocity is split into forward and sideways parts; grip removes the sideways part, the handbrake
   lowers grip (drift), slopes add gravity, and the body is a row of circles pushed out of walls. */
'use strict';
(function (CE) {
  // vehicle types as data (Strategy by table): size, mass, acceleration, top speed (m/s), grip, steering
  CE.VEHICLES = {
    hatch: { len: 4.0, wid: 1.75, hgt: 1.45, acc: 7.5, max: 46, grip: 7.5, steer: 2.3, color: '#c0392b' },
    sedan: { len: 4.6, wid: 1.8, hgt: 1.45, acc: 8.5, max: 54, grip: 7.0, steer: 2.1, color: '#2e5c9e' },
    van:   { len: 5.2, wid: 2.0, hgt: 2.3, acc: 5.5, max: 38, grip: 6.0, steer: 1.8, color: '#e8e8e8' }
  };

  function carMesh(T, color) {
    const g = new THREE.Group(), body = new THREE.MeshLambertMaterial({ color, flatShading: true });
    const dark = new THREE.MeshLambertMaterial({ color: 0x1d1f22 }), glass = new THREE.MeshLambertMaterial({ color: 0x223344 });
    const lamp = new THREE.MeshBasicMaterial({ color: 0xfff3c4 }), rear = new THREE.MeshBasicMaterial({ color: 0xb01818 });
    const box = (w, h, d, m, x, y, z) => { const b = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), m); b.position.set(x, y, z); b.castShadow = true; g.add(b); return b; };
    const low = T.hgt * 0.45;
    box(T.wid, low, T.len, body, 0, 0.35 + low / 2, 0);
    const cabLen = T.hgt > 2 ? T.len * 0.75 : T.len * 0.5, cabZ = T.hgt > 2 ? -T.len * 0.1 : -T.len * 0.05;
    box(T.wid * 0.9, T.hgt - low - 0.35, cabLen, glass, 0, 0.35 + low + (T.hgt - low - 0.35) / 2, cabZ);
    box(T.wid * 0.92, 0.06, cabLen * 0.96, body, 0, T.hgt + 0.02, cabZ);
    box(0.4, 0.14, 0.05, lamp, -T.wid * 0.3, 0.35 + low * 0.7, T.len / 2 + 0.01); box(0.4, 0.14, 0.05, lamp, T.wid * 0.3, 0.35 + low * 0.7, T.len / 2 + 0.01);
    box(0.4, 0.14, 0.05, rear, -T.wid * 0.3, 0.35 + low * 0.7, -T.len / 2 - 0.01); box(0.4, 0.14, 0.05, rear, T.wid * 0.3, 0.35 + low * 0.7, -T.len / 2 - 0.01);
    const wheels = [];
    for (const [sx, sz] of [[-1, 1], [1, 1], [-1, -1], [1, -1]]) {
      const w = new THREE.Mesh(new THREE.CylinderGeometry(0.34, 0.34, 0.24, 10), dark);
      w.rotation.z = Math.PI / 2; const piv = new THREE.Group(); piv.position.set(sx * T.wid / 2, 0.34, sz * T.len * 0.32); piv.add(w); g.add(piv); wheels.push(piv);
    }
    g.userData.wheels = wheels;
    return g;
  }

  CE.Car = class {
    constructor(type, x, z, th, hf) {
      this.T = CE.VEHICLES[type]; this.hf = hf;
      this.mesh = carMesh(this.T, this.T.color);
      this.x = x; this.z = z; this.th = th; this.vx = 0; this.vz = 0; this.vy = 0; this.vf = 0;
      this.y = this.groundAt(x, z, hf.sample(x, z) + 1); this.steer = 0; this.air = false; this.spin = 0;
      this.r = this.T.wid / 2; this.nc = Math.max(2, Math.ceil(this.T.len / this.T.wid));
      this.input = { thr: 0, brk: 0, steer: 0, hb: 0 };
      this.pitch = 0; this.roll = 0;
      this.sync(0);
    }
    groundAt(x, z, y) { const g = this.hf.sample(x, z), d = CE.deckAt(x, z, y); return d !== null && d > g ? d : g; }
    get speed() { return this.vf; }

    // push the body (a row of circles) out of building walls; returns the hardest impact speed
    collide() {
      let hit = 0; const q = [];
      for (let k = 0; k < this.nc; k++) {
        const off = (k / (this.nc - 1) - 0.5) * (this.T.len - this.T.wid);
        let px = this.x + Math.sin(this.th) * off, pz = this.z + Math.cos(this.th) * off;
        for (const w of CE.walls.query(px, pz, this.r + 1, q)) {
          if (this.y > w.y1 || this.y + 1.5 < w.y0) continue;      // above a low building or below it on a bridge
          const ex = w.bx - w.ax, ez = w.bz - w.az, L2 = ex * ex + ez * ez || 1e-9;
          const t = CE.clamp(((px - w.ax) * ex + (pz - w.az) * ez) / L2, 0, 1);
          const dx = px - (w.ax + ex * t), dz = pz - (w.az + ez * t), d = Math.hypot(dx, dz);
          if (d >= this.r || d < 1e-6) continue;
          const nx = dx / d, nz = dz / d, pen = this.r - d;
          this.x += nx * pen; this.z += nz * pen; px += nx * pen; pz += nz * pen;
          const vn = this.vx * nx + this.vz * nz;
          if (vn < 0) { this.vx -= nx * vn * 1.3; this.vz -= nz * vn * 1.3; this.vx *= 0.85; this.vz *= 0.85; hit = Math.max(hit, -vn); }
        }
      }
      return hit;
    }

    step(dt) {
      const T = this.T, I = this.input, SUB = 3, h = dt / SUB; let hit = 0;
      this.steer += (I.steer - this.steer) * Math.min(1, dt * 6);
      for (let s = 0; s < SUB; s++) {
        const fx = Math.sin(this.th), fz = Math.cos(this.th), rx = -fz, rz = fx;
        let vf = this.vx * fx + this.vz * fz, vr = this.vx * rx + this.vz * rz;
        if (!this.air) {
          if (I.thr) vf += (vf < -0.5 ? 22 : T.acc * (1 - vf / T.max)) * h * I.thr;
          if (I.brk) vf = vf > 0.5 ? Math.max(0, vf - 24 * h) : Math.max(-10, vf - 8 * h);
          vf -= vf * 0.08 * h;                                           // air and rolling resistance
          if (!I.thr && !I.brk) vf -= Math.sign(vf) * Math.min(Math.abs(vf), 1.2 * h);
          if (I.hb) vf -= Math.sign(vf) * Math.min(Math.abs(vf), 5 * h);
          const gf = this.groundAt(this.x + fx * 1.6, this.z + fz * 1.6, this.y), gb = this.groundAt(this.x - fx * 1.6, this.z - fz * 1.6, this.y);
          vf -= 9.8 * CE.clamp((gf - gb) / 3.2, -0.6, 0.6) * h;        // slopes
          vr *= Math.exp(-(I.hb ? 1.2 : T.grip) * h);                   // grip: the handbrake lets the tail slide
          const sp = Math.abs(vf);
          this.th += this.steer * T.steer * Math.min(1, sp / 4) / (1 + sp / 25) * Math.sign(vf) * (I.hb ? 1.4 : 1) * h;
        }
        this.vx = fx * vf + rx * vr; this.vz = fz * vf + rz * vr; this.vf = vf; this.slip = Math.abs(vr);
        this.x += this.vx * h; this.z += this.vz * h;
        hit = Math.max(hit, this.collide());
      }
      // vertical: follow the ground, fly off crests, land without bouncing
      const g = this.groundAt(this.x, this.z, this.y);
      if (this.air) { this.vy -= 18 * dt; this.y += this.vy * dt; if (this.y <= g) { this.y = g; this.air = false; this.vy = 0; } }
      else {
        const gv = (g - this.y) / Math.max(dt, 1e-3);
        if (gv < -6 && Math.abs(this.vf) > 12) { this.air = true; this.vy = this.prevVy || 0; this.y += this.vy * dt; }
        else { this.prevVy = gv; this.y = g; }
      }
      this.sync(dt);
      return hit;
    }

    sync(dt) {
      const T = this.T, fx = Math.sin(this.th), fz = Math.cos(this.th);
      // body follows the ground slope (pitch along, roll across)
      const gf = this.groundAt(this.x + fx * T.len * 0.4, this.z + fz * T.len * 0.4, this.y), gb = this.groundAt(this.x - fx * T.len * 0.4, this.z - fz * T.len * 0.4, this.y);
      const gl = this.groundAt(this.x + fz * T.wid * 0.5, this.z - fx * T.wid * 0.5, this.y), gr = this.groundAt(this.x - fz * T.wid * 0.5, this.z + fx * T.wid * 0.5, this.y);
      if (!this.air) { this.pitch += (Math.atan2(gb - gf, T.len * 0.8) - this.pitch) * Math.min(1, dt * 10 || 1); this.roll += (Math.atan2(gl - gr, T.wid) - this.roll) * Math.min(1, dt * 10 || 1); }
      const m = this.mesh; m.position.set(this.x, this.y, this.z); m.rotation.set(0, 0, 0); m.rotation.order = 'YXZ';
      m.rotation.y = this.th; m.rotation.x = this.pitch; m.rotation.z = this.roll;
      this.spin += this.vf * dt / 0.34;
      m.userData.wheels.forEach((w, i) => { w.rotation.y = i < 2 ? this.steer * 0.5 : 0; w.children[0].rotation.x = this.spin; });
    }
  };
})(window.CE);
