/*
 * Shared camera flight + HUD for the map quality demos.
 *
 * The camera flies forward on its own; the keys steer it like a simple aircraft:
 * banking turns it, pitch climbs or dives. M switches to Cesium's own mouse navigation
 * so the scenery can be inspected up close, and back to flying from wherever the camera is.
 */
(function () {
  'use strict';

  const G = 9.81;
  const GEOID_OFFSET = 42.5;                     // ellipsoid minus sea level around Liptov, metres
  const MIN_CLEARANCE = 15;                      // metres above the ground the camera may get
  const MAX_LIFT = 60;                           // m/s the ground check may push the camera up
  const SETTLE_MS = 1500;                        // let the first tiles arrive before flying
  const MAX_BANK = Cesium.Math.toRadians(40);
  const PITCH_RATE = Cesium.Math.toRadians(25);  // per second at full input
  const MAX_PITCH = Cesium.Math.toRadians(60);
  const SPEEDS = [20, 40, 60, 90, 130, 200, 300]; // m/s

  /**
   * @param {Cesium.Viewer} viewer
   * @param {object} opts
   * @param {object} opts.start  {lon, lat, height, heading, pitch} in degrees / ellipsoidal metres
   * @param {function(Cesium.Cartographic): (number|undefined)} opts.groundHeight
   * @param {string} opts.source  label shown in the HUD
   * @param {function(): boolean} [opts.ready]  true once the scenery under the start is loaded;
   *        until then the camera waits, because heights from coarse tiles would trip the ground check
   */
  function startFlight(viewer, opts) {
    const scene = viewer.scene;
    const camera = viewer.camera;
    const keys = new Set();
    const state = { pos: null, heading: 0, pitch: 0, roll: 0, speedIdx: 2, paused: false, mouse: false, waiting: true };
    const scratchEnu = new Cesium.Matrix4();
    const scratchDir = new Cesium.Cartesian3();
    const scratchCarto = new Cesium.Cartographic();

    const start = startFromUrl(opts.start);

    function reset() {
      const s = start;
      state.pos = Cesium.Cartesian3.fromDegrees(s.lon, s.lat, s.height);
      state.heading = Cesium.Math.toRadians(s.heading);
      state.pitch = Cesium.Math.toRadians(s.pitch);
      state.roll = 0;
      state.waiting = true;
      state.resetAt = performance.now();
      applyCamera();
    }

    function applyCamera() {
      camera.setView({
        destination: state.pos,
        orientation: { heading: state.heading, pitch: state.pitch, roll: state.roll },
      });
    }

    function setMouseMode(on) {
      state.mouse = on;
      scene.screenSpaceCameraController.enableInputs = on;
      if (!on) {                                   // resume flying from where the mouse left the camera
        state.pos = Cesium.Cartesian3.clone(camera.positionWC);
        state.heading = camera.heading;
        state.pitch = Cesium.Math.clamp(camera.pitch, -MAX_PITCH, MAX_PITCH);
        state.roll = 0;
      }
    }

    function axis(neg, pos) {
      return (keys.has(pos) ? 1 : 0) - (keys.has(neg) ? 1 : 0);
    }

    let last = performance.now();
    function step() {
      const now = performance.now();
      const dt = Math.min((now - last) / 1000, 0.1);
      last = now;
      if (state.mouse || state.paused) return;
      if (state.waiting) {
        if (now - state.resetAt < SETTLE_MS || (opts.ready && !opts.ready())) return;
        state.waiting = false;
      }

      const speed = SPEEDS[state.speedIdx];
      const bankInput = axis('left', 'right');
      const pitchInput = axis('down', 'up');       // up arrow = nose down, like a control stick

      const targetRoll = bankInput * MAX_BANK;
      state.roll += (targetRoll - state.roll) * Math.min(1, dt * 3);
      state.pitch = Cesium.Math.clamp(state.pitch - pitchInput * PITCH_RATE * dt, -MAX_PITCH, MAX_PITCH);
      state.heading = Cesium.Math.zeroToTwoPi(state.heading + (G * Math.tan(state.roll) / speed) * dt);

      const cp = Math.cos(state.pitch);
      Cesium.Transforms.eastNorthUpToFixedFrame(state.pos, Cesium.Ellipsoid.WGS84, scratchEnu);
      Cesium.Matrix4.multiplyByPointAsVector(
        scratchEnu,
        new Cesium.Cartesian3(cp * Math.sin(state.heading), cp * Math.cos(state.heading), Math.sin(state.pitch)),
        scratchDir,
      );
      Cesium.Cartesian3.multiplyByScalar(scratchDir, speed * dt, scratchDir);
      Cesium.Cartesian3.add(state.pos, scratchDir, state.pos);

      const carto = Cesium.Cartographic.fromCartesian(state.pos, Cesium.Ellipsoid.WGS84, scratchCarto);
      const ground = opts.groundHeight(carto);
      if (ground !== undefined && carto.height < ground + MIN_CLEARANCE) {
        // Rise smoothly: a single wrong height from a coarse tile must not throw the camera up.
        carto.height = Math.min(ground + MIN_CLEARANCE, carto.height + MAX_LIFT * dt + speed * dt);
        state.pos = Cesium.Cartographic.toCartesian(carto);
        state.pitch = Math.max(state.pitch, 0);
      }
      applyCamera();
    }

    const KEYMAP = {
      ArrowLeft: 'left', KeyA: 'left', ArrowRight: 'right', KeyD: 'right',
      ArrowUp: 'up', ArrowDown: 'down',
    };
    window.addEventListener('keydown', (e) => {
      if (e.target instanceof HTMLInputElement) return;
      if (KEYMAP[e.code]) { keys.add(KEYMAP[e.code]); e.preventDefault(); return; }
      switch (e.code) {
        case 'KeyW': state.speedIdx = Math.min(SPEEDS.length - 1, state.speedIdx + 1); break;
        case 'KeyS': state.speedIdx = Math.max(0, state.speedIdx - 1); break;
        case 'Space': state.paused = !state.paused; e.preventDefault(); break;
        case 'KeyM': setMouseMode(!state.mouse); break;
        case 'KeyR': if (state.mouse) setMouseMode(false); reset(); break;
        case 'KeyH': document.getElementById('help').hidden ^= true; break;
        case 'KeyF':
          if (document.fullscreenElement) document.exitFullscreen();
          else document.documentElement.requestFullscreen();
          break;
        default: return;
      }
    });
    window.addEventListener('keyup', (e) => { if (KEYMAP[e.code]) keys.delete(KEYMAP[e.code]); });
    window.addEventListener('blur', () => keys.clear());

    // HUD
    const hud = document.getElementById('hud');
    let frames = 0;
    let fpsT = performance.now();
    let fps = 0;
    scene.postRender.addEventListener(() => {
      frames++;
      const now = performance.now();
      if (now - fpsT < 250) return;
      fps = Math.round((frames * 1000) / (now - fpsT));
      frames = 0;
      fpsT = now;
      const carto = camera.positionCartographic;
      const ground = opts.groundHeight(carto);
      const agl = ground === undefined ? '–' : Math.round(carto.height - ground) + ' m';
      const mode = state.mouse ? 'MOUSE' : state.paused ? 'PAUSED' : state.waiting ? 'LOADING' : 'FLYING';
      hud.textContent =
        `${opts.source}\n` +
        `${mode}  ${Math.round(SPEEDS[state.speedIdx] * 3.6)} km/h\n` +
        `alt ${Math.round(carto.height - GEOID_OFFSET)} m a.s.l.  ·  ${agl} above ground\n` +
        `${fps} fps${opts.status ? '  ·  ' + opts.status() : ''}`;
    });

    window.DemoFlight.debug = { viewer, state, start };   // handle for inspecting from the console
    scene.screenSpaceCameraController.enableInputs = false;
    scene.preRender.addEventListener(step);
    reset();
  }

  /** Optional start override from the page URL, e.g. ?lon=17.1&lat=48.14&height=400&heading=90&pitch=-15 */
  function startFromUrl(fallback) {
    const q = new URLSearchParams(location.search);
    const start = { ...fallback };
    for (const k of Object.keys(start)) {
      if (q.has(k) && Number.isFinite(+q.get(k))) start[k] = +q.get(k);
    }
    return start;
  }

  window.DemoFlight = { startFlight, GEOID_OFFSET };
})();
