/* City engine – on foot: a low-poly person who walks or runs (Shift) around the city. W/S forward and back,
   A/D turn; buildings, landmarks, cars and the traffic block the way; stairs-free terrain and bridge decks carry
   the feet. F (in main.js) gets out of and back into the car. */
'use strict';
(function (CE) {
  const WALK = 1.7, RUN = 5.8, BACK = 1.2, TURN = 2.6, R = 0.35;
  const COL = { shirt: '#2e6db4', trousers: '#2b2f3a', skin: '#e0b48f', hair: '#3b2a20', shoes: '#1b1b1b' };

  function personMesh() {
    const g = new THREE.Group(), M = c => new THREE.MeshLambertMaterial({ color: c });
    const part = (w, h, d, mat, x, y, z, parent = g) => {
      const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat); m.position.set(x, y, z); m.castShadow = true; parent.add(m); return m;
    };
    const limb = (x, y, parent = g) => { const p = new THREE.Group(); p.position.set(x, y, 0); parent.add(p); return p; };
    const legs = [], arms = [];
    for (const s of [-1, 1]) {
      const hip = limb(s * 0.12, 0.92); part(0.16, 0.82, 0.18, M(COL.trousers), 0, -0.41, 0, hip); part(0.17, 0.1, 0.28, M(COL.shoes), 0, -0.86, 0.05, hip);
      legs.push(hip);
      const sh = limb(s * 0.29, 1.47); part(0.12, 0.62, 0.13, M(COL.shirt), 0, -0.29, 0, sh); part(0.1, 0.12, 0.1, M(COL.skin), 0, -0.64, 0, sh);
      arms.push(sh);
    }
    part(0.46, 0.62, 0.26, M(COL.shirt), 0, 1.22, 0);
    part(0.24, 0.26, 0.24, M(COL.skin), 0, 1.68, 0);
    part(0.26, 0.09, 0.26, M(COL.hair), 0, 1.84, -0.01);
    g.userData = { legs, arms };
    return g;
  }

  CE.Walker = class {
    constructor(scene, hf) {
      this.hf = hf; this.mesh = personMesh(); this.mesh.visible = false; scene.add(this.mesh);
      this.x = 0; this.z = 0; this.y = 0; this.th = 0; this.v = 0; this.phase = 0;
      this.T = { len: 0.6, wid: 0.6 };              // for the traffic: cars keep their distance to it like to a car
    }
    groundAt(x, z, y) { const g = this.hf.sample(x, z), d = CE.deckAt(x, z, y); return d !== null && d > g && d < y + 0.8 ? d : g; }
    show(x, z, th) { this.x = x; this.z = z; this.th = th; this.y = this.groundAt(x, z, this.hf.sample(x, z) + 5); this.v = 0; this.mesh.visible = true; this.sync(0); }
    hide() { this.mesh.visible = false; }

    step(dt, input, obstacles) {
      const run = input.down('ShiftLeft', 'ShiftRight');
      const fwd = input.down('KeyW', 'ArrowUp') ? 1 : 0, back = input.down('KeyS', 'ArrowDown') ? 1 : 0;
      this.th += ((input.down('KeyA', 'ArrowLeft') ? 1 : 0) - (input.down('KeyD', 'ArrowRight') ? 1 : 0)) * TURN * dt;
      const want = fwd ? (run ? RUN : WALK) : back ? -BACK : 0;
      this.v += (want - this.v) * Math.min(1, dt * 8);
      const fx = Math.sin(this.th), fz = Math.cos(this.th);
      this.x += fx * this.v * dt; this.z += fz * this.v * dt;
      this.collide(obstacles);
      const g = this.groundAt(this.x, this.z, this.y);
      this.y += (g - this.y) * Math.min(1, dt * 15);
      this.sync(dt);
    }

    // push out of building walls (ignoring walls the feet are above) and out of cars (as capsules)
    collide(obstacles) {
      const q = [];
      for (const w of CE.walls.query(this.x, this.z, R + 1, q)) {
        if (this.y > w.y1 - 0.3 || this.y + 1.7 < w.y0) continue;
        this.push(w.ax, w.az, w.bx, w.bz, R);
      }
      for (const c of obstacles) {
        if (!c || Math.abs(c.y - this.y) > 2) continue;
        const fx = c.fx !== undefined ? c.fx : Math.sin(c.th), fz = c.fz !== undefined ? c.fz : Math.cos(c.th);
        const h = c.T.len / 2 - c.T.wid / 2;
        this.push(c.x - fx * h, c.z - fz * h, c.x + fx * h, c.z + fz * h, R + c.T.wid / 2);
      }
    }
    push(ax, az, bx, bz, r) {
      const q = {}, d = CE.segDist(this.x, this.z, ax, az, bx, bz, q);
      if (d >= r || d < 1e-6) return;
      this.x = q.x + (this.x - q.x) / d * r; this.z = q.z + (this.z - q.z) / d * r;
    }

    sync(dt) {
      const m = this.mesh, sp = Math.abs(this.v);
      this.phase += sp * dt * 3.2;
      const amp = Math.min(0.9, sp * 0.22), sw = Math.sin(this.phase) * amp;
      m.userData.legs[0].rotation.x = sw; m.userData.legs[1].rotation.x = -sw;
      m.userData.arms[0].rotation.x = -sw * 0.8; m.userData.arms[1].rotation.x = sw * 0.8;
      m.position.set(this.x, this.y + Math.abs(Math.cos(this.phase)) * amp * 0.06, this.z); m.rotation.y = this.th;
    }
  };
})(window.CE);
