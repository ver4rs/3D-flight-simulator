/* City engine – HUD: speed, street name, altitude, clock, FPS, minimap (cut from the ground canvas)
   and a full-screen map (M). */
'use strict';
(function (CE) {
  const $ = id => document.getElementById(id);
  CE.Hud = class {
    constructor(ground, hf) {
      this.ground = ground; this.hf = hf; this.cache = {}; this.mapT = 0; this.fps = 60;
      this.mini = $('minimap'); this.mctx = this.mini.getContext('2d');
      this.big = $('bigmap'); this.bctx = this.big.getContext('2d'); this.bigOn = false;
    }
    set(id, v) { if (this.cache[id] !== v) { this.cache[id] = v; $(id).textContent = v; } }
    toggleMap() { this.bigOn = !this.bigOn; this.big.style.display = this.bigOn ? 'block' : 'none'; }
    update(dt, s) {
      this.fps += (1 / Math.max(dt, 1e-3) - this.fps) * 0.05;
      this.set('speed', s.drone ? 'DRONE' : String(Math.round(Math.abs(s.speed) * 3.6)));
      this.set('unit', s.drone ? '' : 'km/h');
      this.set('street', s.street || '');
      this.set('alt', `${Math.round(s.alt)} m n. m.`);
      this.set('clock', s.clock);
      this.set('fps', `${Math.round(this.fps)} fps · ${s.tiles}`);
      this.mapT -= dt; if (this.mapT < 0) { this.mapT = 0.1; this.drawMini(s); if (this.bigOn) this.drawBig(s); }
    }
    // north-up minimap 300 m around the player
    drawMini(s) {
      const c = this.mctx, W = this.mini.width, g = this.ground, R = 300;
      const [u, v] = g.toCanvas(s.x, s.z), su = R * g.sx, sv = R * g.sz;
      c.fillStyle = '#b9b49c'; c.fillRect(0, 0, W, W);
      c.drawImage(g.cv, u - su, v - sv, su * 2, sv * 2, 0, 0, W, W);
      this.line(c, (cu, cv) => [(cu - u + su) * W / (2 * su), (cv - v + sv) * W / (2 * sv)], 4);
      this.arrow(c, W / 2, W / 2, s.heading, 9);
    }
    drawBig(s) {
      const c = this.bctx, g = this.ground, W = this.big.width = innerWidth, H = this.big.height = innerHeight;
      const k = Math.min(W / g.cv.width, H / g.cv.height) * 0.95, ox = (W - g.cv.width * k) / 2, oy = (H - g.cv.height * k) / 2;
      c.fillStyle = 'rgba(10,14,20,0.85)'; c.fillRect(0, 0, W, H); c.drawImage(g.cv, ox, oy, g.cv.width * k, g.cv.height * k);
      this.line(c, (cu, cv) => [ox + cu * k, oy + cv * k], 3);
      const [u, v] = g.toCanvas(s.x, s.z); this.arrow(c, ox + u * k, oy + v * k, s.heading, 11);
    }
    // the active route (set by main.js) as a line; map = ground-canvas coords -> screen coords
    line(c, map, width) {
      if (!this.route) return;
      c.save(); c.beginPath();
      this.route.forEach(([x, z], i) => { const [a, b] = map(...this.ground.toCanvas(x, z)); if (i) c.lineTo(a, b); else c.moveTo(a, b); });
      c.lineJoin = 'round'; c.lineCap = 'round';
      c.strokeStyle = '#ffffff'; c.lineWidth = width + 3; c.stroke();
      c.strokeStyle = '#0aa8d8'; c.lineWidth = width; c.stroke(); c.restore();
    }
    arrow(c, x, y, th, r) {
      c.save(); c.translate(x, y); c.rotate(-th + Math.PI);     // heading: (sin th, cos th) in x east / z south
      c.beginPath(); c.moveTo(0, -r); c.lineTo(r * 0.7, r * 0.8); c.lineTo(0, r * 0.4); c.lineTo(-r * 0.7, r * 0.8); c.closePath();
      c.fillStyle = '#ff3b30'; c.strokeStyle = '#fff'; c.lineWidth = 2; c.fill(); c.stroke(); c.restore();
    }
  };
})(window.CE);
