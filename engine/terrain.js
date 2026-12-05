/* City engine – terrain: heightfield from the baked grid, chunked ground mesh, and the ground canvas
   (land use painted from OSM) that textures it and doubles as the minimap. */
'use strict';
(function (CE) {
  /* Height grid: nx * nz samples every res metres from (x0, z0). Heights are stored relative to `base`
     (the lowest point) so the world sits near y = 0; altitude above sea level = y + base. */
  CE.Heightfield = class {
    constructor(T, step = 1) {
      const bin = atob(T.b64), u8 = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i);
      const src = new Uint16Array(u8.buffer);
      this.base = Math.floor(T.min);
      this.res = T.res * step; this.x0 = T.x0; this.z0 = T.z0;
      this.nx = Math.floor((T.nx - 1) / step) + 1; this.nz = Math.floor((T.nz - 1) / step) + 1;
      this.x1 = this.x0 + (this.nx - 1) * this.res; this.z1 = this.z0 + (this.nz - 1) * this.res;
      this.h = new Float32Array(this.nx * this.nz);
      for (let j = 0; j < this.nz; j++) for (let i = 0; i < this.nx; i++)
        this.h[j * this.nx + i] = src[j * step * T.nx + i * step] * T.scale + T.off - this.base;
    }
    at(i, j) {
      i = i < 0 ? 0 : i >= this.nx ? this.nx - 1 : i; j = j < 0 ? 0 : j >= this.nz ? this.nz - 1 : j;
      return this.h[j * this.nx + i];
    }
    // exactly the two triangles the ground mesh uses (diagonal from (i+1, j) to (i, j+1)), so cars sit on the visible ground
    sample(x, z) {
      const fx = (x - this.x0) / this.res, fz = (z - this.z0) / this.res;
      const i = Math.floor(fx), j = Math.floor(fz), u = fx - i, v = fz - j;
      const h00 = this.at(i, j), h10 = this.at(i + 1, j), h01 = this.at(i, j + 1), h11 = this.at(i + 1, j + 1);
      return u + v <= 1 ? h00 + (h10 - h00) * u + (h01 - h00) * v : h11 + (h01 - h11) * (1 - u) + (h10 - h11) * (1 - v);
    }
    normal(i, j) {
      const dx = (this.at(i + 1, j) - this.at(i - 1, j)) / (2 * this.res), dz = (this.at(i, j + 1) - this.at(i, j - 1)) / (2 * this.res);
      const l = Math.hypot(dx, 1, dz); return [-dx / l, 1 / l, -dz / l];
    }
  };

  const GROUND_COLORS = {
    base: '#b9b49c', residential: '#c2bca8', campus: '#c9c0aa', industrial: '#b3aca1', farmland: '#c8c08a', meadow: '#a9bf78',
    orchard: '#9fbb6f', allotments: '#a9b873', construction: '#c4b393', grass: '#97bd6b', scrub: '#86a35f', forest: '#5f8a49',
    park: '#8fba68', cemetery: '#93a77f', wetland: '#8fa98a', sand: '#e0d3a6', rock: '#a7a39a', pitch: '#76ad69', track: '#c27a5a',
    paved: '#a9a59c', plaza: '#cfc6b4', water: '#5a93bf'
  };
  CE.GROUND_COLORS = GROUND_COLORS;

  /* Ground: the terrain mesh in 1 km chunks (off-screen chunks are culled) with one canvas texture.
     Tiles paint roads and footprints into the canvas as they are built (see world.js). */
  CE.Ground = class {
    constructor(scene, hf, city) {
      this.hf = hf; this.scene = scene;
      const W = hf.x1 - hf.x0, H = hf.z1 - hf.z0, px = CE.Q.groundPx;
      this.cv = document.createElement('canvas');
      this.cv.width = W >= H ? px : Math.round(px * W / H); this.cv.height = H >= W ? px : Math.round(px * H / W);
      this.sx = this.cv.width / W; this.sz = this.cv.height / H;
      this.ctx = this.cv.getContext('2d');
      this.ctx.fillStyle = GROUND_COLORS.base; this.ctx.fillRect(0, 0, this.cv.width, this.cv.height);
      this.tex = new THREE.CanvasTexture(this.cv);
      this.tex.anisotropy = 8;
      this.dirty = false; this.updateT = 0;
      this.paintAreas(city.areas); this.paintWaterways(city.waterways);
      this.material = new THREE.MeshLambertMaterial({ map: this.tex });
      this.material.onBeforeCompile = sh => {             // fine noise so large flat areas do not look like plastic
        sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nvarying vec3 vGW;')
          .replace('#include <begin_vertex>', '#include <begin_vertex>\nvGW = (modelMatrix * vec4(position, 1.0)).xyz;');
        sh.fragmentShader = sh.fragmentShader.replace('#include <common>', `#include <common>
varying vec3 vGW;
float gn(vec2 p){ vec2 i = floor(p), f = fract(p); f = f * f * (3. - 2. * f);
  float a = fract(sin(dot(i, vec2(127.1, 311.7))) * 43758.5), b = fract(sin(dot(i + vec2(1., 0.), vec2(127.1, 311.7))) * 43758.5);
  float c = fract(sin(dot(i + vec2(0., 1.), vec2(127.1, 311.7))) * 43758.5), d = fract(sin(dot(i + vec2(1., 1.), vec2(127.1, 311.7))) * 43758.5);
  return mix(mix(a, b, f.x), mix(c, d, f.x), f.y); }`)
          .replace('#include <map_fragment>', `#include <map_fragment>
  diffuseColor.rgb *= 0.88 + 0.09 * gn(vGW.xz * 0.7) + 0.06 * gn(vGW.xz * 0.06);`);
      };
      this.buildMesh();
    }
    toCanvas(x, z) { return [(x - this.hf.x0) * this.sx, (z - this.hf.z0) * this.sz]; }
    path(p) {
      const c = this.ctx;
      for (let i = 0; i < p.length; i += 2) { const [u, v] = this.toCanvas(p[i], p[i + 1]); i ? c.lineTo(u, v) : c.moveTo(u, v); }
      c.closePath();
    }
    paintPoly(p, holes, color) {
      const c = this.ctx; c.beginPath(); this.path(p); if (holes) for (const h of holes) this.path(h);
      c.fillStyle = color; c.fill('evenodd'); this.dirty = true;
    }
    paintLine(p, width, color, dash) {
      const c = this.ctx; c.beginPath();
      for (let i = 0; i < p.length; i += 2) { const [u, v] = this.toCanvas(p[i], p[i + 1]); i ? c.lineTo(u, v) : c.moveTo(u, v); }
      c.lineWidth = Math.max(1, width * this.sx); c.strokeStyle = color; c.lineCap = 'round'; c.lineJoin = 'round';
      c.setLineDash(dash || []); c.stroke(); c.setLineDash([]); this.dirty = true;
    }
    paintAreas(areas) { for (const a of areas) this.paintPoly(a.p, a.ho, GROUND_COLORS[a.k] || GROUND_COLORS.base); }
    paintWaterways(ways) { for (const w of ways) this.paintLine(w.p, w.w, GROUND_COLORS.water); }
    // re-upload the canvas at most every 1.5 s (uploading 4096^2 every frame would stall)
    update(dt) { this.updateT -= dt; if (this.dirty && this.updateT < 0) { this.tex.needsUpdate = true; this.dirty = false; this.updateT = 1.5; } }

    buildMesh() {
      const hf = this.hf, step = Math.round(1000 / hf.res), n = hf.nx;
      for (let cj = 0; cj * step < hf.nz - 1; cj++) for (let ci = 0; ci * step < hf.nx - 1; ci++) {
        const i0 = ci * step, j0 = cj * step, i1 = Math.min(hf.nx - 1, i0 + step), j1 = Math.min(hf.nz - 1, j0 + step);
        const w = i1 - i0 + 1, h = j1 - j0 + 1;
        const pos = new Float32Array(w * h * 3), nor = new Float32Array(w * h * 3), uv = new Float32Array(w * h * 2);
        const idx = new Uint32Array((w - 1) * (h - 1) * 6);
        for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) {
          const k = j * w + i, gi = i0 + i, gj = j0 + j;
          pos[k * 3] = hf.x0 + gi * hf.res; pos[k * 3 + 1] = hf.h[gj * n + gi]; pos[k * 3 + 2] = hf.z0 + gj * hf.res;
          nor.set(hf.normal(gi, gj), k * 3); uv[k * 2] = gi / (hf.nx - 1); uv[k * 2 + 1] = 1 - gj / (hf.nz - 1);
        }
        let t = 0;
        for (let j = 0; j < h - 1; j++) for (let i = 0; i < w - 1; i++) {
          const a = j * w + i, b = (j + 1) * w + i, c = a + 1, d = b + 1;
          idx[t++] = a; idx[t++] = b; idx[t++] = c; idx[t++] = c; idx[t++] = b; idx[t++] = d;
        }
        const g = new THREE.BufferGeometry();
        g.setAttribute('position', new THREE.BufferAttribute(pos, 3)); g.setAttribute('normal', new THREE.BufferAttribute(nor, 3));
        g.setAttribute('uv', new THREE.BufferAttribute(uv, 2)); g.setIndex(new THREE.BufferAttribute(idx, 1));
        g.computeBoundingSphere();
        const m = new THREE.Mesh(g, this.material); m.receiveShadow = true; m.renderOrder = 2;
        this.scene.add(m);
      }
      // flat skirt far beyond the data so the horizon is never empty (hidden in the fog)
      const skirt = new THREE.Mesh(new THREE.PlaneGeometry(40000, 40000), new THREE.MeshLambertMaterial({ color: 0x8fa36e }));
      skirt.rotation.x = -Math.PI / 2; skirt.position.set((hf.x0 + hf.x1) / 2, -2, (hf.z0 + hf.z1) / 2); skirt.renderOrder = 4;
      this.scene.add(skirt);
    }
  };
})(window.CE);
