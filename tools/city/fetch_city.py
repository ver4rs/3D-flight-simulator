#!/usr/bin/env python3
"""Bake the map data of one city for the city engine (city.html).

    /usr/bin/python3 tools/city/fetch_city.py liptovsky-mikulas            # download + bake
    /usr/bin/python3 tools/city/fetch_city.py liptovsky-mikulas --offline  # re-bake from the cache

Reads   cities/<id>/city.json   (centre, 1 km tiles, terrain source, ...)
Writes  cities/<id>/data/city.js        meta, terrain grid, ground areas, waterways
        cities/<id>/data/tile_X_Z.js    buildings, roads, rails, trees, signals of one 1 km tile
        cities/<id>/data/.cache/        raw downloads (git-ignored)

Every data file is a plain script that registers itself on window.CITY_DATA, so the engine
also runs from file:// where Chrome blocks fetch().

Coordinates: local metres around the centre, x = east, z = south (three.js ground plane),
1 unit = 1 m, the same equirectangular projection the engine uses.
Sources: OpenStreetMap via Overpass (ODbL); terrain from DMR 5.0 lidar via the UGKK INSPIRE WCS
(Slovakia, "dmr5") or AWS Terrain Tiles in terrarium encoding (anywhere, "terrarium").
Python standard library only.
"""
import argparse
import array
import base64
import hashlib
import json
import math
import os
import ssl
import struct
import subprocess
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
import zlib

import landmarks

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), '..', '..'))
USER_AGENT = 'CityEngineBake/1.0 (offline data preparation)'
OVERPASS = ['https://overpass-api.de/api/interpreter', 'https://overpass.kumi.systems/api/interpreter']
DEM_WCS = 'https://inspirews.skgeodesy.sk/geoserver/el/ows'
DEM_POINT = 'https://zbgis.skgeodesy.sk/zbgis/rest/services/LLS_DMR5/MapServer/identify'
TERRARIUM = 'https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png'
TILE = 1000
TERRAIN_MARGIN = 300          # terrain and ground extend this far beyond the playable tiles
OSM_MARGIN = 150


# ================================================================ projection (must match engine/core.js)
class Projection:
    def __init__(self, lat, lon):
        self.lat0, self.lon0 = lat, lon
        self.m_lat = 110574.0
        self.m_lon = 111320.0 * math.cos(math.radians(lat))

    def proj(self, lat, lon):
        return (lon - self.lon0) * self.m_lon, -(lat - self.lat0) * self.m_lat

    def unproj(self, x, z):
        return self.lat0 - z / self.m_lat, self.lon0 + x / self.m_lon


def ll_to_utm(lat, lon, zone=34):
    """Geographic (ETRS89 ~ WGS84) to UTM easting / northing in metres (Snyder's series)."""
    a, f, k0 = 6378137.0, 1 / 298.257222101, 0.9996
    e2 = f * (2 - f)
    ep2 = e2 / (1 - e2)
    phi = math.radians(lat)
    dl = math.radians(lon) - math.radians((zone - 1) * 6 - 180 + 3)
    sp, cp = math.sin(phi), math.cos(phi)
    n = a / math.sqrt(1 - e2 * sp * sp)
    t = (sp / cp) ** 2
    c = ep2 * cp * cp
    aa = cp * dl
    m = a * ((1 - e2 / 4 - 3 * e2 ** 2 / 64 - 5 * e2 ** 3 / 256) * phi
             - (3 * e2 / 8 + 3 * e2 ** 2 / 32 + 45 * e2 ** 3 / 1024) * math.sin(2 * phi)
             + (15 * e2 ** 2 / 256 + 45 * e2 ** 3 / 1024) * math.sin(4 * phi)
             - (35 * e2 ** 3 / 3072) * math.sin(6 * phi))
    east = k0 * n * (aa + (1 - t + c) * aa ** 3 / 6 + (5 - 18 * t + t * t + 72 * c - 58 * ep2) * aa ** 5 / 120) + 500000
    north = k0 * (m + n * (sp / cp) * (aa * aa / 2 + (5 - t + 9 * c + 4 * c * c) * aa ** 4 / 24
                                        + (61 - 58 * t + t * t + 600 * c - 330 * ep2) * aa ** 6 / 720))
    return east, north


# ================================================================ http
def fetch_with_curl(url, data, timeout):
    """Fallback for hosts the old LibreSSL in macOS's system Python cannot talk to."""
    cmd = ['curl', '-sS', '-f', '--max-time', str(timeout), '-A', USER_AGENT, '-w', '\n%{content_type}', url]
    if data is not None:
        cmd[1:1] = ['--data-binary', '@-']
    done = subprocess.run(cmd, input=data, capture_output=True, check=True)
    body, _, ctype = done.stdout.rpartition(b'\n')
    return body, ctype.decode()


def fetch(url, data=None, timeout=180, tries=4):
    """GET (or POST when data is given) with retries and backoff; returns (bytes, content type)."""
    for attempt in range(tries):
        try:
            try:
                req = urllib.request.Request(url, data=data, headers={'User-Agent': USER_AGENT})
                with urllib.request.urlopen(req, timeout=timeout) as resp:
                    return resp.read(), resp.headers.get('Content-Type', '')
            except urllib.error.URLError as exc:
                if not isinstance(exc.reason, ssl.SSLError):
                    raise
                return fetch_with_curl(url, data, timeout)
        except Exception as exc:                          # network errors, 5xx, busy Overpass
            if attempt == tries - 1:
                raise
            wait = 8 * (attempt + 1)
            print(f'    request failed ({exc}), retrying in {wait} s')
            time.sleep(wait)


def cached(path, producer, offline):
    """Return the bytes at path, producing (downloading) them first unless --offline."""
    if os.path.exists(path):
        with open(path, 'rb') as f:
            return f.read()
    if offline:
        raise SystemExit(f'--offline but {path} is missing')
    blob = producer()
    with open(path, 'wb') as f:
        f.write(blob)
    return blob


# ================================================================ terrain sources (Strategy)
class Grid:
    """Raster lookup with bilinear sampling; row 0 is the top (north) edge, samples at pixel centres."""
    def __init__(self, w, h, values, x0, y0, x1, y1):
        self.w, self.h, self.v = w, h, values
        self.x0, self.y0, self.x1, self.y1 = x0, y0, x1, y1      # y1 = top (north)

    def sample(self, x, y):
        fx = (x - self.x0) / (self.x1 - self.x0) * self.w - 0.5
        fy = (self.y1 - y) / (self.y1 - self.y0) * self.h - 0.5
        i = max(0, min(self.w - 2, int(math.floor(fx))))
        j = max(0, min(self.h - 2, int(math.floor(fy))))
        tx, ty = min(max(fx - i, 0.0), 1.0), min(max(fy - j, 0.0), 1.0)
        v, w = self.v, self.w
        a = v[j * w + i] * (1 - tx) + v[j * w + i + 1] * tx
        b = v[(j + 1) * w + i] * (1 - tx) + v[(j + 1) * w + i + 1] * tx
        return a * (1 - ty) + b * ty


def read_float_tiff(blob):
    """Uncompressed float32 TIFF (strips or tiles) as (w, h, array('f'))."""
    endian = {b'II': '<', b'MM': '>'}[blob[:2]]
    ifd = struct.unpack(endian + 'I', blob[4:8])[0]
    count = struct.unpack(endian + 'H', blob[ifd:ifd + 2])[0]
    sizes = {1: 1, 2: 1, 3: 2, 4: 4, 5: 8, 11: 4, 12: 8, 16: 8}
    codes = {1: 'B', 2: 'c', 3: 'H', 4: 'I', 11: 'f', 12: 'd', 16: 'Q'}
    tags = {}
    for k in range(count):
        e = ifd + 2 + k * 12
        tag, typ, n = struct.unpack(endian + 'HHI', blob[e:e + 8])
        size = sizes.get(typ, 1) * n
        off = e + 8 if size <= 4 else struct.unpack(endian + 'I', blob[e + 8:e + 12])[0]
        if typ in codes:
            tags[tag] = struct.unpack(endian + codes[typ] * n, blob[off:off + sizes[typ] * n])
    w, h = tags[256][0], tags[257][0]
    if tags.get(259, (1,))[0] != 1 or tags.get(258, (32,))[0] != 32:
        raise ValueError('expected an uncompressed 32-bit TIFF')
    swap = (endian == '>') != (sys.byteorder == 'big')

    def floats(off, n):
        a = array.array('f')
        a.frombytes(blob[off:off + n * 4])
        if swap:
            a.byteswap()
        return a

    out = array.array('f', bytes(w * h * 4))
    if 322 in tags:                                       # tiled
        tw, th = tags[322][0], tags[323][0]
        across = (w + tw - 1) // tw
        for t, off in enumerate(tags[324]):
            tx, ty = (t % across) * tw, (t // across) * th
            for y in range(min(th, h - ty)):
                n = min(tw, w - tx)
                out[(ty + y) * w + tx:(ty + y) * w + tx + n] = floats(off + y * tw * 4, n)
    else:                                                 # strips
        rps = tags.get(278, (h,))[0]
        for s, off in enumerate(tags[273]):
            rows = min(rps, h - s * rps)
            out[s * rps * w:(s * rps + rows) * w] = floats(off, rows * w)
    return w, h, out


class Dmr5Terrain:
    """DMR 5.0 lidar terrain of Slovakia (UGKK SR, CC BY 4.0), calibrated to heights above sea level."""
    def __init__(self, proj, bounds, cache, offline):
        self.proj = proj
        corners = [ll_to_utm(*proj.unproj(x, z)) for x in (bounds[0], bounds[2]) for z in (bounds[1], bounds[3])]
        e0, e1 = min(c[0] for c in corners) - 40, max(c[0] for c in corners) + 40
        n0, n1 = min(c[1] for c in corners) - 40, max(c[1] for c in corners) + 40
        px = min(2000, int(math.ceil(max(e1 - e0, n1 - n0) / 3.0)))
        params = [('service', 'WCS'), ('version', '2.0.1'), ('request', 'GetCoverage'),
                  ('coverageId', 'el__EL.GridCoverage'), ('format', 'image/tiff'),
                  ('subset', f'E({e0:.0f},{e1:.0f})'), ('subset', f'N({n0:.0f},{n1:.0f})'),
                  ('scaleSize', f'i({px}),j({px})')]
        url = DEM_WCS + '?' + urllib.parse.urlencode(params)

        def download():
            blob, ctype = fetch(url, timeout=400)
            if 'tiff' not in ctype:
                raise RuntimeError(f'terrain request failed: {ctype}: {blob[:300]!r}')
            return blob
        print(f'    DMR 5.0 WCS {px} x {px} px over {e1 - e0:.0f} x {n1 - n0:.0f} m')
        w, h, vals = read_float_tiff(cached(os.path.join(cache, 'dmr5.tif'), download, offline))
        bad = sum(1 for v in vals if not (-100 < v < 5000))
        if bad:
            raise RuntimeError(f'{bad} terrain samples missing (area outside Slovakia? use "terrarium")')
        self.grid = Grid(w, h, vals, e0, n0, e1, n1)
        self.offset = self.calibrate(cache, offline)

    def calibrate(self, cache, offline):
        """WCS heights are ellipsoidal; subtract the median offset to official Bpv heights at 3 points."""
        path = os.path.join(cache, 'calibration.json')
        if os.path.exists(path):
            return json.load(open(path))['offset']
        if offline:
            raise SystemExit('--offline but the calibration cache is missing')
        lat0, lon0 = self.proj.lat0, self.proj.lon0
        offsets = []
        for lat, lon in [(lat0, lon0), (lat0 + 0.012, lon0 - 0.016), (lat0 - 0.01, lon0 + 0.02)]:
            params = {'geometry': f'{lon},{lat}', 'geometryType': 'esriGeometryPoint', 'sr': 4326,
                      'layers': 'all:3', 'tolerance': 0, 'returnGeometry': 'false', 'f': 'json',
                      'mapExtent': f'{lon - 0.01},{lat - 0.01},{lon + 0.01},{lat + 0.01}',
                      'imageDisplay': '400,400,96'}
            blob, _ = fetch(DEM_POINT + '?' + urllib.parse.urlencode(params), timeout=60)
            value = None
            for r in json.loads(blob).get('results', []):
                v = r.get('attributes', {}).get('Stretch.Pixel Value')
                if v not in (None, '', 'NoData'):
                    value = float(v)
            if value is None:
                raise RuntimeError('no DMR 5.0 height at a calibration point')
            offsets.append(self.grid.sample(*ll_to_utm(lat, lon)) - value)
        offsets.sort()
        print('    ellipsoid offsets ' + ', '.join(f'{o:.2f}' for o in offsets) + ' m')
        if offsets[-1] - offsets[0] > 3:
            raise RuntimeError('calibration points disagree; the terrain grid may be shifted')
        json.dump({'offset': offsets[1]}, open(path, 'w'))
        return offsets[1]

    def height(self, lat, lon):
        return self.grid.sample(*ll_to_utm(lat, lon)) - self.offset


def decode_png_rgb(blob):
    """Minimal PNG decoder for 8-bit RGB / RGBA images (terrain tiles); returns (w, h, channels, bytes)."""
    if blob[:8] != b'\x89PNG\r\n\x1a\n':
        raise ValueError('not a PNG')
    pos, idat, w = 8, [], 0
    while pos < len(blob):
        n, kind = struct.unpack('>I4s', blob[pos:pos + 8])
        body = blob[pos + 8:pos + 8 + n]
        if kind == b'IHDR':
            w, h, depth, ctype = struct.unpack('>IIBB', body[:10])
            if depth != 8 or ctype not in (2, 6):
                raise ValueError('unsupported PNG format')
            ch = 3 if ctype == 2 else 4
        elif kind == b'IDAT':
            idat.append(body)
        pos += 12 + n
    raw, stride = zlib.decompress(b''.join(idat)), w * ch
    out, prev = bytearray(h * stride), bytearray(stride)
    for y in range(h):
        f, line = raw[y * (stride + 1)], bytearray(raw[y * (stride + 1) + 1:(y + 1) * (stride + 1)])
        for i in range(stride):
            a = line[i - ch] if i >= ch else 0
            b = prev[i]
            c = prev[i - ch] if i >= ch else 0
            if f == 1:
                line[i] = (line[i] + a) & 255
            elif f == 2:
                line[i] = (line[i] + b) & 255
            elif f == 3:
                line[i] = (line[i] + (a + b) // 2) & 255
            elif f == 4:
                p = a + b - c
                pa, pb, pc = abs(p - a), abs(p - b), abs(p - c)
                line[i] = (line[i] + (a if pa <= pb and pa <= pc else b if pb <= pc else c)) & 255
        out[y * stride:(y + 1) * stride] = line
        prev = line
    return w, h, ch, out


class TerrariumTerrain:
    """AWS Terrain Tiles (terrarium PNG, zoom 14, ~9 m): works anywhere, coarser than lidar."""
    Z = 14

    def __init__(self, proj, bounds, cache, offline):
        n = 2 ** self.Z
        self.lon2x = lambda lon: (lon + 180) / 360 * n
        self.lat2y = lambda lat: (1 - math.log(math.tan(math.radians(lat)) + 1 / math.cos(math.radians(lat))) / math.pi) / 2 * n
        lat_s, lon_w = proj.unproj(bounds[0], bounds[3])
        lat_n, lon_e = proj.unproj(bounds[2], bounds[1])
        self.tx0, tx1 = int(self.lon2x(lon_w)), int(self.lon2x(lon_e))
        self.ty0, ty1 = int(self.lat2y(lat_n)), int(self.lat2y(lat_s))
        self.W, self.H = (tx1 - self.tx0 + 1) * 256, (ty1 - self.ty0 + 1) * 256
        self.el = array.array('f', bytes(self.W * self.H * 4))
        print(f'    terrarium z{self.Z}: {(tx1 - self.tx0 + 1) * (ty1 - self.ty0 + 1)} tiles')
        for tx in range(self.tx0, tx1 + 1):
            for ty in range(self.ty0, ty1 + 1):
                url = TERRARIUM.format(z=self.Z, x=tx, y=ty)
                blob = cached(os.path.join(cache, f'terrarium_{self.Z}_{tx}_{ty}.png'), lambda: fetch(url)[0], offline)
                w, h, ch, px = decode_png_rgb(blob)
                ox, oy = (tx - self.tx0) * 256, (ty - self.ty0) * 256
                for y in range(h):
                    for x in range(w):
                        k = (y * w + x) * ch
                        self.el[(oy + y) * self.W + ox + x] = px[k] * 256 + px[k + 1] + px[k + 2] / 256 - 32768
        self.offset = 0.0

    def height(self, lat, lon):
        px = min(max((self.lon2x(lon) - self.tx0) * 256 - 0.5, 0), self.W - 1.001)
        py = min(max((self.lat2y(lat) - self.ty0) * 256 - 0.5, 0), self.H - 1.001)
        i, j = int(px), int(py)
        u, v, W, e = px - i, py - j, self.W, self.el
        return ((e[j * W + i] * (1 - u) + e[j * W + i + 1] * u) * (1 - v)
                + (e[(j + 1) * W + i] * (1 - u) + e[(j + 1) * W + i + 1] * u) * v)


TERRAIN_SOURCES = {'dmr5': Dmr5Terrain, 'terrarium': TerrariumTerrain}


def bake_terrain(cfg, proj, area, cache, offline):
    res = cfg['terrain'].get('res', 5)
    x0, z0 = area[0] - TERRAIN_MARGIN, area[1] - TERRAIN_MARGIN
    nx = int((area[2] - area[0] + 2 * TERRAIN_MARGIN) / res) + 1
    nz = int((area[3] - area[1] + 2 * TERRAIN_MARGIN) / res) + 1
    bounds = (x0, z0, x0 + (nx - 1) * res, z0 + (nz - 1) * res)
    src = TERRAIN_SOURCES[cfg['terrain']['source']](proj, bounds, cache, offline)
    print(f'    sampling {nx} x {nz} grid every {res} m ...')
    h = array.array('f', bytes(nx * nz * 4))
    for j in range(nz):
        for i in range(nx):
            h[j * nx + i] = src.height(*proj.unproj(x0 + i * res, z0 + j * res))
    lo, hi = min(h), max(h)
    off, scale = math.floor(lo) - 1, 0.02                  # Uint16 * 0.02 m covers 1310 m of relief
    if (hi - off) / scale > 65535:
        scale = math.ceil((hi - off) / 65535 * 1000) / 1000
    q = array.array('H', (int(round((v - off) / scale)) for v in h))
    if sys.byteorder == 'big':
        q.byteswap()
    print(f'    {lo:.1f} - {hi:.1f} m above sea level')
    return {'x0': x0, 'z0': z0, 'nx': nx, 'nz': nz, 'res': res, 'off': off, 'scale': scale,
            'min': round(lo, 1), 'max': round(hi, 1), 'b64': base64.b64encode(q.tobytes()).decode()}


# ================================================================ OpenStreetMap
def overpass_query(proj, area):
    lat_s, lon_w = proj.unproj(area[0] - OSM_MARGIN, area[3] + OSM_MARGIN)
    lat_n, lon_e = proj.unproj(area[2] + OSM_MARGIN, area[1] - OSM_MARGIN)
    b = f'{lat_s:.6f},{lon_w:.6f},{lat_n:.6f},{lon_e:.6f}'
    return f"""[out:json][timeout:240];
(
  way["building"]({b});
  relation["building"]["type"="multipolygon"]({b});
  way["highway"]({b});
  way["railway"~"^(rail|tram|light_rail|narrow_gauge)$"]({b});
  way["landuse"]({b});
  relation["landuse"]["type"="multipolygon"]({b});
  way["leisure"]({b});
  relation["leisure"]["type"="multipolygon"]({b});
  way["natural"]({b});
  relation["natural"]["type"="multipolygon"]({b});
  way["waterway"]({b});
  way["amenity"~"^(parking|school|hospital|place_of_worship)$"]({b});
  way["barrier"~"^(fence|wall|hedge|retaining_wall|guard_rail|city_wall|jersey_barrier|handrail)$"]({b});
  node["natural"="tree"]({b});
  node["highway"~"^(traffic_signals|street_lamp|bus_stop|crossing)$"]({b});
  node["amenity"~"^(bench|waste_basket|post_box|bicycle_parking|recycling)$"]({b});
  node["barrier"~"^(bollard|block|gate|lift_gate)$"]({b});
);
out body geom;"""


def stitch(segments):
    """Join open way pieces of a multipolygon into closed rings (lists of (lat, lon))."""
    segs = [list(s) for s in segments if len(s) >= 2]
    rings = []
    while segs:
        ring = segs.pop(0)
        changed = True
        while ring[0] != ring[-1] and changed:
            changed = False
            for k, s in enumerate(segs):
                if s[0] == ring[-1]:
                    ring += s[1:]
                elif s[-1] == ring[-1]:
                    ring += s[-2::-1]
                elif s[-1] == ring[0]:
                    ring = s[:-1] + ring
                elif s[0] == ring[0]:
                    ring = s[:0:-1] + ring
                else:
                    continue
                segs.pop(k)
                changed = True
                break
        if len(ring) >= 4 and ring[0] == ring[-1]:
            rings.append(ring)
    return rings


def rings_of(el):
    """(outer rings, inner rings) of a closed way or a multipolygon relation, as (lat, lon) lists."""
    pts = lambda geom: [(g['lat'], g['lon']) for g in geom if g]
    if el['type'] == 'way':
        g = pts(el.get('geometry', []))
        return ([g], []) if len(g) >= 4 and g[0] == g[-1] else ([], [])
    members = [m for m in el.get('members', []) if m.get('type') == 'way' and m.get('geometry')]
    outer = stitch(pts(m['geometry']) for m in members if m.get('role') in ('outer', ''))
    inner = stitch(pts(m['geometry']) for m in members if m.get('role') == 'inner')
    return outer, inner


def flat(proj, ring, nd=1, closed=True):
    """Project a (lat, lon) ring to a flat [x0, z0, x1, z1, ...] list; drops the closing point."""
    if closed and len(ring) > 1 and ring[0] == ring[-1]:
        ring = ring[:-1]
    out = []
    for lat, lon in ring:
        x, z = proj.proj(lat, lon)
        out += [round(x, nd), round(z, nd)]
    return out


def ring_area(f):
    s = 0.0
    for i in range(0, len(f), 2):
        j = (i + 2) % len(f)
        s += f[i] * f[j + 1] - f[j] * f[i + 1]
    return s / 2


def centroid(f):
    n = len(f) // 2
    return sum(f[0::2]) / n, sum(f[1::2]) / n


def num(v):
    try:
        return float(str(v).replace(',', '.').replace('m', '').strip().split(';')[0])
    except (TypeError, ValueError):
        return 0.0


def unit_hash(value):
    """Stable 0..1 pseudo-random number from an OSM id (same building, same look on every bake)."""
    return int(hashlib.md5(str(value).encode()).hexdigest()[:8], 16) / 0xFFFFFFFF


# building styles: 0 historic plaster, 1 housing block, 2 modern / glass, 3 industrial, 4 church, 5 house
CHURCH = {'church', 'cathedral', 'chapel', 'basilica', 'synagogue', 'mosque', 'temple'}
INDUSTRIAL = {'industrial', 'warehouse', 'garage', 'garages', 'shed', 'hangar', 'service', 'carport',
              'storage_tank', 'transformer_tower', 'roof', 'parking', 'greenhouse', 'barn', 'farm_auxiliary',
              'cowshed', 'stable', 'hut', 'kiosk', 'container'}
HOUSE = {'house', 'detached', 'semidetached_house', 'villa', 'bungalow', 'terrace', 'farm', 'cabin'}
MODERN = {'office', 'commercial', 'retail', 'hotel', 'supermarket', 'hospital', 'university', 'college'}
FLOOR = {0: 3.6, 1: 2.9, 2: 3.8, 3: 5.0, 4: 6.0, 5: 3.0}


def building_style(t, area, levels, dist, historic_radius, oid):
    b = t.get('building', 'yes')
    if b in CHURCH or t.get('amenity') == 'place_of_worship' and area > 120:
        return 4
    if b in INDUSTRIAL:
        return 3
    if b in HOUSE:
        return 5
    if b in MODERN and (levels >= 4 or area > 1500) or levels >= 12:
        return 2
    if dist < historic_radius and levels < 6:
        return 0
    if levels >= 5 or b in ('apartments', 'residential', 'dormitory') and area > 300:
        return 1
    if area < 220 and levels <= 2:
        return 5
    if b in ('school', 'kindergarten', 'public', 'civic', 'government', 'train_station', 'transportation'):
        return 0
    return 0 if unit_hash(oid) < 0.55 else 1


def building_height(t, style, area, oid):
    h = num(t.get('height') or t.get('building:height'))
    if h > 1.5:
        return min(h, 250.0)
    lv, roof = num(t.get('building:levels')), num(t.get('roof:levels'))
    if lv > 0:
        return lv * FLOOR[style] + roof * 1.2 + (1.0 if style == 0 else 0.5)
    r = unit_hash(oid)
    return {4: 14 + r * 8, 3: 4 + r * 4, 5: 5.5 + r * 2.5, 1: (4 + int(r * 5)) * 2.9 + 0.5,
            2: 12 + r * 14, 0: (8 + r * 5) if area < 300 else (11 + r * 6)}[style]


def roof_kind(t, style, area):
    shape = t.get('roof:shape', '')
    if shape in ('flat', ''):
        if shape == 'flat':
            return 0
        return 1 if style in (0, 4, 5) and area < 1200 else 0
    return 1 if shape in ('gabled', 'hipped', 'pyramidal', 'half-hipped', 'mansard', 'gambrel', 'skillion', 'dome') else 0


ROAD_KINDS = {'motorway', 'trunk', 'primary', 'secondary', 'tertiary', 'unclassified', 'residential',
              'living_street', 'road', 'service', 'track', 'busway', 'motorway_link', 'trunk_link',
              'primary_link', 'secondary_link', 'tertiary_link', 'pedestrian', 'footway', 'path',
              'cycleway', 'steps', 'bridleway', 'construction'}
GROUND_KIND = {
    ('landuse', 'grass'): 'grass', ('landuse', 'meadow'): 'meadow', ('landuse', 'forest'): 'forest',
    ('landuse', 'farmland'): 'farmland', ('landuse', 'orchard'): 'orchard', ('landuse', 'allotments'): 'allotments',
    ('landuse', 'cemetery'): 'cemetery', ('landuse', 'recreation_ground'): 'park', ('landuse', 'village_green'): 'grass',
    ('landuse', 'industrial'): 'industrial', ('landuse', 'railway'): 'industrial', ('landuse', 'garages'): 'paved',
    ('landuse', 'reservoir'): 'water', ('landuse', 'basin'): 'water', ('landuse', 'construction'): 'construction',
    ('landuse', 'residential'): 'residential', ('landuse', 'retail'): 'paved', ('landuse', 'commercial'): 'paved',
    ('landuse', 'brownfield'): 'construction', ('landuse', 'plant_nursery'): 'farmland',
    ('leisure', 'park'): 'park', ('leisure', 'garden'): 'park', ('leisure', 'pitch'): 'pitch',
    ('leisure', 'playground'): 'park', ('leisure', 'golf_course'): 'grass', ('leisure', 'stadium'): 'pitch',
    ('leisure', 'track'): 'track', ('leisure', 'swimming_pool'): 'water', ('leisure', 'nature_reserve'): None,
    ('natural', 'wood'): 'forest', ('natural', 'scrub'): 'scrub', ('natural', 'grassland'): 'meadow',
    ('natural', 'heath'): 'scrub', ('natural', 'water'): 'water', ('natural', 'wetland'): 'wetland',
    ('natural', 'sand'): 'sand', ('natural', 'beach'): 'sand', ('natural', 'bare_rock'): 'rock',
    ('natural', 'scree'): 'rock', ('waterway', 'riverbank'): 'water', ('waterway', 'dock'): 'water',
    ('amenity', 'parking'): 'paved', ('amenity', 'school'): 'campus', ('amenity', 'hospital'): 'campus',
    ('highway', 'pedestrian'): 'plaza', ('highway', 'footway'): 'plaza',
}
GROUND_ORDER = ['residential', 'campus', 'industrial', 'farmland', 'meadow', 'orchard', 'allotments', 'construction',
                'grass', 'scrub', 'forest', 'park', 'cemetery', 'wetland', 'sand', 'rock', 'pitch', 'track',
                'paved', 'plaza', 'water']
# street furniture: OSM (key, value) -> engine prop kind
PROP_KIND = {('highway', 'street_lamp'): 'lamp', ('highway', 'bus_stop'): 'bus', ('amenity', 'bench'): 'bench',
             ('amenity', 'waste_basket'): 'bin', ('amenity', 'post_box'): 'post', ('amenity', 'bicycle_parking'): 'bike',
             ('amenity', 'recycling'): 'recycle', ('barrier', 'bollard'): 'bollard', ('barrier', 'block'): 'bollard',
             ('barrier', 'gate'): 'gate', ('barrier', 'lift_gate'): 'gate'}
ZEBRA = {'zebra', 'marked', 'uncontrolled', 'traffic_signals'}
BARRIERS = {'fence', 'wall', 'hedge', 'retaining_wall', 'guard_rail', 'city_wall', 'jersey_barrier', 'handrail'}
WATERWAY_WIDTH = {'river': 22, 'canal': 8, 'stream': 3, 'ditch': 1.5, 'drain': 1.5}


def bake_osm(cfg, proj, area, cache, offline, tiles_wanted):
    q = overpass_query(proj, area)

    def download():
        for url in OVERPASS:
            try:
                blob, _ = fetch(url, data=urllib.parse.urlencode({'data': q}).encode(), timeout=300, tries=2)
                if b'"elements"' in blob[:2000]:
                    return blob
            except Exception as exc:
                print(f'    {url} failed: {exc}')
        raise RuntimeError('all Overpass servers failed')
    # the query is part of the cache name, so adding features to the query downloads afresh
    blob = cached(os.path.join(cache, f"osm-{hashlib.md5(q.encode()).hexdigest()[:8]}.json"), download, offline)
    elements = json.loads(blob)['elements']
    print(f'    {len(elements)} OSM elements ({len(blob) / 1e6:.1f} MB)')

    tile_of = lambda v: int(math.floor((v + TILE / 2) / TILE))
    in_area = lambda x, z: area[0] <= x <= area[2] and area[1] <= z <= area[3]
    tiles = {k: {'b': [], 'r': [], 'rl': [], 'tr': [], 'sg': [], 'br': [], 'pr': {}} for k in tiles_wanted}
    areas, waterways = [], []
    stats = {'buildings': 0, 'roads': 0, 'guessed': 0, 'props': 0, 'barriers': 0}
    hist_r = cfg.get('historicRadius', 400)

    def tile_key(x, z):
        k = f'{tile_of(x)}_{tile_of(z)}'
        return k if k in tiles else None

    for el in elements:
        t = el.get('tags', {})
        if el['type'] == 'node':
            x, z = proj.proj(el['lat'], el['lon'])
            k = tile_key(x, z)
            if not k:
                continue
            xz = [round(x, 1), round(z, 1)]
            if t.get('natural') == 'tree':
                tiles[k]['tr'] += xz
            elif t.get('highway') == 'traffic_signals':
                tiles[k]['sg'] += xz
            elif t.get('highway') == 'crossing':
                if t.get('crossing') in ZEBRA or t.get('crossing:markings', 'no') != 'no' or t.get('crossing_ref') == 'zebra':
                    tiles[k]['pr'].setdefault('zebra', []).extend(xz)
            else:
                kind = next((PROP_KIND[(key, t[key])] for key in ('highway', 'amenity', 'barrier') if (key, t.get(key)) in PROP_KIND), None)
                if kind:
                    tiles[k]['pr'].setdefault(kind, []).extend(xz)
                    stats['props'] += 1
            continue

        # ---- buildings
        if t.get('building') and t['building'] != 'no':
            outer, inner = rings_of(el)
            for ring in outer:
                f = flat(proj, ring)
                if len(f) < 6:
                    continue
                holes = [flat(proj, r) for r in inner]
                holes = [h for h in holes if len(h) >= 6]
                a = abs(ring_area(f)) - sum(abs(ring_area(h)) for h in holes)
                cx, cz = centroid(f)
                k = tile_key(cx, cz)
                if a < 6 or not k or not in_area(cx, cz):
                    continue
                levels = num(t.get('building:levels')) or (num(t.get('height')) / 3.1)
                style = building_style(t, a, levels, math.hypot(cx, cz), hist_r, el['id'])
                height = building_height(t, style, a, el['id'])
                stats['guessed'] += not (t.get('height') or t.get('building:levels'))
                b = {'s': style, 'h': round(height, 1), 'rf': roof_kind(t, style, a), 'p': f, 'id': el['id']}
                if holes:
                    b['ho'] = holes
                if t.get('building:colour'):
                    b['c'] = t['building:colour']
                if t.get('roof:colour'):
                    b['rc'] = t['roof:colour']
                mh = num(t.get('min_height'))
                if mh > 0:
                    b['mh'] = round(mh, 1)
                tiles[k]['b'].append(b)
                stats['buildings'] += 1
            continue

        # ---- fences, walls, hedges, guard rails (lines; a closed way may also be a land-use area, so no `continue`)
        if el['type'] == 'way' and t.get('barrier') in BARRIERS and not t.get('highway'):
            geom = [(g['lat'], g['lon']) for g in el.get('geometry', []) if g]
            if len(geom) >= 2:
                f = flat(proj, geom, closed=False)
                mid = (f[len(f) // 4 * 2], f[len(f) // 4 * 2 + 1])
                k = tile_key(*mid)
                if k and in_area(*mid):
                    item = {'k': t['barrier'], 'p': f}
                    h = num(t.get('height'))
                    if h > 0.3:
                        item['h'] = round(min(h, 6.0), 1)
                    tiles[k]['br'].append(item)
                    stats['barriers'] += 1

        # ---- tree rows -> single trees every ~8 m
        if el['type'] == 'way' and t.get('natural') == 'tree_row':
            geom = [(g['lat'], g['lon']) for g in el.get('geometry', []) if g]
            f = flat(proj, geom, closed=False)
            for i in range(0, len(f) - 2, 2):
                ax, az, bx, bz = f[i], f[i + 1], f[i + 2], f[i + 3]
                n = max(1, int(math.hypot(bx - ax, bz - az) / 8))
                for s_ in range(n):
                    x, z = ax + (bx - ax) * s_ / n, az + (bz - az) * s_ / n
                    k = tile_key(x, z)
                    if k and in_area(x, z):
                        tiles[k]['tr'] += [round(x, 1), round(z, 1)]
            continue

        # ---- roads, rails, waterways (lines)
        if el['type'] == 'way' and (t.get('highway') in ROAD_KINDS or t.get('railway') or t.get('waterway') in WATERWAY_WIDTH) \
                and t.get('area') != 'yes':
            geom = [(g['lat'], g['lon']) for g in el.get('geometry', []) if g]
            if len(geom) < 2:
                continue
            f = flat(proj, geom, closed=False)
            pts = list(zip(f[0::2], f[1::2]))
            inside = [p for p in pts if in_area(*p)]
            if t.get('waterway') in WATERWAY_WIDTH:
                if any(area[0] - 500 < p[0] < area[2] + 500 and area[1] - 500 < p[1] < area[3] + 500 for p in pts):
                    w = num(t.get('width')) or WATERWAY_WIDTH[t['waterway']]
                    if t.get('tunnel') not in ('culvert', 'yes'):
                        waterways.append({'k': t['waterway'], 'w': round(w, 1), 'p': f})
                continue
            if not inside:
                continue
            k = tile_key(*inside[len(inside) // 2])
            if not k:
                continue
            way = {'p': f, 'n': el.get('nodes', [])}
            if t.get('bridge') and t['bridge'] != 'no':
                way['b'] = 1
            if t.get('tunnel') and t['tunnel'] != 'no':
                way['t'] = 1
            if t.get('layer'):
                way['l'] = int(num(t['layer']))
            if t.get('railway'):
                if t['railway'] in ('rail', 'tram', 'light_rail', 'narrow_gauge'):
                    way['k'] = 'tram' if t['railway'] == 'tram' else 'rail'
                    tiles[k]['rl'].append(way)
                continue
            way['k'] = t['highway']
            ow = t.get('oneway', '')
            if ow in ('yes', '1', 'true') or t.get('junction') in ('roundabout', 'circular') or t['highway'] == 'motorway':
                way['o'] = 1
            elif ow == '-1':
                way['o'] = -1
            if t.get('lanes'):
                way['ln'] = int(num(t['lanes']))
            if t.get('name'):
                way['nm'] = t['name']
            if t.get('surface'):
                way['sf'] = t['surface']
            tiles[k]['r'].append(way)
            stats['roads'] += 1
            continue

        # ---- ground areas (land use, parks, water, plazas)
        kind = None
        for key in ('natural', 'waterway', 'leisure', 'landuse', 'amenity', 'highway'):
            if key in t and (key, t[key]) in GROUND_KIND:
                kind = GROUND_KIND[(key, t[key])]
                break
        if kind and (t.get('highway') is None or t.get('area') == 'yes'):
            outer, inner = rings_of(el)
            for ring in outer:
                f = flat(proj, ring, nd=1)
                xs, zs = f[0::2], f[1::2]
                if len(f) < 6 or max(xs) < area[0] - TERRAIN_MARGIN or min(xs) > area[2] + TERRAIN_MARGIN \
                        or max(zs) < area[1] - TERRAIN_MARGIN or min(zs) > area[3] + TERRAIN_MARGIN:
                    continue
                item = {'k': kind, 'p': f}
                holes = [flat(proj, r) for r in inner if len(r) >= 4]
                if holes:
                    item['ho'] = holes
                areas.append(item)

    areas.sort(key=lambda a: GROUND_ORDER.index(a['k']))
    print(f"    {stats['buildings']} buildings ({stats['guessed']} heights guessed), {stats['roads']} roads, "
          f'{len(areas)} ground areas, {len(waterways)} waterways, '
          f"{sum(len(v['tr']) // 2 for v in tiles.values())} trees, {sum(len(v['sg']) // 2 for v in tiles.values())} signals, "
          f"{stats['barriers']} fences/walls/hedges, {stats['props']} street objects, "
          f"{sum(len(v['pr'].get('zebra', [])) // 2 for v in tiles.values())} zebra crossings")
    return tiles, areas, waterways


# ================================================================ hand-made facades
FACADE_KEYS = ('c', 't', 'g', 'rc', 'fl', 's', 'h', 'rf')


def apply_facades(city_dir, tiles):
    """cities/<id>/facades.json: per-building colours and storeys (OSM way id -> {c, t, g, rc, fl, s})."""
    path = os.path.join(city_dir, 'facades.json')
    if not os.path.exists(path):
        return 0
    facades = {k: v for k, v in json.load(open(path, encoding='utf-8')).items() if not k.startswith('_')}
    n = 0
    for t in tiles.values():
        for b in t['b']:
            f = facades.get(str(b['id']))
            if f:
                b.update({k: f[k] for k in FACADE_KEYS if k in f})
                n += 1
    return n


def read_tiles(out):
    """The baked tile files back as dicts (for --facades, which only re-applies facades.json)."""
    tiles = {}
    for name in sorted(os.listdir(out)):
        if name.startswith('tile_') and name.endswith('.js'):
            txt = open(os.path.join(out, name), encoding='utf-8').read()
            tiles[name[5:-3]] = json.loads(txt[txt.index('= {') + 2:].rstrip().rstrip(';'))
    return tiles


# ================================================================ output
def write_js(path, header, target, payload):
    body = json.dumps(payload, ensure_ascii=False, separators=(',', ':'))
    with open(path, 'w', encoding='utf-8') as f:
        f.write(f'/* {header} */\n(window.CITY_DATA = window.CITY_DATA || {{ tiles: {{}} }}){target} = {body};\n')
    return len(body)


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument('city', help='folder name in cities/')
    ap.add_argument('--offline', action='store_true', help='only re-bake from the cached downloads')
    ap.add_argument('--facades', action='store_true',
                    help='only re-apply facades.json and landmarks.json to the baked data (seconds)')
    args = ap.parse_args()

    city_dir = os.path.join(ROOT, 'cities', args.city)
    cfg = json.load(open(os.path.join(city_dir, 'city.json'), encoding='utf-8'))
    out = os.path.join(city_dir, 'data')
    cache = os.path.join(out, '.cache')
    os.makedirs(cache, exist_ok=True)

    if args.facades:
        tiles = read_tiles(out)
        n = apply_facades(city_dir, tiles)
        header = f"Generated by tools/city/fetch_city.py on {time.strftime('%Y-%m-%d')}. {cfg['attribution']}"
        for k, v in tiles.items():
            write_js(os.path.join(out, f'tile_{k}.js'), header, f'.tiles["{k}"]', v)
        print(f'{n} buildings got hand-made facades from facades.json')
        cfg_proj = Projection(cfg['center']['lat'], cfg['center']['lon'])
        lm = landmarks.bake(city_dir, out, cfg_proj)
        if lm:
            print(f'landmarks.json: {lm}')
        return 0

    proj = Projection(cfg['center']['lat'], cfg['center']['lon'])
    tx0, tx1 = cfg['tiles']['x']
    tz0, tz1 = cfg['tiles']['z']
    tiles_wanted = [f'{x}_{z}' for x in range(tx0, tx1 + 1) for z in range(tz0, tz1 + 1)]
    area = (tx0 * TILE - TILE / 2, tz0 * TILE - TILE / 2, tx1 * TILE + TILE / 2, tz1 * TILE + TILE / 2)
    print(f"{cfg['name']}: {len(tiles_wanted)} tiles, area {area[2] - area[0]:.0f} x {area[3] - area[1]:.0f} m")

    print('1/3 terrain ...')
    terrain = bake_terrain(cfg, proj, area, cache, args.offline)
    print('2/3 OpenStreetMap ...')
    tiles, areas, waterways = bake_osm(cfg, proj, area, cache, args.offline, tiles_wanted)

    lls = os.path.join(cache, 'lls')
    if os.path.exists(os.path.join(lls, 'dmp1.tif')) and os.path.exists(os.path.join(lls, 'dmr5.tif')):
        print('    real building heights and roofs from lidar (DMP 1.0 - DMR 5.0) ...')
        import lidar
        lidar.apply(tiles, lls, proj, int(max(abs(v) for v in area)) + 100)
    else:
        print('    no lidar in .cache/lls (dmp1.tif + dmr5.tif): building heights stay estimated')

    n = apply_facades(city_dir, tiles)
    if n:
        print(f'    {n} buildings with hand-made facades (facades.json)')

    print('3/3 writing data files ...')
    header = f"Generated by tools/city/fetch_city.py on {time.strftime('%Y-%m-%d')}. {cfg['attribution']}"
    meta = {k: cfg[k] for k in ('id', 'name', 'center', 'tiles', 'spawn', 'attribution', 'historicRadius') if k in cfg}
    meta.update({'area': {'x0': area[0], 'z0': area[1], 'x1': area[2], 'z1': area[3]},
                 'tileList': tiles_wanted, 'generated': time.strftime('%Y-%m-%d')})
    size = write_js(os.path.join(out, 'city.js'), header, '.city',
                    {'meta': meta, 'terrain': terrain, 'areas': areas, 'waterways': waterways})
    total = size
    for k, v in tiles.items():
        total += write_js(os.path.join(out, f'tile_{k}.js'), header, f'.tiles["{k}"]', v)
    print(f'    city.js {size / 1e6:.1f} MB, all data {total / 1e6:.1f} MB -> {os.path.relpath(out, ROOT)}')
    lm = landmarks.bake(city_dir, out, proj)
    if lm:
        print(f'    landmarks.json: {lm}')


if __name__ == '__main__':
    sys.exit(main())
