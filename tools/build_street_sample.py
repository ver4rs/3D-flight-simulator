#!/usr/bin/env python3
"""
Build a small "game-style" sample scene (one street in Liptovský Mikuláš) for
demos/street_sample.html: buildings as clean 3D models instead of a draped lidar surface.

For a square around --lat/--lon (default: Palúdzka, inside the DMP export) it writes
<out>/scene.json and <out>/ortho.jpg:
  - ground: DMR 5.0 bare-earth heights (WCS, 2 m grid) and a 20 cm ZBGIS orthophoto
  - buildings: OpenStreetMap footprints; base, eave and ridge heights and the roof shape
    (flat / gabled / hipped) are measured from the DMP 1.0 lidar surface (data/liptov/lidar)
  - trees: local maxima of the canopy height model (DMP minus DMR) outside buildings
All coordinates are local metres in ETRS89 / UTM 34N (EPSG:3046): x east, y north,
heights in metres above the lowest ground point of the scene.
"""
import argparse
import array
import gzip
import json
import math
import os
import sys
import urllib.parse

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import fetch_liptov_data as liptov  # noqa: E402  (shared geodesy, HTTP and TIFF helpers)

ATTRIBUTION = ('Ortofoto © GKÚ Bratislava, NLC · DMR 5.0, DMP 1.0 © ÚGKK SR (CC BY 4.0) · '
               'Budovy © OpenStreetMap contributors (ODbL)')


# ---------------------------------------------------------------- geodesy
def utm_to_ll(east, north):
    """Numerical inverse of liptov.ll_to_utm (Newton iterations)."""
    lat, lon = 49.08, 19.6
    for _ in range(10):
        e0, n0 = liptov.ll_to_utm(lat, lon)
        d = 1e-5
        e1, n1 = liptov.ll_to_utm(lat + d, lon)
        e2, n2 = liptov.ll_to_utm(lat, lon + d)
        a, b, c, dd = (e1 - e0) / d, (e2 - e0) / d, (n1 - n0) / d, (n2 - n0) / d
        de, dn = east - e0, north - n0
        det = a * dd - b * c
        lat += (dd * de - b * dn) / det
        lon += (-c * de + a * dn) / det
        if abs(de) < 1e-3 and abs(dn) < 1e-3:
            break
    return lat, lon


# ---------------------------------------------------------------- grids
class Grid:
    """Regular grid, row 0 = north, samples at cell centres of a local square."""

    def __init__(self, n, half, data):
        self.n, self.half, self.data = n, half, data

    def at(self, x, y):
        cell = 2 * self.half / self.n
        fx = (x + self.half) / cell - 0.5
        fy = (self.half - y) / cell - 0.5
        x0 = max(0, min(self.n - 2, int(math.floor(fx))))
        y0 = max(0, min(self.n - 2, int(math.floor(fy))))
        tx, ty = min(max(fx - x0, 0), 1), min(max(fy - y0, 0), 1)
        d, n = self.data, self.n
        top = d[y0 * n + x0] * (1 - tx) + d[y0 * n + x0 + 1] * tx
        bot = d[(y0 + 1) * n + x0] * (1 - tx) + d[(y0 + 1) * n + x0 + 1] * tx
        return top * (1 - ty) + bot * ty


def fetch_dmr(ce, cn, half, n):
    """DMR 5.0 ellipsoidal heights from the INSPIRE WCS, n x n cell-centred samples."""
    params = [
        ('service', 'WCS'), ('version', '2.0.1'), ('request', 'GetCoverage'),
        ('coverageId', 'el__EL.GridCoverage'), ('format', 'image/tiff'),
        ('subset', f'E({ce - half},{ce + half})'), ('subset', f'N({cn - half},{cn + half})'),
        ('scaleSize', f'i({n}),j({n})'),
    ]
    blob, ctype = liptov.fetch(liptov.DEM_WCS + '?' + urllib.parse.urlencode(params), timeout=300)
    if 'tiff' not in ctype:
        raise RuntimeError(f'WCS failed: {ctype} {blob[:200]!r}')
    w, h, data = liptov.read_float_tiff(blob)
    if (w, h) != (n, n):
        raise RuntimeError(f'unexpected WCS size {w}x{h}')
    return Grid(n, half, data)


def load_dmp(path):
    meta = json.load(open(os.path.join(path, 'dmp.json')))
    data = array.array('H')
    data.frombytes(gzip.open(os.path.join(path, 'dmp.bin.gz')).read())
    if sys.byteorder == 'big':
        data.byteswap()
    return meta, data


def dmp_local_grid(meta, data, ce, cn, half, n, offset):
    """Resample the WGS84 DMP grid onto the local square; heights become ellipsoidal (+offset)."""
    cell = 2 * half / n
    lattice = 20                                    # exact inverse every 20 cells, linear in between
    lpts = {}
    for j in range(0, n + lattice, lattice):
        for i in range(0, n + lattice, lattice):
            lpts[i, j] = utm_to_ll(ce - half + (i + 0.5) * cell, cn + half - (j + 0.5) * cell)
    out = array.array('f', [float('nan')]) * (n * n)
    W, H = meta['width'], meta['height']
    for j in range(n):
        j0 = (j // lattice) * lattice
        fj = (j - j0) / lattice
        for i in range(n):
            i0 = (i // lattice) * lattice
            fi = (i - i0) / lattice
            a, b = lpts[i0, j0], lpts[i0 + lattice, j0]
            c, d = lpts[i0, j0 + lattice], lpts[i0 + lattice, j0 + lattice]
            lat = (a[0] * (1 - fi) + b[0] * fi) * (1 - fj) + (c[0] * (1 - fi) + d[0] * fi) * fj
            lon = (a[1] * (1 - fi) + b[1] * fi) * (1 - fj) + (c[1] * (1 - fi) + d[1] * fi) * fj
            fx = (lon - meta['west']) / (meta['east'] - meta['west']) * (W - 1)
            fy = (meta['north'] - lat) / (meta['north'] - meta['south']) * (H - 1)
            x0, y0 = int(fx), int(fy)
            if x0 < 0 or y0 < 0 or x0 >= W - 1 or y0 >= H - 1:
                continue
            tx, ty = fx - x0, fy - y0
            k = y0 * W + x0
            v = [data[k], data[k + 1], data[k + W], data[k + W + 1]]
            if 0 in v:
                continue
            h = (v[0] * (1 - tx) + v[1] * tx) * (1 - ty) + (v[2] * (1 - tx) + v[3] * tx) * ty
            out[j * n + i] = meta['base'] + h / 10 + offset
    return Grid(n, half, out)


# ---------------------------------------------------------------- polygons
def point_in_poly(x, y, pts):
    inside = False
    j = len(pts) - 1
    for i in range(len(pts)):
        xi, yi = pts[i]
        xj, yj = pts[j]
        if (yi > y) != (yj > y) and x < (xj - xi) * (y - yi) / (yj - yi) + xi:
            inside = not inside
        j = i
    return inside


def dist_to_edges(x, y, pts):
    best = float('inf')
    for i in range(len(pts)):
        (ax, ay), (bx, by) = pts[i], pts[(i + 1) % len(pts)]
        dx, dy = bx - ax, by - ay
        t = max(0, min(1, ((x - ax) * dx + (y - ay) * dy) / (dx * dx + dy * dy or 1)))
        best = min(best, math.hypot(x - ax - t * dx, y - ay - t * dy))
    return best


def polygon_area(pts):
    return abs(sum(pts[i][0] * pts[(i + 1) % len(pts)][1] - pts[(i + 1) % len(pts)][0] * pts[i][1]
                   for i in range(len(pts)))) / 2


def min_area_rect(pts):
    """Oriented bounding rectangle: (cx, cy, length, width, angle of the long side)."""
    best = None
    for i in range(len(pts)):
        (ax, ay), (bx, by) = pts[i], pts[(i + 1) % len(pts)]
        ang = math.atan2(by - ay, bx - ax)
        c, s = math.cos(ang), math.sin(ang)
        us = [x * c + y * s for x, y in pts]
        vs = [-x * s + y * c for x, y in pts]
        area = (max(us) - min(us)) * (max(vs) - min(vs))
        if best is None or area < best[0]:
            best = (area, ang, min(us), max(us), min(vs), max(vs))
    _, ang, u0, u1, v0, v1 = best
    c, s = math.cos(ang), math.sin(ang)
    cu, cv = (u0 + u1) / 2, (v0 + v1) / 2
    length, width = u1 - u0, v1 - v0
    if width > length:
        length, width, ang = width, length, ang + math.pi / 2
    return cu * c - cv * s, cu * s + cv * c, length, width, ang


def percentile(values, p):
    v = sorted(values)
    return v[min(len(v) - 1, max(0, int(round(p / 100 * (len(v) - 1)))))]


# ---------------------------------------------------------------- analysis
def analyse_building(pts, dmr, dmp):
    """Base, eave and ridge heights and roof shape of one footprint from the lidar surfaces."""
    xs, ys = [p[0] for p in pts], [p[1] for p in pts]
    inner, ground = [], []
    y = math.floor(min(ys)) + 0.5
    while y < max(ys):
        x = math.floor(min(xs)) + 0.5
        while x < max(xs):
            if point_in_poly(x, y, pts):
                ground.append(dmr.at(x, y))
                if dist_to_edges(x, y, pts) > 0.8:     # skip the wall edge, where 1 m cells mix
                    h = dmp.at(x, y)
                    if h == h:
                        inner.append((x, y, h))
            x += 0.5
        y += 0.5
    if not ground:
        return None
    base = percentile(ground, 20)
    if len(inner) < 6:
        return {'base': base, 'eave': base + 3, 'ridge': base + 3, 'roof': 'flat'}
    rel = [h - base for _, _, h in inner]
    low, high = percentile(rel, 8), percentile(rel, 97)
    if high < 2.2:                                     # lidar sees no building (demolished / not built)
        return {'base': base, 'eave': base + 2.5, 'ridge': base + 2.5, 'roof': 'flat'}

    cx, cy, length, width, ang = min_area_rect(pts)
    rect_fill = polygon_area(pts) / max(1e-6, length * width)
    roof = 'flat'
    eave, ridge = base + high, base + high
    if high - low > 1.3 and rect_fill > 0.7 and width > 4:
        roof = 'gabled'
        c, s = math.cos(ang), math.sin(ang)
        # Fit h = ridge - slope * |v| across the roof (v = distance from the ridge line), using the
        # middle part of the house, then extend the slope out to the walls. Taking the lowest and
        # highest lidar cells directly underestimates the pitch: 1 m cells smooth ridge and eaves.
        sv = sh = svv = svh = 0.0
        cnt = 0
        ends, middle = [], []
        for x, y, h in inner:
            u = (x - cx) * c + (y - cy) * s
            v = abs(-(x - cx) * s + (y - cy) * c)
            if abs(u) < max(0.5, length / 2 - width / 2):
                sv += v; sh += h; svv += v * v; svh += v * h; cnt += 1
            if v < width * 0.15:                       # cells along the ridge line
                (ends if abs(u) > length / 2 - width * 0.3 else middle).append(h - base)
        slope = 0.0
        if cnt > 5 and svv * cnt - sv * sv > 1e-6:
            slope = -(svh * cnt - sv * sh) / (svv * cnt - sv * sv)
        slope = min(1.1, max(0.45, slope * 1.25))      # 24°–48°; lidar smoothing flattens the fit
        ridge = base + high
        eave = max(base + 2.4, ridge - slope * width / 2)
        # Hipped roofs drop towards both short ends too; gabled ones stay high along the ridge.
        if ends and middle:
            drop = (percentile(middle, 50) - percentile(ends, 50)) / max(0.1, high - low)
            if drop > 0.35:
                roof = 'hipped'
    elif high - low > 1.3:
        eave = ridge = base + percentile(rel, 60)    # complex shape: flat at a typical height
    return {'base': base, 'eave': eave, 'ridge': ridge, 'roof': roof,
            'rect': [cx, cy, length, width, ang]}


def find_trees(dmr, dmp, buildings, half, n):
    """Tree tops = local maxima of canopy height (DMP - DMR) above 3 m, away from buildings."""
    cell = 2 * half / n
    chm = array.array('f', [0.0]) * (n * n)
    for j in range(n):
        y = half - (j + 0.5) * cell
        for i in range(n):
            x = -half + (i + 0.5) * cell
            h = dmp.data[j * n + i]
            chm[j * n + i] = (h - dmr.at(x, y)) if h == h else 0.0
    blocked = bytearray(n * n)
    for b in buildings:
        pts = b['pts']
        xs, ys = [p[0] for p in pts], [p[1] for p in pts]
        for j in range(max(0, int((half - max(ys) - 2) / cell)), min(n, int((half - min(ys) + 2) / cell) + 1)):
            for i in range(max(0, int((min(xs) - 2 + half) / cell)), min(n, int((max(xs) + 2 + half) / cell) + 1)):
                x, y = -half + (i + 0.5) * cell, half - (j + 0.5) * cell
                if point_in_poly(x, y, pts) or dist_to_edges(x, y, pts) < 1.5:
                    blocked[j * n + i] = 1
    cands = []
    r = 2
    for j in range(r, n - r):
        for i in range(r, n - r):
            h = chm[j * n + i]
            if h < 3 or h > 40 or blocked[j * n + i]:
                continue
            if all(chm[(j + dj) * n + i + di] <= h for dj in range(-r, r + 1) for di in range(-r, r + 1)):
                cands.append((h, i, j))
    cands.sort(reverse=True)
    trees, taken = [], []
    for h, i, j in cands:
        x, y = -half + (i + 0.5) * cell, half - (j + 0.5) * cell
        radius = max(1.5, min(6.0, 0.28 * h))
        if any((x - tx) ** 2 + (y - ty) ** 2 < (0.8 * max(radius, tr)) ** 2 for tx, ty, tr in taken):
            continue
        taken.append((x, y, radius))
        trees.append([round(x, 1), round(y, 1), round(dmr.at(x, y), 2), round(h, 1), round(radius, 1)])
    return trees


# ---------------------------------------------------------------- main
def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument('--lat', type=float, default=49.0795)
    ap.add_argument('--lon', type=float, default=19.5995)
    ap.add_argument('--size', type=int, default=400, help='side of the square in metres')
    ap.add_argument('--lidar', default='data/liptov/lidar')
    ap.add_argument('--out', default='data/liptov/street')
    args = ap.parse_args()
    half = args.size / 2
    ce, cn = liptov.ll_to_utm(args.lat, args.lon)
    ce, cn = round(ce), round(cn)
    os.makedirs(args.out, exist_ok=True)

    print('1/5 orthophoto')
    px = min(4096, int(args.size / 0.2))
    liptov.fetch_ortho((ce - half, cn - half, ce + half, cn + half), px, os.path.join(args.out, 'ortho.jpg'))

    print('2/5 DMR 5.0 (ground)')
    n = args.size                                      # 1 m cells
    dmr = fetch_dmr(ce, cn, half, n)

    print('3/5 DMP 1.0 (lidar surface)')
    meta, data = load_dmp(args.lidar)
    # Sea level (DMP) -> ellipsoid (DMR): calibrate on open ground, where both surfaces agree.
    probe = dmp_local_grid(meta, data, ce, cn, half, 50, 0.0)
    diffs = sorted(dmr.at(-half + (i + 0.5) * args.size / 50, half - (j + 0.5) * args.size / 50) - probe.data[j * 50 + i]
                   for j in range(50) for i in range(50) if probe.data[j * 50 + i] == probe.data[j * 50 + i])
    offset = diffs[int(len(diffs) * 0.75)]             # most cells are ground; trees/roofs pull the low end
    print(f'    geoid offset {offset:.2f} m')
    dmp = dmp_local_grid(meta, data, ce, cn, half, n, offset)

    print('4/5 buildings')
    query = (f'[out:json][timeout:120];way["building"]'
             f'({args.lat - half * 1.2 / 111320},{args.lon - half * 1.2 / 73000},'
             f'{args.lat + half * 1.2 / 111320},{args.lon + half * 1.2 / 73000});out tags geom;')
    blob, _ = liptov.fetch(liptov.OVERPASS, data=urllib.parse.urlencode({'data': query}).encode(), timeout=240)
    buildings = []
    for el in json.loads(blob)['elements']:
        if 'geometry' not in el:
            continue
        pts = []
        for p in el['geometry']:
            e, nn = liptov.ll_to_utm(p['lat'], p['lon'])
            pts.append((e - ce, nn - cn))
        if len(pts) > 3 and pts[0] == pts[-1]:
            pts = pts[:-1]
        if len(pts) < 3 or not all(abs(x) < half - 2 and abs(y) < half - 2 for x, y in pts):
            continue
        info = analyse_building(pts, dmr, dmp)
        if info:
            info['pts'] = pts
            info['kind'] = el.get('tags', {}).get('building', 'yes')
            buildings.append(info)
    shapes = {}
    for b in buildings:
        shapes[b['roof']] = shapes.get(b['roof'], 0) + 1
    print(f'    {len(buildings)} buildings {shapes}')

    print('5/5 trees')
    trees = find_trees(dmr, dmp, buildings, half, n)
    print(f'    {len(trees)} trees')

    # Ground mesh on a 2 m grid; everything relative to the lowest ground point.
    step = 2
    gn = args.size // step + 1
    ground = [dmr.at(min(half - 0.5, max(-half + 0.5, -half + i * step)), min(half - 0.5, max(-half + 0.5, half - j * step)))
              for j in range(gn) for i in range(gn)]
    zero = min(ground)
    r1 = lambda v: round(v, 1)
    r2 = lambda v: round(v - zero, 2)
    scene = {
        'attribution': ATTRIBUTION,
        'center': {'lat': args.lat, 'lon': args.lon, 'east': ce, 'north': cn},
        'size': args.size,
        'zero': round(zero, 2),
        'ground': {'n': gn, 'step': step, 'h': [r2(v) for v in ground]},
        'ortho': 'ortho.jpg',
        'buildings': [{
            'pts': [[r1(x), r1(y)] for x, y in b['pts']],
            'base': r2(b['base']), 'eave': r2(b['eave']), 'ridge': r2(b['ridge']), 'roof': b['roof'],
            'rect': [r1(b['rect'][0]), r1(b['rect'][1]), r1(b['rect'][2]), r1(b['rect'][3]), round(b['rect'][4], 4)]
            if 'rect' in b else None,
            'kind': b['kind'],
        } for b in buildings],
        'trees': [[t[0], t[1], r2(t[2]), t[3], t[4]] for t in trees],
    }
    with open(os.path.join(args.out, 'scene.json'), 'w') as f:
        json.dump(scene, f, separators=(',', ':'))
    print(f'wrote {args.out}/scene.json ({os.path.getsize(os.path.join(args.out, "scene.json")) / 1e3:.0f} kB)')


if __name__ == '__main__':
    main()
