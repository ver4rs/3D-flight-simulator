/* City engine – input (keyboard + gamepad) and the camera rig (chase, far, top-down, free drone). */
'use strict';
(function (CE) {
  CE.Input = class {
    constructor() {
      this.keys = {}; this.pressed = new Set();
      addEventListener('keydown', e => {
        if (!this.keys[e.code]) this.pressed.add(e.code);
        this.keys[e.code] = true;
        if (e.code.startsWith('Arrow') || e.code === 'Space') e.preventDefault();
      });
      addEventListener('keyup', e => { this.keys[e.code] = false; });
      addEventListener('blur', () => { this.keys = {}; });
    }
    down(...codes) { return codes.some(c => this.keys[c]); }
    took(code) { const p = this.pressed.has(code); return p; }
    endFrame() { this.pressed.clear(); }
    pad() { const p = navigator.getGamepads ? [...navigator.getGamepads()].find(g => g) : null; return p || null; }
    // driving axes: thr / brk 0..1, steer -1..1 (positive = left, matching the heading convention)
    drive() {
      const p = this.pad(), dz = v => Math.abs(v) < 0.15 ? 0 : v;
      let thr = this.down('KeyW', 'ArrowUp') ? 1 : 0, brk = this.down('KeyS', 'ArrowDown') ? 1 : 0;
      let steer = (this.down('KeyA', 'ArrowLeft') ? 1 : 0) - (this.down('KeyD', 'ArrowRight') ? 1 : 0), hb = this.down('Space') ? 1 : 0;
      if (p) { thr = Math.max(thr, p.buttons[7] ? p.buttons[7].value : 0); brk = Math.max(brk, p.buttons[6] ? p.buttons[6].value : 0); steer = steer || -dz(p.axes[0]); hb = hb || (p.buttons[0] && p.buttons[0].pressed ? 1 : 0); }
      return { thr, brk, steer, hb };
    }
  };

  /* Camera modes as small strategies; C cycles chase -> far -> top, V toggles the free drone. */
  const MODES = {
    chase: { dist: 8.5, height: 3.2, look: 1.4 },
    far: { dist: 16, height: 6.5, look: 1.6 },
    top: { dist: 0.1, height: 70, look: 0 }
  };
  // on foot: a closer camera at head height (same three modes)
  CE.WALK_CAM = {
    chase: { dist: 4.2, height: 1.9, look: 1.5, ahead: 2 },
    far: { dist: 9, height: 4, look: 1.5, ahead: 2 },
    top: { dist: 0.1, height: 35, look: 0 }
  };
  CE.CameraRig = class {
    constructor(camera, hf) {
      this.camera = camera; this.hf = hf; this.mode = 'chase'; this.order = ['chase', 'far', 'top'];
      this.pos = new THREE.Vector3(); this.look = new THREE.Vector3(); this.yaw = 0; this.init = false;
      this.drone = { on: false, x: 0, y: 0, z: 0, yaw: 0, pitch: -0.3 };
    }
    cycle() { this.mode = this.order[(this.order.indexOf(this.mode) + 1) % this.order.length]; return this.mode; }
    toggleDrone(from) {
      const d = this.drone; d.on = !d.on;
      if (d.on) { d.x = this.camera.position.x; d.y = this.camera.position.y; d.z = this.camera.position.z; d.yaw = this.yaw + Math.PI; d.pitch = -0.35; }
      return d.on;
    }
    updateDrone(dt, input) {
      const d = this.drone, sp = (input.down('ShiftLeft', 'ShiftRight') ? 160 : 45) * dt;
      d.yaw += ((input.down('ArrowLeft') ? 1 : 0) - (input.down('ArrowRight') ? 1 : 0)) * 1.6 * dt;
      d.pitch = CE.clamp(d.pitch + ((input.down('ArrowUp') ? 1 : 0) - (input.down('ArrowDown') ? 1 : 0)) * 1.2 * dt, -1.45, 1.2);
      const fx = Math.sin(d.yaw), fz = Math.cos(d.yaw), mf = (input.down('KeyW') ? 1 : 0) - (input.down('KeyS') ? 1 : 0), ms = (input.down('KeyA') ? 1 : 0) - (input.down('KeyD') ? 1 : 0);
      d.x += (fx * mf + fz * ms) * sp; d.z += (fz * mf - fx * ms) * sp;
      d.y += ((input.down('KeyE') ? 1 : 0) - (input.down('KeyQ') ? 1 : 0)) * sp;
      d.y = Math.max(d.y, this.hf.sample(d.x, d.z) + 2);
      const c = this.camera; c.position.set(d.x, d.y, d.z);
      c.lookAt(d.x + fx * Math.cos(d.pitch), d.y + Math.sin(d.pitch), d.z + fz * Math.cos(d.pitch));
    }
    follow(dt, car, prof) {
      const M = (prof || MODES)[this.mode], c = this.camera, ahead = this.mode === 'top' ? 0 : M.ahead || 4;
      this.yaw += CE.wrapAngle(car.th - this.yaw) * Math.min(1, dt * (this.mode === 'top' ? 3 : 4));
      const back = -1, want = new THREE.Vector3(car.x + Math.sin(this.yaw) * M.dist * back, car.y + M.height, car.z + Math.cos(this.yaw) * M.dist * back);
      want.y = Math.max(want.y, this.hf.sample(want.x, want.z) + 1.5);
      if (!this.init) { this.pos.copy(want); this.init = true; }
      this.pos.lerp(want, Math.min(1, dt * 6));
      this.look.set(car.x + Math.sin(car.th) * ahead, car.y + M.look, car.z + Math.cos(car.th) * ahead);
      c.position.copy(this.pos);
      if (this.mode === 'top') c.up.set(Math.sin(this.yaw), 0, Math.cos(this.yaw)); else c.up.set(0, 1, 0);
      c.lookAt(this.look);
    }
  };
})(window.CE);
