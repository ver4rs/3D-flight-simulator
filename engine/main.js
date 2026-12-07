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
    // hand-made landmarks and routes are optional (only cities with a landmarks.json have them)
    await CE.loadScript(`cities/${cityId}/data/landmarks.js`).catch(() => null);
    const marks = new CE.Landmarks(scene, hf, window.CITY_DATA.landmarks);

    const sp = meta.spawn || { x: 0, z: 0 };
    const first = world.nearestKeys(sp.x, sp.z, 2);
    for (let i = 0; i < first.length; i++) { status(`Stavám mesto… (${i + 1}/${first.length})`, 0.45 + 0.45 * i / first.length); await CE.sleep(10); await world.buildNow([first[i]]); }
    ground.tex.needsUpdate = true;

    const road = CE.nearestRoad(sp.x, sp.z, 600) || { x: sp.x, z: sp.z, th: 0 };
    const car = new CE.Car('hatch', road.x, road.z, road.th, hf);
    scene.add(car.mesh);
    const traffic = new CE.Traffic(scene, hf, CE.MOBILE ? 30 : 80);
    const walker = new CE.Walker(scene, hf);
    let onFoot = false;
    const getIn = () => { walker.hide(); onFoot = false; };
    const input = new CE.Input(), rig = new CE.CameraRig(camera, hf), hud = new CE.Hud(ground, hf);
    const putCar = (x, z, th) => { car.x = x; car.z = z; car.th = th; car.vx = car.vz = car.vy = 0; car.air = false; car.y = car.groundAt(x, z, 1e4); };
    let arrived = false;
    let toast = 0;
    const msg = (t, s = 1.6) => { $('toast').textContent = t; $('toast').style.opacity = 1; toast = s; };
    CE.bus.on('world-ready', st => msg(`Mesto hotové: ${st.buildings} budov, ${st.roads} ciest`, 3));
    window.CE.debug = { scene, camera, renderer, car, world, hf, ground, trees, sky, rig, input, scattered, marks, traffic, walker, onFoot: () => onFoot };

    status('Hotovo', 1);
    $('loading').style.display = 'none'; $('hud').style.display = 'block';
    const extra = marks.routes.length ? ' · N trasa' : '';
    const jumps = marks.data.places.filter(p => p.key).map(p => ` · ${p.key.replace('Key', '')} ${p.name}`).join('');
    msg(`WASD jazda · Space ručná brzda · C kamera · V dron · M mapa · F vystúpiť · R na cestu · T čas · K premávka${extra}${jumps}`, 6);

    let last = performance.now();
    function frame(now) {
      requestAnimationFrame(frame);
      const dt = Math.min(0.05, (now - last) / 1000); last = now;
      // keys
      if (input.took('KeyC')) msg('Kamera: ' + { chase: 'blízko', far: 'ďaleko', top: 'zhora' }[rig.cycle()]);
      if (input.took('KeyV')) msg(rig.toggleDrone() ? 'Dron: WASD pohyb, šípky otáčanie, Q/E výška, Shift rýchlo' : onFoot ? 'Späť pešo' : 'Späť v aute');
      // F: out of the car (driver's door, on the left) or back in when standing next to it
      if (input.took('KeyF') && !rig.drone.on) {
        if (!onFoot) {
          if (Math.abs(car.vf) > 3) msg('Najprv zastav');
          else {
            const s = car.T.wid / 2 + 0.7;
            walker.show(car.x + Math.cos(car.th) * s, car.z - Math.sin(car.th) * s, car.th); onFoot = true;
            msg('Pešo: W/S chôdza, A/D otáčanie, Shift beh · F späť do auta', 4);
          }
        } else {
          const d = Math.hypot(walker.x - car.x, walker.z - car.z);
          if (d < 4.5) { getIn(); msg('Späť v aute'); } else msg(`Auto je ${Math.round(d)} m ďaleko, podíď k nemu`);
        }
      }
      if (input.took('KeyM')) hud.toggleMap();
      if (input.took('KeyR') && !onFoot) {
        const r = CE.nearestRoad(car.x, car.z, 600);
        if (r) { putCar(r.x, r.z, r.th); msg('Späť na cestu'); }
      }
      // jump to a named place (its key from landmarks.json); its route, if one starts there, switches on
      for (const p of marks.data.places) if (p.key && input.took(p.key)) {
        if (onFoot) getIn();
        const route = marks.routes.find(r => r.pts.length > 1 && Math.hypot(r.pts[0][0] - p.x, r.pts[0][1] - p.z) < 150);
        if (route) {
          const [a, b] = route.pts; putCar(a[0], a[1], Math.atan2(b[0] - a[0], b[1] - a[1]));
          marks.setActive(route); hud.route = route.pts; arrived = false;
          msg(`${p.name} · trasa: ${route.name} (${(route.len / 1000).toFixed(1)} km) · N skryje trasu`, 4);
        } else {
          const r = CE.nearestRoad(p.x, p.z, 300) || { x: p.x, z: p.z, th: 0 }; putCar(r.x, r.z, r.th); msg(p.name);
        }
        if (rig.drone.on) rig.toggleDrone();
      }
      if (input.took('KeyK')) msg(traffic.setEnabled(!traffic.enabled) ? 'Premávka zapnutá' : 'Premávka vypnutá');
      if (input.took('KeyN') && marks.routes.length) {
        const on = marks.setActive(marks.active ? null : marks.routes[0]);
        hud.route = on ? on.pts : null; arrived = false;
        msg(on ? `Trasa: ${on.name} (${(on.len / 1000).toFixed(1)} km)` : 'Trasa skrytá');
      }
      // simulation
      // a parked car (drone view or on foot) stays put: no physics, so it neither rolls downhill nor reverses
      if (rig.drone.on || onFoot) { car.vx = car.vz = car.vf = 0; } else { car.input = input.drive(); car.step(dt); }
      traffic.collide(car);
      if (onFoot && !rig.drone.on) walker.step(dt, input, [car, ...traffic.near(walker.x, walker.z, 8)]);
      const me = onFoot ? walker : car;
      const focus = rig.drone.on ? { x: rig.drone.x, y: hf.sample(rig.drone.x, rig.drone.z), z: rig.drone.z } : me;
      traffic.update(dt, focus, onFoot ? [car, walker] : [car]);
      world.update(focus, 7);
      ground.update(dt);
      sky.update(dt, focus, input.down('KeyT'));
      if (rig.drone.on) rig.updateDrone(dt, input); else if (onFoot) rig.follow(dt, walker, CE.WALK_CAM); else rig.follow(dt, car);
      // the higher the camera, the further the fog (drone view over the whole city)
      const agl = Math.max(0, camera.position.y - hf.sample(camera.position.x, camera.position.z));
      scene.fog.near = 400 + agl * 2; scene.fog.far = CE.Q.fogFar + agl * 4;
      if (toast > 0 && (toast -= dt) <= 0) $('toast').style.opacity = 0;
      const fx = rig.drone.on ? rig.drone.x : me.x, fz = rig.drone.on ? rig.drone.z : me.z;
      let street = CE.streetAt(fx, fz) || '';
      const left = marks.remaining(fx, fz);
      if (left) {
        const goal = marks.place(marks.active.to);
        street = `${street}${street ? ' · ' : ''}${goal ? goal.name : 'cieľ'} ${left.left < 1000 ? Math.round(left.left / 10) * 10 + ' m' : (left.left / 1000).toFixed(1) + ' km'}`;
        if (left.left < 30 && left.off < 30 && !arrived) { arrived = true; msg(`Cieľ: ${goal ? goal.name : marks.active.name}`, 4); }
      }
      hud.update(dt, {
        speed: onFoot ? walker.v : car.speed, drone: rig.drone.on, street, x: fx, z: fz,
        heading: rig.drone.on ? rig.drone.yaw : me.th, alt: (rig.drone.on ? rig.drone.y : me.y) + hf.base,
        clock: sky.label(), tiles: world.built < world.total ? `dlaždice ${world.built}/${world.total}` : `${world.total} km²`
      });
      input.endFrame();
      renderer.render(scene, camera);
    }
    requestAnimationFrame(frame);
  }

  boot().catch(e => { console.error(e); status('Chyba: ' + (e && e.message || e)); $('bar').style.background = '#d33'; });
})(window.CE);
