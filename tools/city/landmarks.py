"""Hand-made landmarks and driving routes for a city (cities/<id>/landmarks.json -> data/landmarks.js).

landmarks.json
  places   named spots the player can jump to:      {"id", "name", "lat", "lon", "key"?}
  objects  hand-made models placed in the world:    {"type", "lat", "lon", "rot"?, ...type parameters}
           (types are built by engine/landmarks.js; rot is in degrees, clockwise from north, like a compass)
  routes   driving routes between two places:       {"id", "name", "from", "to"}

Routes are found here, at bake time, with Dijkstra over the cached OpenStreetMap roads: only roads a car may use,
one-way streets respected, smaller streets made a little "longer" so the route prefers the main roads.
"""
import glob
import heapq
import json
import math
import os

# cost factor per highway kind (None = not for cars)
ROAD_COST = {
    'motorway': 1.0, 'trunk': 1.0, 'primary': 1.0, 'secondary': 1.0, 'tertiary': 1.05, 'unclassified': 1.15,
    'residential': 1.25, 'living_street': 1.5, 'road': 1.3, 'service': 1.8, 'busway': None,
    'motorway_link': 1.0, 'trunk_link': 1.0, 'primary_link': 1.0, 'secondary_link': 1.0, 'tertiary_link': 1.05,
}


def latest_osm(cache):
    files = sorted(glob.glob(os.path.join(cache, 'osm-*.json')), key=os.path.getmtime)
    return files[-1] if files else None


class RoadGraph:
    """Directed graph of OSM nodes joined by drivable ways (lengths in local metres)."""

    def __init__(self, osm, proj):
        self.xy, self.edges = {}, {}
        for el in osm['elements']:
            t = el.get('tags', {})
            cost = ROAD_COST.get(t.get('highway'))
            if el['type'] != 'way' or cost is None or t.get('area') == 'yes' or t.get('access') in ('no', 'private'):
                continue
            nodes, geom = el.get('nodes', []), el.get('geometry', [])
            if len(nodes) != len(geom) or len(nodes) < 2:
                continue
            for n, g in zip(nodes, geom):
                self.xy[n] = proj.proj(g['lat'], g['lon'])
            ow = t.get('oneway', '')
            fwd = ow != '-1'
            back = not (ow in ('yes', '1', 'true') or t.get('junction') in ('roundabout', 'circular')) or ow == '-1'
            for a, b in zip(nodes, nodes[1:]):
                d = math.dist(self.xy[a], self.xy[b]) * cost
                if fwd:
                    self.edges.setdefault(a, []).append((b, d))
                if back:
                    self.edges.setdefault(b, []).append((a, d))

    def nearest(self, x, z):
        return min((n for n in self.xy if n in self.edges), key=lambda n: math.dist(self.xy[n], (x, z)))

    def route(self, a, b):
        dist, prev, todo = {a: 0.0}, {}, [(0.0, a)]
        while todo:
            d, n = heapq.heappop(todo)
            if n == b:
                break
            if d > dist[n]:
                continue
            for m, w in self.edges.get(n, ()):
                if d + w < dist.get(m, 1e18):
                    dist[m], prev[m] = d + w, n
                    heapq.heappush(todo, (d + w, m))
        if b not in dist:
            return None
        path = [b]
        while path[-1] != a:
            path.append(prev[path[-1]])
        return [self.xy[n] for n in reversed(path)]


def bake(city_dir, out, proj):
    """Writes data/landmarks.js; returns a one-line summary (or None when the city has no landmarks.json)."""
    path = os.path.join(city_dir, 'landmarks.json')
    if not os.path.exists(path):
        return None
    src = json.load(open(path, encoding='utf-8'))
    places = {}
    for p in src.get('places', []):
        x, z = proj.proj(p['lat'], p['lon'])
        places[p['id']] = {**{k: v for k, v in p.items() if k not in ('lat', 'lon')}, 'x': round(x, 1), 'z': round(z, 1)}
    objects = []
    for o in src.get('objects', []):
        if str(o.get('type', '')).startswith('_'):
            continue
        x, z = proj.proj(o['lat'], o['lon'])
        objects.append({**{k: v for k, v in o.items() if k not in ('lat', 'lon')}, 'x': round(x, 1), 'z': round(z, 1)})
    routes = []
    if src.get('routes'):
        osm_path = latest_osm(os.path.join(out, '.cache'))
        if not osm_path:
            raise SystemExit('landmarks.json has routes but no cached OSM data: run the full bake first')
        graph = RoadGraph(json.load(open(osm_path, encoding='utf-8')), proj)
        for r in src['routes']:
            a, b = places[r['from']], places[r['to']]
            pts = graph.route(graph.nearest(a['x'], a['z']), graph.nearest(b['x'], b['z']))
            if not pts:
                print(f"    route {r['id']}: no drivable way found")
                continue
            length = sum(math.dist(p, q) for p, q in zip(pts, pts[1:]))
            flat = [round(v, 1) for p in pts for v in p]
            routes.append({**r, 'p': flat, 'len': round(length)})
    payload = {'places': list(places.values()), 'objects': objects, 'routes': routes}
    body = json.dumps(payload, ensure_ascii=False, separators=(',', ':'))
    with open(os.path.join(out, 'landmarks.js'), 'w', encoding='utf-8') as f:
        f.write('/* Generated by tools/city/fetch_city.py from landmarks.json */\n'
                f'(window.CITY_DATA = window.CITY_DATA || {{ tiles: {{}} }}).landmarks = {body};\n')
    lens = ', '.join(f"{r['id']} {r['len'] / 1000:.1f} km" for r in routes)
    return f'{len(places)} places, {len(objects)} objects, routes: {lens or "none"}'
