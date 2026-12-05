/* City engine – trees: OSM trees plus seeded trees in forests and parks, drawn as instanced low-poly
   meshes in 1 km chunks (each chunk has its own bounding sphere, so off-screen chunks are culled). */
'use strict';
(function (CE) {
  const DENSITY = { forest: 1 / 180, park: 1 / 650, cemetery: 1 / 500, scrub: 1 / 900, orchard: 1 / 120, allotments: 1 / 900, wetland: 1 / 1500 };

  CE.TreeField = class {
    constructor(scene, hf) {
      this.scene = scene; this.hf = hf; this.chunks = new Map();
      const crown = new THREE.IcosahedronGeometry(1, 0); crown.scale(1, 1.25, 1); crown.translate(0, 1.0, 0);
      const cone = new THREE.ConeGeometry(1, 2.6, 6); cone.translate(0, 1.3, 0);
      const trunk = new THREE.CylinderGeometry(0.12, 0.18, 1, 5); trunk.translate(0, 0.5, 0);
      this.geo = { crown, cone, trunk };
      this.mat = { leaf: new THREE.MeshLambertMaterial(), trunk: new THREE.MeshLambertMaterial({ color: 0x6b4a32 }) };
    }
    chunkOf(x, z) {
      const k = CE.tileOf(x) + '_' + CE.tileOf(z);
      let c = this.chunks.get(k); if (!c) this.chunks.set(k, c = { list: [], built: false, meshes: [] }); return c;
    }
    add(x, z, kind = 'leaf', scale = 1) { this.chunkOf(x, z).list.push([x, z, kind, scale]); }

    // seeded scatter inside forest / park polygons, avoiding roads (checked later per tree via CE.roadSegs)
    scatter(areas, budget) {
      const rnd = CE.rng(1234);
      let total = 0;
      const ring = a => { let s = 0; for (let i = 0; i < a.length; i += 2) { const j = (i + 2) % a.length; s += a[i] * a[j + 1] - a[j] * a[i + 1]; } return Math.abs(s / 2); };
      const jobs = areas.filter(a => DENSITY[a.k]).map(a => ({ a, n: ring(a.p) * DENSITY[a.k] }));
      const sum = jobs.reduce((s, j) => s + j.n, 0), f = sum > budget ? budget / sum : 1;
      for (const { a, n } of jobs) {
        const p = a.p; let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity;
        for (let i = 0; i < p.length; i += 2) { x0 = Math.min(x0, p[i]); x1 = Math.max(x1, p[i]); z0 = Math.min(z0, p[i + 1]); z1 = Math.max(z1, p[i + 1]); }
        x0 = Math.max(x0, this.hf.x0); x1 = Math.min(x1, this.hf.x1); z0 = Math.max(z0, this.hf.z0); z1 = Math.min(z1, this.hf.z1);
        if (x1 <= x0 || z1 <= z0) continue;
        const want = Math.round(n * f); let tries = want * 3;
        for (let k = 0; k < want && tries-- > 0;) {
          const x = x0 + rnd() * (x1 - x0), z = z0 + rnd() * (z1 - z0);
          if (!CE.pointInRing(x, z, p) || (a.ho && a.ho.some(h => CE.pointInRing(x, z, h)))) continue;
          this.add(x, z, a.k === 'forest' && rnd() < 0.55 ? 'conifer' : 'leaf', 0.75 + rnd() * 0.6); k++; total++;
        }
      }
      return total;
    }

    // build one chunk once its tile (and so its roads) exists; trees standing on a road are dropped
    buildChunk(k) {
      const c = this.chunks.get(k); if (!c || c.built) return; c.built = true;
      const hf = this.hf, q = [], keep = { leaf: [], conifer: [] };
      for (const t of c.list) {
        let onRoad = false;
        for (const s of CE.roadSegs.query(t[0], t[1], 10, q)) if (CE.segDist(t[0], t[1], s.ax, s.az, s.bx, s.bz) < s.hw + 1.2) { onRoad = true; break; }
        if (!onRoad) keep[t[2] === 'conifer' ? 'conifer' : 'leaf'].push(t);
      }
      const m4 = new THREE.Matrix4(), q4 = new THREE.Quaternion(), s3 = new THREE.Vector3(), p3 = new THREE.Vector3(), col = new THREE.Color();
      const [tx, tz] = k.split('_').map(Number), sphere = new THREE.Sphere(new THREE.Vector3(tx * CE.TILE, 0, tz * CE.TILE), 900);
      sphere.center.y = hf.sample(sphere.center.x, sphere.center.z);
      const inst = (geo, list, mat, fn) => {
        if (!list.length) return;
        const g = geo.clone(); g.boundingSphere = sphere.clone();
        const m = new THREE.InstancedMesh(g, mat, list.length);
        list.forEach((t, i) => { fn(t, i, m); m.setMatrixAt(i, m4.compose(p3, q4, s3)); });
        m.instanceMatrix.needsUpdate = true; if (m.instanceColor) m.instanceColor.needsUpdate = true;
        m.castShadow = true; m.renderOrder = 1; this.scene.add(m); c.meshes.push(m);
      };
      const place = (t, h, w) => { const y = hf.sample(t[0], t[1]); p3.set(t[0], y, t[1]); q4.setFromAxisAngle(THREE.Object3D.DefaultUp, CE.hash2(t[0], t[1]) * 6.28); s3.set(w, h, w); };
      const all = keep.leaf.concat(keep.conifer);
      inst(this.geo.trunk, all, this.mat.trunk, t => place(t, (t[2] === 'conifer' ? 2.2 : 2.6) * t[3], t[3] * 1.2));
      inst(this.geo.crown, keep.leaf, this.mat.leaf, (t, i, m) => {
        place(t, 3 * t[3], 3 * t[3]); p3.y += 2.0 * t[3];
        col.setHSL(0.24 + CE.hash2(t[0], 7) * 0.06, 0.45, 0.28 + CE.hash2(t[1], 9) * 0.1); m.setColorAt(i, col);
      });
      inst(this.geo.cone, keep.conifer, this.mat.leaf, (t, i, m) => {
        place(t, 4.2 * t[3], 2.2 * t[3]); p3.y += 1.6 * t[3];
        col.setHSL(0.3 + CE.hash2(t[0], 5) * 0.04, 0.4, 0.2 + CE.hash2(t[1], 3) * 0.06); m.setColorAt(i, col);
      });
      c.list = null;
    }
  };
})(window.CE);
