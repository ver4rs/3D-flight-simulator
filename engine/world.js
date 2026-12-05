/* City engine – world: streams the 1 km tiles (nearest to the player first) and builds each one as a
   generator, so the main loop can spend a fixed time budget per frame on it and never stalls. */
'use strict';
(function (CE) {
  CE.World = class {
    constructor(scene, city, hf, ground, trees, cityId) {
      Object.assign(this, { scene, city, hf, ground, trees, cityId });
      this.mat = { building: CE.makeBuildingMaterial(CE.U), road: CE.makeRoadMaterial() };
      this.pending = city.meta.tileList.slice();
      this.queue = []; this.loading = false; this.built = 0; this.total = this.pending.length;
      this.stats = { buildings: 0, roads: 0 };
      this.props = new CE.StreetProps(scene, hf, CE.U);
    }
    async loadTile(k) {
      const tiles = window.CITY_DATA.tiles;
      if (!tiles[k]) await CE.loadScript(`cities/${this.cityId}/data/tile_${k}.js`);
      const d = tiles[k]; delete tiles[k]; return d;
    }

    // Facade over the builders: everything one tile needs, yielding between pieces of work
    * buildTile(k, d) {
      const roads = new CE.RoadBuilder(this.hf, this.ground), houses = new CE.BuildingBuilder(this.hf);
      let n = 0;
      for (const w of d.r) { roads.addRoad(w); if (++n % 40 === 0) yield; }
      for (const w of d.rl) { roads.addRail(w); if (++n % 40 === 0) yield; }
      for (const b of d.b) {
        houses.add(b); this.ground.paintPoly(b.p, b.yd ? (b.ho || []).concat(b.yd) : b.ho, '#9d978c');
        if (++n % 30 === 0) yield;
      }
      for (let i = 0; i < d.tr.length; i += 2) this.trees.add(d.tr[i], d.tr[i + 1], 'leaf', 0.8 + CE.hash2(i, 1) * 0.5);
      yield;
      const rm = roads.build(this.mat.road); if (rm) this.scene.add(rm);
      yield;
      const bm = houses.build(this.mat.building); if (bm) this.scene.add(bm);
      yield;
      this.props.buildTile(d);                     // after roads and buildings: lamps and stops avoid them
      yield;
      this.trees.buildChunk(k);
      this.signals = (this.signals || 0) + d.sg.length / 2;
      this.stats.buildings += d.b.length; this.stats.roads += d.r.length;
      this.built++;
      CE.bus.emit('tile', { k, built: this.built, total: this.total });
      if (this.built === this.total) {             // trees in the terrain margin outside the playable tiles
        for (const key of this.trees.chunks.keys()) this.trees.buildChunk(key);
        CE.bus.emit('world-ready', this.stats);
      }
    }

    // build the given tiles right away (loading screen)
    async buildNow(keys) {
      for (const k of keys) {
        this.pending.splice(this.pending.indexOf(k), 1);
        const g = this.buildTile(k, await this.loadTile(k)); while (!g.next().done) { /* all at once */ }
      }
    }
    nearestPending(x, z) {
      let bi = -1, bd = Infinity;
      this.pending.forEach((k, i) => { const [tx, tz] = k.split('_').map(Number), d = (tx * CE.TILE - x) ** 2 + (tz * CE.TILE - z) ** 2; if (d < bd) { bd = d; bi = i; } });
      return bi;
    }
    // per frame: keep one tile loading in the background, run the build queue for at most `budget` ms
    update(focus, budget) {
      if (!this.loading && this.pending.length && this.queue.length < 1) {
        const k = this.pending.splice(this.nearestPending(focus.x, focus.z), 1)[0];
        this.loading = true;
        this.loadTile(k).then(d => { this.queue.push(this.buildTile(k, d)); this.loading = false; })
          .catch(e => { console.warn('tile failed', k, e); this.loading = false; this.built++; });
      }
      const t0 = performance.now();
      while (this.queue.length && performance.now() - t0 < budget) if (this.queue[0].next().done) this.queue.shift();
    }
    // the tiles nearest to a point (for the loading screen)
    nearestKeys(x, z, n) {
      return this.pending.slice().sort((a, b) => {
        const [ax, az] = a.split('_').map(Number), [bx, bz] = b.split('_').map(Number);
        return ((ax * CE.TILE - x) ** 2 + (az * CE.TILE - z) ** 2) - ((bx * CE.TILE - x) ** 2 + (bz * CE.TILE - z) ** 2);
      }).slice(0, n);
    }
  };
})(window.CE);
