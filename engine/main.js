/* City engine – boot and main loop. city.html?city=<id> loads cities/<id>/data/city.js. */
'use strict';
(function (CE) {
  const $ = id => document.getElementById(id);
  const params = new URLSearchParams(location.search);
  const cityId = (params.get('city') || 'liptovsky-mikulas').replace(/[^a-z0-9-]/g, '');
  const status = (t, p) => { $('status').textContent = t; if (p != null) $('bar').style.width = Math.round(p * 100) + '%'; };
  CE.U = { uNight: { value: 0 } };

  async function boot() {
    status('Načítavam mapu…', 0.05);
    await CE.loadScript(`cities/${cityId}/data/city.js`);
    const city = window.CITY_DATA.city, meta = city.meta;
    document.title = `${meta.name} – City Engine`;
    $('cityname').textContent = meta.name; $('attribution').textContent = meta.attribution;
    CE.proj = new CE.Projection(meta.center.lat, meta.center.lon);

    const renderer = new THREE.WebGLRenderer({ antialias: !CE.MOBILE, powerPreference: 'high-performance' });
    renderer.setPixelRatio(CE.Q.pixelRatio); renderer.setSize(innerWidth, innerHeight);
    renderer.shadowMap.enabled = true; renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    document.body.prepend(renderer.domElement);
    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(62, innerWidth / innerHeight, 0.5, CE.Q.far + 4000);
    addEventListener('resize', () => { camera.aspect = innerWidth / innerHeight; camera.updateProjectionMatrix(); renderer.setSize(innerWidth, innerHeight); });

    status('Terén…', 0.15); await CE.sleep(10);
    const hf = new CE.Heightfield(city.terrain, CE.Q.terrainStep);
    status('Zem a krajina…', 0.3); await CE.sleep(10);
    const ground = new CE.Ground(scene, hf, city);
    const sky = new CE.Sky(scene, CE.U);
    const trees = new CE.TreeField(scene, hf);
    const scattered = trees.scatter(city.areas, CE.Q.trees);
    const world = new CE.World(scene, city, hf, ground, trees, cityId);

    const sp = meta.spawn || { x: 0, z: 0 };
    const first = world.nearestKeys(sp.x, sp.z, 2);
    for (let i = 0; i < first.length; i++) { status(`Stavám mesto… (${i + 1}/${first.length})`, 0.45 + 0.45 * i / first.length); await CE.sleep(10); await world.buildNow([first[i]]); }
    ground.tex.needsUpdate = true;

    const road = CE.nearestRoad(sp.x, sp.z, 600) || { x: sp.x, z: sp.z, th: 0 };
    const car = new CE.Car('hatch', road.x, road.z, road.th, hf);
    scene.add(car.mesh);
    const input = new CE.Input(), rig = new CE.CameraRig(camera, hf), hud = new CE.Hud(ground, hf);
    let toast = 0;
    const msg = (t, s = 1.6) => { $('toast').textContent = t; $('toast').style.opacity = 1; toast = s; };
    CE.bus.on('world-ready', st => msg(`Mesto hotové: ${st.buildings} budov, ${st.roads} ciest`, 3));
    window.CE.debug = { scene, camera, renderer, car, world, hf, ground, trees, sky, rig, input, scattered };

    status('Hotovo', 1);
    $('loading').style.display = 'none'; $('hud').style.display = 'block';
    msg('WASD jazda · Space ručná brzda · C kamera · V dron · M mapa · R na cestu · T čas', 5);

    let last = performance.now();
    function frame(now) {
      requestAnimationFrame(frame);
      const dt = Math.min(0.05, (now - last) / 1000); last = now;
      // keys
      if (input.took('KeyC')) msg('Kamera: ' + { chase: 'blízko', far: 'ďaleko', top: 'zhora' }[rig.cycle()]);
      if (input.took('KeyV')) msg(rig.toggleDrone() ? 'Dron: WASD pohyb, šípky otáčanie, Q/E výška, Shift rýchlo' : 'Späť v aute');
      if (input.took('KeyM')) hud.toggleMap();
      if (input.took('KeyR')) {
        const r = CE.nearestRoad(car.x, car.z, 600);
        if (r) { car.x = r.x; car.z = r.z; car.th = r.th; car.vx = car.vz = car.vy = 0; car.air = false; car.y = car.groundAt(r.x, r.z, 1e4); msg('Späť na cestu'); }
      }
      // simulation
      car.input = rig.drone.on ? { thr: 0, brk: 1, steer: 0, hb: 0 } : input.drive();
      car.step(dt);
      const focus = rig.drone.on ? { x: rig.drone.x, y: hf.sample(rig.drone.x, rig.drone.z), z: rig.drone.z } : car;
      world.update(focus, 7);
      ground.update(dt);
      sky.update(dt, focus, input.down('KeyT'));
      if (rig.drone.on) rig.updateDrone(dt, input); else rig.follow(dt, car);
      // the higher the camera, the further the fog (drone view over the whole city)
      const agl = Math.max(0, camera.position.y - hf.sample(camera.position.x, camera.position.z));
      scene.fog.near = 400 + agl * 2; scene.fog.far = CE.Q.fogFar + agl * 4;
      if (toast > 0 && (toast -= dt) <= 0) $('toast').style.opacity = 0;
      const fx = rig.drone.on ? rig.drone.x : car.x, fz = rig.drone.on ? rig.drone.z : car.z;
      hud.update(dt, {
        speed: car.speed, drone: rig.drone.on, street: CE.streetAt(fx, fz), x: fx, z: fz,
        heading: rig.drone.on ? rig.drone.yaw : car.th, alt: (rig.drone.on ? rig.drone.y : car.y) + hf.base,
        clock: sky.label(), tiles: world.built < world.total ? `dlaždice ${world.built}/${world.total}` : `${world.total} km²`
      });
      input.endFrame();
      renderer.render(scene, camera);
    }
    requestAnimationFrame(frame);
  }

  boot().catch(e => { console.error(e); status('Chyba: ' + (e && e.message || e)); $('bar').style.background = '#d33'; });
})(window.CE);
