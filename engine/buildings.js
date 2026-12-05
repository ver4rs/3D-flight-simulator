/* City engine – buildings: extruded OSM footprints with simple roofs, merged per tile, and one shared
   facade material that draws windows, frames, shop fronts and lit windows at night in the shader. */
'use strict';
(function (CE) {
  const C = h => new THREE.Color(h);
  // styles: 0 historic plaster, 1 housing block, 2 modern / glass, 3 industrial, 4 church, 5 house
  const PALETTE = {
    0: ['#efe3c4', '#ead39b', '#f0cfaa', '#e3c08f', '#dde2e4', '#f4eee2', '#e6bea8', '#d8c6a5', '#cbd6cc', '#efd894'].map(C),
    1: ['#d8d4cb', '#cfd6d9', '#e3d7c0', '#d6c9b8', '#e8c88f', '#a9c6d8', '#d9a38f', '#b9d0a5', '#e4dfd2'].map(C),
    2: ['#cfd4d8', '#b8c0c8', '#d9d6cf', '#c4cdd2'].map(C),
    3: ['#b9b2a6', '#a8a49c', '#c2b8a3', '#9ea3a6', '#b7b0a0'].map(C),
    4: ['#efeae0', '#e8e0cc', '#f3efe6'].map(C),
    5: ['#f1ead9', '#e9dcc3', '#f2f0ea', '#e4d3b6', '#dfe6e8', '#efe0c8'].map(C)
  };
  const ROOF_PITCHED = ['#a5523a', '#8f4532', '#b2603f', '#9a4a36', '#7b3a2c', '#5f6266', '#6c4a3a'].map(C);
  const ROOF_FLAT = ['#6d6f72', '#7c7a75', '#5d6064', '#83847f'].map(C);
  const BAY = [3.4, 3.0, 3.2, 6.0, 5.0, 3.4], FLOOR = [3.6, 2.9, 3.8, 5.0, 6.0, 3.0];

  const FACADE_GLSL = `
float fh(vec2 p){ return fract(sin(dot(mod(p, 251.0), vec2(12.9898, 78.233))) * 43758.5453); }
float bx(vec2 f, vec2 lo, vec2 hi, vec2 w){ vec2 a = smoothstep(lo - w, lo + w, f) - smoothstep(hi - w, hi + w, f); return clamp(a.x, 0., 1.) * clamp(a.y, 0., 1.); }
void facade(inout vec3 col, out vec3 em){
  em = vec3(0.);
  if (vFsty.z < 0.5) { col *= 0.9 + 0.1 * fh(floor(vWPos.xz * 0.7)); return; }           // roof
  float style = floor(vFsty.x + 0.5), seed = vFsty.y;
  vec2 uv = vFuv, cell = floor(uv), f = fract(uv);
  vec2 w = max(fwidth(uv), vec2(1e-4)) * 0.8;
  float detail = 1. - smoothstep(0.12, 0.45, max(w.x, w.y));                                // fade the grid out far away (no shimmering)
  float r = fh(cell + vec2(seed * 7.0, seed * 13.0)), ground = 1. - step(1., uv.y);
  vec3 glass = mix(vec3(0.08, 0.11, 0.15), vec3(0.42, 0.52, 0.62), clamp(f.y * 1.2 - 0.1, 0., 1.));
  vec3 frameCol = vec3(0.93, 0.91, 0.86);
  float win = 0., frm = 0., avg = 0.25;
  if (style < 0.5) {                                   // historic: tall windows with frames, shop fronts on the ground floor
    if (ground > 0.5) { win = bx(f, vec2(0.12, 0.06), vec2(0.88, 0.82), w); frm = bx(f, vec2(0.08, 0.03), vec2(0.92, 0.86), w) - win; col *= 0.86; }
    else { win = bx(f, vec2(0.3, 0.22), vec2(0.7, 0.8), w); frm = bx(f, vec2(0.25, 0.16), vec2(0.75, 0.86), w) - win;
           col = mix(col, col * 1.08, bx(f, vec2(-1., 0.92), vec2(2., 0.98), w)); }
  } else if (style < 1.5) {                            // housing block: wide windows, panel seams
    win = bx(f, vec2(0.14, 0.32), vec2(0.86, 0.78), w); frm = bx(f, vec2(0.11, 0.29), vec2(0.89, 0.81), w) - win;
    col *= 1. - 0.12 * max(bx(f, vec2(-1., -0.02), vec2(2., 0.02), w), bx(f, vec2(-0.02, -1.), vec2(0.02, 2.), w));
    if (r > 0.8 && ground < 0.5) col *= 0.93; avg = 0.3;
  } else if (style < 2.5) {                            // modern: glass bands with mullions
    win = bx(f, vec2(0.04, 0.18), vec2(0.96, 0.92), w); frm = bx(f, vec2(0.0, 0.14), vec2(1.0, 0.96), w) - win;
    glass = mix(glass, vec3(0.35, 0.45, 0.55), 0.35); frameCol = vec3(0.55, 0.58, 0.6); avg = 0.6;
  } else if (style < 3.5) {                            // industrial: corrugated walls, a high strip of windows
    col *= 0.93 + 0.07 * sin(uv.x * 25.0);
    win = (ground < 0.5 && uv.y < 2.0 && r > 0.45) ? bx(f, vec2(0.1, 0.55), vec2(0.9, 0.85), w) : 0.; avg = 0.08;
  } else if (style < 4.5) {                            // church: tall arched windows every other bay
    float arch = bx(f, vec2(0.36, 0.15), vec2(0.64, 0.75), w) + bx(f, vec2(0.4, 0.75), vec2(0.6, 0.85), w);
    win = mod(cell.x, 2.) < 1. ? clamp(arch, 0., 1.) : 0.; avg = 0.1;
  } else {                                             // house: a few small windows
    win = r > 0.3 ? bx(f, vec2(0.3, 0.3), vec2(0.7, 0.75), w) : 0.; frm = r > 0.3 ? bx(f, vec2(0.26, 0.26), vec2(0.74, 0.79), w) - win : 0.; avg = 0.12;
  }
  vec3 c = mix(col, frameCol, frm * 0.9);
  c = mix(c, glass, win);
  col = mix(col * (1. - avg * 0.35), c, detail);
  float lit = step(0.55, r) * win;
  em = vec3(1.0, 0.78, 0.45) * mix(avg * 0.3, lit, detail) * 1.1;
}`;

  // One material for all buildings; per-vertex attributes say where the facade grid is and what style it uses.
  CE.makeBuildingMaterial = (U) => {
    const m = new THREE.MeshLambertMaterial({ vertexColors: true });
    m.onBeforeCompile = sh => {
      sh.uniforms.uNight = U.uNight;
      sh.vertexShader = sh.vertexShader
        .replace('#include <common>', '#include <common>\nattribute vec2 fuv; attribute vec3 fsty; varying vec2 vFuv; varying vec3 vFsty; varying vec3 vWPos;')
        .replace('#include <begin_vertex>', '#include <begin_vertex>\nvFuv = fuv; vFsty = fsty; vWPos = (modelMatrix * vec4(position, 1.0)).xyz;');
      sh.fragmentShader = sh.fragmentShader
        .replace('#include <common>', '#include <common>\nuniform float uNight; varying vec2 vFuv; varying vec3 vFsty; varying vec3 vWPos;\n' + FACADE_GLSL)
        .replace('#include <color_fragment>', '#include <color_fragment>\nvec3 facadeEm; facade(diffuseColor.rgb, facadeEm);')
        .replace('#include <emissivemap_fragment>', '#include <emissivemap_fragment>\ntotalEmissiveRadiance += facadeEm * uNight;');
    };
    return m;
  };

  const ringArea = p => { let s = 0; for (let i = 0; i < p.length; i += 2) { const j = (i + 2) % p.length; s += p[i] * p[j + 1] - p[j] * p[i + 1]; } return s / 2; };
  const pointInRing = (x, z, p) => {
    let ins = false;
    for (let i = 0, j = p.length - 2; i < p.length; j = i, i += 2) {
      const xi = p[i], zi = p[i + 1], xj = p[j], zj = p[j + 1];
      if ((zi > z) !== (zj > z) && x < (xj - xi) * (z - zi) / (zj - zi) + xi) ins = !ins;
    }
    return ins;
  };
  CE.pointInRing = pointInRing;

  /* Builder: collects the triangles of every building in one tile, then produces one mesh.
     Also registers wall segments for collisions (CE.walls). */
  CE.BuildingBuilder = class {
    constructor(hf) { this.hf = hf; this.pos = []; this.nor = []; this.col = []; this.fuv = []; this.fsty = []; }
    tri(a, b, c, n, col, uvA, uvB, uvC, sty) {
      this.pos.push(...a, ...b, ...c);
      for (let k = 0; k < 3; k++) { this.nor.push(n[0], n[1], n[2]); this.col.push(col.r, col.g, col.b); this.fsty.push(sty[0], sty[1], sty[2]); }
      this.fuv.push(uvA[0], uvA[1], uvB[0], uvB[1], uvC[0], uvC[1]);
    }
    // triangle with its own face normal, flipped so it faces up (roofs)
    upTri(a, b, c, col, sty) {
      const ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2], vx = c[0] - a[0], vy = c[1] - a[1], vz = c[2] - a[2];
      let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
      if (ny < 0) { [b, c] = [c, b]; nx = -nx; ny = -ny; nz = -nz; }
      const l = Math.hypot(nx, ny, nz) || 1;
      this.tri(a, b, c, [nx / l, ny / l, nz / l], col, [0, 0], [0, 0], [0, 0], sty);
    }
    // vertical quad a-b from y0 to y1, facing the outward normal (nx, nz)
    wall(ax, az, bx, bz, y0a, y0b, y1, nx, nz, u0, u1, v0a, v0b, v1, col, sty) {
      const A0 = [ax, y0a, az], B0 = [bx, y0b, bz], B1 = [bx, y1, bz], A1 = [ax, y1, az], n = [nx, 0, nz];
      const ua0 = [u0, v0a], ub0 = [u1, v0b], ub1 = [u1, v1], ua1 = [u0, v1];
      if (nx * -(bz - az) + nz * (bx - ax) > 0) { this.tri(A0, B0, B1, n, col, ua0, ub0, ub1, sty); this.tri(A0, B1, A1, n, col, ua0, ub1, ua1, sty); }
      else { this.tri(A0, B1, B0, n, col, ua0, ub1, ub0, sty); this.tri(A0, A1, B1, n, col, ua0, ua1, ub1, sty); }
    }

    add(b) {
      const hf = this.hf, p = b.p, holes = b.ho || [], n = p.length / 2, style = b.s;
      if (n < 3) return;
      let gMin = Infinity, gSum = 0;
      for (let i = 0; i < p.length; i += 2) { const g = hf.sample(p[i], p[i + 1]); gMin = Math.min(gMin, g); gSum += g; }
      const gAvg = gSum / n, bottom = gMin - 0.6 + (b.mh || 0), top = gAvg + b.h;
      const rnd = CE.hashId(b.id), seed = Math.floor(rnd * 97);
      const wallCol = CE.softColor(b.c) || PALETTE[style][Math.floor(rnd * PALETTE[style].length)];
      const pitched = b.rf === 1 && !holes.length && n <= 12;
      const roofCol = CE.softColor(b.rc) || (pitched ? ROOF_PITCHED : ROOF_FLAT)[Math.floor(CE.hash2(b.id, 3) * (pitched ? 7 : 4))];
      const sty = [style, seed, 1], bay = BAY[style], fl = FLOOR[style];

      for (const [ring, isHole] of [[p, false], ...holes.map(h => [h, true])]) {
        const sign = (ringArea(ring) > 0) !== isHole ? 1 : -1;
        let u = 0;
        for (let i = 0; i < ring.length; i += 2) {
          const j = (i + 2) % ring.length, ax = ring[i], az = ring[i + 1], bx = ring[j], bz = ring[j + 1];
          const dx = bx - ax, dz = bz - az, L = Math.hypot(dx, dz); if (L < 0.05) continue;
          const nx = sign * dz / L, nz = -sign * dx / L;
          // whole bays only, so windows never get cut at a corner
          const bays = Math.max(1, Math.round(L / bay)), u1 = u + bays;
          this.wall(ax, az, bx, bz, bottom, bottom, top, nx, nz, u, u1, (bottom - gAvg) / fl, (bottom - gAvg) / fl, (top - gAvg) / fl, wallCol, sty);
          u = u1;
          CE.walls.add({ ax, az, bx, bz, y0: bottom, y1: top }, ax, az, bx, bz);
        }
      }
      if (pitched && this.pitchedRoof(p, top, roofCol, style, seed)) return;
      this.flatRoof(p, holes, top, roofCol, seed);
    }

    flatRoof(p, holes, y, col, seed) {
      const V = r => { const a = []; for (let i = 0; i < r.length; i += 2) a.push(new THREE.Vector2(r[i], r[i + 1])); return a; };
      const contour = V(p), hv = holes.map(V);
      let faces;
      try { faces = THREE.ShapeUtils.triangulateShape(contour, hv); } catch (e) { return; }
      const all = contour.concat(...hv), sty = [0, seed, 0];
      for (const f of faces) {
        const a = all[f[0]], b = all[f[1]], c = all[f[2]];
        this.upTri([a.x, y, a.y], [b.x, y, b.y], [c.x, y, c.y], col, sty);
      }
    }

    // 4 corners: gable roof along the long side; up to 12 convex-ish corners: hipped roof to the centroid
    pitchedRoof(p, y, col, style, seed) {
      const n = p.length / 2, sty = [0, seed, 0], area = Math.abs(ringArea(p));
      const rh = CE.clamp(Math.sqrt(area) * (style === 4 ? 0.45 : 0.32), 1.8, style === 4 ? 12 : 7);
      if (n === 4) {
        const P = i => [p[(i % 4) * 2], p[(i % 4) * 2 + 1]];
        const len = i => Math.hypot(P(i + 1)[0] - P(i)[0], P(i + 1)[1] - P(i)[1]);
        const s = len(0) + len(2) < len(1) + len(3) ? 0 : 1;          // edges s and s+2 are the short gable ends
        const mid = i => [(P(i)[0] + P(i + 1)[0]) / 2, (P(i)[1] + P(i + 1)[1]) / 2];
        const r0 = mid(s), r1 = mid(s + 2), R0 = [r0[0], y + rh, r0[1]], R1 = [r1[0], y + rh, r1[1]];
        const at = i => [P(i)[0], y, P(i)[1]];
        // slopes: the two long edges up to the ridge
        this.upTri(at(s + 1), at(s + 2), R1, col, sty); this.upTri(at(s + 1), R1, R0, col, sty);
        this.upTri(at(s + 3), at(s), R0, col, sty); this.upTri(at(s + 3), R0, R1, col, sty);
        // gable triangles in the wall colour plane (use roof colour darkened: simple and readable)
        const g = col.clone().multiplyScalar(0.8);
        this.gable(at(s), at(s + 1), R0, g, sty); this.gable(at(s + 2), at(s + 3), R1, g, sty);
        return true;
      }
      let cx = 0, cz = 0; for (let i = 0; i < p.length; i += 2) { cx += p[i]; cz += p[i + 1]; } cx /= n; cz /= n;
      if (!pointInRing(cx, cz, p)) return false;
      const apex = [cx, y + rh * 0.8, cz];
      for (let i = 0; i < p.length; i += 2) { const j = (i + 2) % p.length; this.upTri([p[i], y, p[i + 1]], [p[j], y, p[j + 1]], apex, col, sty); }
      return true;
    }
    gable(a, b, top, col, sty) {
      const ux = b[0] - a[0], uz = b[2] - a[2], l = Math.hypot(ux, uz) || 1;
      const n = [uz / l, 0, -ux / l];
      this.tri(a, b, top, n, col, [0, 0], [0, 0], [0, 0], sty); this.tri(a, top, b, [-n[0], 0, -n[2]], col, [0, 0], [0, 0], [0, 0], sty);
    }

    build(material) {
      if (!this.pos.length) return null;
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.Float32BufferAttribute(this.pos, 3));
      g.setAttribute('normal', new THREE.Float32BufferAttribute(this.nor, 3));
      g.setAttribute('color', new THREE.Float32BufferAttribute(this.col, 3));
      g.setAttribute('fuv', new THREE.Float32BufferAttribute(this.fuv, 2));
      g.setAttribute('fsty', new THREE.Float32BufferAttribute(this.fsty, 3));
      g.computeBoundingSphere();
      const m = new THREE.Mesh(g, material); m.castShadow = true; m.receiveShadow = true; m.renderOrder = 1;
      return m;
    }
  };
})(window.CE);
