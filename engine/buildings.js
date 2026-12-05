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
  if (vGnd.x >= 0. && ground > 0.5) col = vGnd;                                           // hand-made: ground-floor colour
  vec3 glass = mix(vec3(0.08, 0.11, 0.15), vec3(0.42, 0.52, 0.62), clamp(f.y * 1.2 - 0.1, 0., 1.));
  vec3 frameCol = vTrim.x >= 0. ? vTrim : vec3(0.93, 0.91, 0.86);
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
        .replace('#include <common>', '#include <common>\nattribute vec2 fuv; attribute vec3 fsty; attribute vec3 ftrim; attribute vec3 fgnd; varying vec2 vFuv; varying vec3 vFsty; varying vec3 vWPos; varying vec3 vTrim; varying vec3 vGnd;')
        .replace('#include <begin_vertex>', '#include <begin_vertex>\nvFuv = fuv; vFsty = fsty; vTrim = ftrim; vGnd = fgnd; vWPos = (modelMatrix * vec4(position, 1.0)).xyz;');
      sh.fragmentShader = sh.fragmentShader
        .replace('#include <common>', '#include <common>\nuniform float uNight; varying vec2 vFuv; varying vec3 vFsty; varying vec3 vWPos; varying vec3 vTrim; varying vec3 vGnd;\n' + FACADE_GLSL)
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
  const NONE = [-1, -1, -1];
  const colorArr = h => { const c = new THREE.Color(h); return [c.r, c.g, c.b]; };
  // hand-made facades (they carry a trim colour) keep their exact colours; OSM colour tags get softened
  const tagColor = (b, v) => !v ? null : b.t ? new THREE.Color(v) : CE.softColor(v);

  /* Roof models, the same table as tools/city/lidar.py (roof_planes): 0 flat, 1 gabled, 2 hipped, 3 pyramidal,
     4 skillion. Planes [a, b, c] in the footprint frame (u along the ridge, v across, half sizes L, W);
     the roof surface is min(a u + b v + c) times the roof height. */
  CE.ROOF_PLANES = (shape, L, W) => {
    const w = Math.max(W, 0.5), l = Math.max(L, 0.5);
    if (shape === 1) return [[0, -1 / w, 1], [0, 1 / w, 1]];
    if (shape === 2) return [[0, -1 / w, 1], [0, 1 / w, 1], [-1 / w, 0, l / w], [1 / w, 0, l / w]];
    if (shape === 3) return [[0, -1 / w, 1], [0, 1 / w, 1], [-1 / l, 0, 1], [1 / l, 0, 1]];
    if (shape === 4) return [[0, 1 / (2 * w), 0.5]];
    return [[0, 0, 0]];
  };
  // Sutherland-Hodgman: keep the part of polygon [[x, z], ...] where g(v) <= 0
  const clipHalf = (poly, g) => {
    const out = [];
    for (let i = 0; i < poly.length; i++) {
      const a = poly[i], b = poly[(i + 1) % poly.length], ga = g(a), gb = g(b);
      if (ga <= 0) out.push(a);
      if ((ga <= 0) !== (gb <= 0)) { const t = ga / (ga - gb); out.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]); }
    }
    return out;
  };

  /* Builder: collects the triangles of every building in one tile, then produces one mesh.
     Also registers wall segments for collisions (CE.walls). */
  CE.BuildingBuilder = class {
    constructor(hf) { this.hf = hf; this.pos = []; this.nor = []; this.col = []; this.fuv = []; this.fsty = []; this.ftrim = []; this.fgnd = []; this.trim = NONE; this.gnd = NONE; }
    // hand-made facade colours of the building being added (cities/<id>/facades.json); NONE = style defaults
    look(b) { this.trim = b.t ? colorArr(b.t) : NONE; this.gnd = b.g ? colorArr(b.g) : NONE; }
    tri(a, b, c, n, col, uvA, uvB, uvC, sty) {
      this.pos.push(...a, ...b, ...c);
      for (let k = 0; k < 3; k++) {
        this.nor.push(n[0], n[1], n[2]); this.col.push(col.r, col.g, col.b); this.fsty.push(sty[0], sty[1], sty[2]);
        this.ftrim.push(this.trim[0], this.trim[1], this.trim[2]); this.fgnd.push(this.gnd[0], this.gnd[1], this.gnd[2]);
      }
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
    // vertical quad a-b from y0 to y1 (the top may slope: y1b, v1b for gable walls), facing the outward normal (nx, nz)
    wall(ax, az, bx, bz, y0a, y0b, y1, nx, nz, u0, u1, v0a, v0b, v1, col, sty, y1b = y1, v1b = v1) {
      const A0 = [ax, y0a, az], B0 = [bx, y0b, bz], B1 = [bx, y1b, bz], A1 = [ax, y1, az], n = [nx, 0, nz];
      const ua0 = [u0, v0a], ub0 = [u1, v0b], ub1 = [u1, v1b], ua1 = [u0, v1];
      if (nx * -(bz - az) + nz * (bx - ax) > 0) { this.tri(A0, B0, B1, n, col, ua0, ub0, ub1, sty); this.tri(A0, B1, A1, n, col, ua0, ub1, ua1, sty); }
      else { this.tri(A0, B1, B0, n, col, ua0, ub1, ub0, sty); this.tri(A0, A1, B1, n, col, ua0, ua1, ub1, sty); }
    }

    add(b) {
      const hf = this.hf, p = b.p, holes = b.ho || [], n = p.length / 2, style = b.s;
      if (n < 3) return;
      this.look(b);
      let gMin = Infinity, gSum = 0;
      for (let i = 0; i < p.length; i += 2) { const g = hf.sample(p[i], p[i + 1]); gMin = Math.min(gMin, g); gSum += g; }
      const gAvg = gSum / n, bottom = gMin - 0.6 + (b.mh || 0), top = gAvg + b.h;
      if (b.rs !== undefined) return this.addMeasured(b, gAvg, bottom, top);
      const rnd = CE.hashId(b.id), seed = Math.floor(rnd * 97);
      const wallCol = tagColor(b, b.c) || PALETTE[style][Math.floor(rnd * PALETTE[style].length)];
      const pitched = b.rf === 1 && !holes.length && n <= 12;
      const roofCol = tagColor(b, b.rc) || (pitched ? ROOF_PITCHED : ROOF_FLAT)[Math.floor(CE.hash2(b.id, 3) * (pitched ? 7 : 4))];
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

    /* Building measured by lidar (tools/city/lidar.py): wall height b.h to the eave, then the fitted roof
       model "min of planes" (CE.ROOF_PLANES) of height b.rh with the ridge along angle b.ra. Walls follow the
       roof surface along every edge (they are split where the active plane changes), so gables, hips and
       irregular footprints close without gaps. */
    addMeasured(b, gAvg, bottom, top) {
      // b.yd: courtyards found in the lidar (cut out like OSM inner rings)
      const p = b.p, holes = (b.ho || []).concat(b.yd || []), style = b.s, rnd = CE.hashId(b.id), seed = Math.floor(rnd * 97);
      const wallCol = tagColor(b, b.c) || PALETTE[style][Math.floor(rnd * PALETTE[style].length)];
      const ring = b.rs === 5 && b.rh > 0 && b.rw > 0;                    // roof round a courtyard / L / U shape
      const pitched = ring || (b.rs > 0 && b.rh > 0 && !holes.length);
      const roofCol = tagColor(b, b.rc) || (pitched ? ROOF_PITCHED : ROOF_FLAT)[Math.floor(CE.hash2(b.id, 3) * (pitched ? 7 : 4))];
      const sty = [style, seed, 1], bay = BAY[style], fl = b.fl ? Math.max(2.4, (top - gAvg) / b.fl) : FLOOR[style];
      // roof planes as linear functions of world x, z:  P(x, z) = A x + B z + C
      let planes = [[0, 0, 0]], rh = 0;
      if (pitched && !ring) {
        const c = Math.cos(b.ra), s = Math.sin(b.ra);
        let u0 = Infinity, u1 = -Infinity, v0 = Infinity, v1 = -Infinity;
        for (let i = 0; i < p.length; i += 2) {
          const u = p[i] * c + p[i + 1] * s, v = -p[i] * s + p[i + 1] * c;
          u0 = Math.min(u0, u); u1 = Math.max(u1, u); v0 = Math.min(v0, v); v1 = Math.max(v1, v);
        }
        const uc = (u0 + u1) / 2, vc = (v0 + v1) / 2;
        // u = x c + z s - uc, v = -x s + z c - vc
        planes = CE.ROOF_PLANES(b.rs, (u1 - u0) / 2, (v1 - v0) / 2).map(([a, bb, k]) =>
          [a * c - bb * s, a * s + bb * c, k - a * uc - bb * vc]);
        rh = b.rh;
      }
      const roofY = (x, z) => { let m = Infinity; for (const q of planes) m = Math.min(m, q[0] * x + q[1] * z + q[2]); return top + rh * m; };

      for (const [ring, isHole] of [[p, false], ...holes.map(h => [h, true])]) {
        const sign = (ringArea(ring) > 0) !== isHole ? 1 : -1;
        let u = 0;
        for (let i = 0; i < ring.length; i += 2) {
          const j = (i + 2) % ring.length, ax = ring[i], az = ring[i + 1], bx = ring[j], bz = ring[j + 1];
          const dx = bx - ax, dz = bz - az, L = Math.hypot(dx, dz); if (L < 0.05) continue;
          const nx = sign * dz / L, nz = -sign * dx / L;
          const bays = Math.max(1, Math.round(L / bay)), u1 = u + bays;
          // split where two roof planes swap (ridge / hip lines cross this edge)
          const ts = [0, 1];
          for (let m = 0; m < planes.length; m++) for (let k = m + 1; k < planes.length; k++) {
            const P = planes[m], Q = planes[k];
            const ga = (P[0] - Q[0]) * ax + (P[1] - Q[1]) * az + P[2] - Q[2], gb = (P[0] - Q[0]) * bx + (P[1] - Q[1]) * bz + P[2] - Q[2];
            if ((ga < 0) !== (gb < 0) && Math.abs(ga - gb) > 1e-9) { const t = ga / (ga - gb); if (t > 1e-4 && t < 1 - 1e-4) ts.push(t); }
          }
          ts.sort((x, y) => x - y);
          let yMax = top;
          for (let q = 0; q + 1 < ts.length; q++) {
            const t0 = ts[q], t1 = ts[q + 1], x0 = ax + dx * t0, z0 = az + dz * t0, x1 = ax + dx * t1, z1 = az + dz * t1;
            const ya = roofY(x0, z0), yb = roofY(x1, z1); yMax = Math.max(yMax, ya, yb);
            this.wall(x0, z0, x1, z1, bottom, bottom, ya, nx, nz, u + bays * t0, u + bays * t1,
              (bottom - gAvg) / fl, (bottom - gAvg) / fl, (ya - gAvg) / fl, wallCol, sty, yb, (yb - gAvg) / fl);
          }
          u = u1;
          CE.walls.add({ ax, az, bx, bz, y0: bottom, y1: yMax }, ax, az, bx, bz);
        }
      }
      if (!pitched) { this.flatRoof(p, holes, top, roofCol, seed); return; }
      if (ring) { this.ringRoof(p, holes, top, b.rh, b.rw, roofCol, seed); return; }
      // one roof face per plane: the footprint clipped to where that plane is the lowest one
      const rsty = [0, seed, 0];
      planes.forEach((P, m) => {
        let poly = []; for (let i = 0; i < p.length; i += 2) poly.push([p[i], p[i + 1]]);
        for (let k = 0; k < planes.length && poly.length >= 3; k++) {
          if (k === m) continue;
          const Q = planes[k], g = v => (P[0] - Q[0]) * v[0] + (P[1] - Q[1]) * v[1] + P[2] - Q[2];
          poly = clipHalf(poly, g);
        }
        const clean = []; for (const v of poly) { const l = clean[clean.length - 1]; if (!l || Math.hypot(l[0] - v[0], l[1] - v[1]) > 0.01) clean.push(v); }
        if (clean.length > 2 && Math.hypot(clean[0][0] - clean[clean.length - 1][0], clean[0][1] - clean[clean.length - 1][1]) < 0.01) clean.pop();
        if (clean.length < 3) return;
        const contour = clean.map(v => new THREE.Vector2(v[0], v[1]));
        let faces; try { faces = THREE.ShapeUtils.triangulateShape(contour, []); } catch (e) { return; }
        const Y = v => top + rh * (P[0] * v.x + P[1] * v.y + P[2]);
        for (const f of faces) {
          const a = contour[f[0]], bb = contour[f[1]], c = contour[f[2]];
          this.upTri([a.x, Y(a), a.y], [bb.x, Y(bb), bb.y], [c.x, Y(c), c.y], roofCol, rsty);
        }
      });
    }

    /* Ring roof (lidar model "skeleton"): height rises with the distance to the nearest wall, rh * min(1, d / rw),
       so every wing gets a hipped roof with its ridge down the middle, also round courtyards. The surface is
       not planar, so the triangulated footprint is subdivided to ~1.2 m and every vertex gets its height. */
    ringRoof(p, holes, top, rh, rw, col, seed) {
      const V = r => { const a = []; for (let i = 0; i < r.length; i += 2) a.push(new THREE.Vector2(r[i], r[i + 1])); return a; };
      const contour = V(p), hv = holes.map(V), rings = [p, ...holes];
      let faces; try { faces = THREE.ShapeUtils.triangulateShape(contour, hv); } catch (e) { return; }
      const all = contour.concat(...hv), sty = [0, seed, 0], cache = new Map();
      const H = (x, z) => {
        const key = Math.round(x * 20) + ',' + Math.round(z * 20); let y = cache.get(key);
        if (y === undefined) {
          let d = Infinity;
          for (const r of rings) for (let i = 0; i < r.length; i += 2) {
            const j = (i + 2) % r.length; d = Math.min(d, CE.segDist(x, z, r[i], r[i + 1], r[j], r[j + 1]));
          }
          y = top + rh * Math.min(1, d / rw); cache.set(key, y);
        }
        return y;
      };
      for (const f of faces) {
        const A = all[f[0]], B = all[f[1]], Cc = all[f[2]];
        const edge = Math.max(A.distanceTo(B), B.distanceTo(Cc), Cc.distanceTo(A)), n = Math.min(24, Math.max(1, Math.ceil(edge / 1.2)));
        // barycentric grid: point (i, j) = A + (B - A) i / n + (C - A) j / n
        const P = (i, j) => { const x = A.x + (B.x - A.x) * i / n + (Cc.x - A.x) * j / n, z = A.y + (B.y - A.y) * i / n + (Cc.y - A.y) * j / n; return [x, H(x, z), z]; };
        for (let j = 0; j < n; j++) for (let i = 0; i + j < n; i++) {
          this.upTri(P(i, j), P(i + 1, j), P(i, j + 1), col, sty);
          if (i + j + 1 < n) this.upTri(P(i + 1, j), P(i + 1, j + 1), P(i, j + 1), col, sty);
        }
      }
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
      g.setAttribute('ftrim', new THREE.Float32BufferAttribute(this.ftrim, 3));
      g.setAttribute('fgnd', new THREE.Float32BufferAttribute(this.fgnd, 3));
      g.computeBoundingSphere();
      const m = new THREE.Mesh(g, material); m.castShadow = true; m.receiveShadow = true; m.renderOrder = 1;
      return m;
    }
  };
})(window.CE);
