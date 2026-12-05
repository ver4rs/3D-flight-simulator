/* City engine – sky: time of day, sun (shadows follow the player), sky and fog colours, night uniform. */
'use strict';
(function (CE) {
  const DAY = new THREE.Color('#a9cdea'), GOLD = new THREE.Color('#f2b27c'), NIGHT = new THREE.Color('#0d1730');

  CE.Sky = class {
    constructor(scene, U) {
      this.scene = scene; this.U = U; this.time = 15.5;  // hours; one game day = 24 real minutes
      this.hemi = new THREE.HemisphereLight(0xe6f0ff, 0x8a7a66, 1.0);
      this.sun = new THREE.DirectionalLight(0xfff0d8, 1.6);
      this.sun.castShadow = true; this.sun.shadow.mapSize.set(CE.Q.shadow, CE.Q.shadow);
      Object.assign(this.sun.shadow.camera, { left: -120, right: 120, top: 120, bottom: -120, near: 1, far: 900 });
      this.sun.shadow.bias = -0.0006; this.sun.shadow.normalBias = 0.4;
      scene.add(this.hemi, this.sun, this.sun.target);
      scene.background = DAY.clone(); scene.fog = new THREE.Fog(DAY.clone(), 400, CE.Q.fogFar);
    }
    update(dt, focus, fast) {
      this.time = (this.time + dt / 60 * (fast ? 40 : 1)) % 24;
      const elev = Math.sin((this.time - 6) / 12 * Math.PI), az = this.time / 24 * Math.PI * 2;
      const night = CE.clamp((0.05 - elev) / 0.2, 0, 1), gold = CE.clamp(1 - Math.abs(elev - 0.1) / 0.22, 0, 1) * (1 - night);
      const c = this.scene.background.copy(DAY).lerp(GOLD, gold * 0.7).lerp(NIGHT, night);
      this.scene.fog.color.copy(c);
      const e = Math.max(elev, 0.15);
      this.sun.position.set(focus.x + Math.sin(az) * 300 * (1 - e * 0.5), focus.y + 400 * e, focus.z + Math.cos(az) * 300 * (1 - e * 0.5));
      this.sun.target.position.set(focus.x, focus.y, focus.z);
      this.sun.intensity = 0.8 * CE.clamp(elev * 3, 0, 1);
      this.sun.color.setRGB(1, 0.94 - gold * 0.25, 0.86 - gold * 0.4);
      this.hemi.intensity = 0.18 + 0.5 * (1 - night);
      this.U.uNight.value = night;
    }
    label() { const h = Math.floor(this.time), m = Math.floor((this.time - h) * 60); return `${h}:${String(m).padStart(2, '0')}`; }
  };
})(window.CE);
