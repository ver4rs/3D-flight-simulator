#!/usr/bin/env python3
"""Download the map data for the Liptovsky Mikulas free-flight game into data/liptov/.

Sources (all CC BY 4.0 / ODbL, see ATTRIBUTION below):
  - orthophoto:  ZBGIS ortofoto WMS (UGKK SR)
  - terrain:     DMR 5.0 lidar terrain model, INSPIRE WCS (UGKK SR)
  - buildings:   OpenStreetMap via the Overpass API

Everything is stored in ETRS89 / UTM zone 34N (EPSG:3046) metres, relative to the
centre point, so 1 game unit = 1 metre. Uses the Python standard library only.

The game reads data/liptov/data.js, a bundle of all files that a plain <script> tag can load,
so it also runs from file:// where Chrome blocks fetch() and cross-origin textures.

Usage:  /usr/bin/python3 tools/fetch_liptov_data.py [--size 6000] [--ortho 4096] [--grid 512]
        /usr/bin/python3 tools/fetch_liptov_data.py --bundle-only   # rebuild data.js from the files
"""
import argparse
import base64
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

CENTER_LAT, CENTER_LON = 49.0830, 19.6120          # Liptovsky Mikulas, town centre
UTM_ZONE = 34

ORTHO_WMS = 'https://zbgisws.skgeodesy.sk/zbgis_ortofoto_wms/service.svc/get'
DEM_WCS = 'https://inspirews.skgeodesy.sk/geoserver/el/ows'
DEM_POINT = 'https://zbgis.skgeodesy.sk/zbgis/rest/services/LLS_DMR5/MapServer/identify'
OVERPASS = 'https://overpass-api.de/api/interpreter'
USER_AGENT = 'TiltPilotLiptov/1.0 (offline data preparation)'

ATTRIBUTION = ('Ortofoto © GKÚ Bratislava, NLC · DMR 5.0 © ÚGKK SR (CC BY 4.0) · '
               'Budovy © OpenStreetMap contributors (ODbL)')

# Guessed heights (m) for buildings without height or building:levels tags.
HEIGHT_BY_TYPE = {
    'house': 7, 'detached': 7, 'semidetached_house': 7, 'terrace': 8, 'residential': 9, 'bungalow': 5,
    'apartments': 16, 'dormitory': 15, 'hotel': 14,
    'garage': 3, 'garages': 3, 'shed': 3, 'carport': 3, 'hut': 3, 'roof': 4, 'kiosk': 3, 'greenhouse': 3,
    'commercial': 10, 'retail': 8, 'office': 14, 'supermarket': 8,
    'industrial': 10, 'warehouse': 9, 'service': 4, 'farm_auxiliary': 6, 'barn': 7,
    'school': 12, 'kindergarten': 6, 'university': 14, 'hospital': 16, 'public': 12, 'civic': 12,
    'church': 22, 'chapel': 8, 'cathedral': 30, 'train_station': 10, 'transportation': 8,
}
DEFAULT_HEIGHT = 7
LEVEL_HEIGHT = 3.0


# ---------------------------------------------------------------- geodesy
def ll_to_utm(lat, lon, zone=UTM_ZONE):
    """Geographic (ETRS89 ~ WGS84) to UTM easting / northing in metres (Snyder's series)."""
    a, f, k0 = 6378137.0, 1 / 298.257222101, 0.9996
    e2 = f * (2 - f)
    ep2 = e2 / (1 - e2)
    phi = math.radians(lat)
    dl = math.radians(lon) - math.radians((zone - 1) * 6 - 180 + 3)
    n = a / math.sqrt(1 - e2 * math.sin(phi) ** 2)
    t = math.tan(phi) ** 2
    c = ep2 * math.cos(phi) ** 2
    aa = math.cos(phi) * dl
    m = a * ((1 - e2 / 4 - 3 * e2 ** 2 / 64 - 5 * e2 ** 3 / 256) * phi
             - (3 * e2 / 8 + 3 * e2 ** 2 / 32 + 45 * e2 ** 3 / 1024) * math.sin(2 * phi)
             + (15 * e2 ** 2 / 256 + 45 * e2 ** 3 / 1024) * math.sin(4 * phi)
             - (35 * e2 ** 3 / 3072) * math.sin(6 * phi))
    east = k0 * n * (aa + (1 - t + c) * aa ** 3 / 6 + (5 - 18 * t + t * t + 72 * c - 58 * ep2) * aa ** 5 / 120) + 500000
    north = k0 * (m + n * math.tan(phi) * (aa * aa / 2 + (5 - t + 9 * c + 4 * c * c) * aa ** 4 / 24
                                           + (61 - 58 * t + t * t + 600 * c - 330 * ep2) * aa ** 6 / 720))
    return east, north


# ---------------------------------------------------------------- http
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
        except Exception as exc:                          # network errors, 5xx, overloaded Overpass
            if attempt == tries - 1:
                raise
            wait = 5 * (attempt + 1)
            print(f'    request failed ({exc}), retrying in {wait} s')
            time.sleep(wait)


# ---------------------------------------------------------------- tiff
def read_float_tiff(blob):
    """Minimal reader for the uncompressed float32 TIFF the WCS returns (strips or tiles)."""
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
    width, height = tags[256][0], tags[257][0]
    if tags.get(259, (1,))[0] != 1 or tags.get(258, (32,))[0] != 32:
        raise ValueError('expected an uncompressed 32-bit TIFF')
    out = [0.0] * (width * height)
    fmt = endian + 'f'
    if 322 in tags:                                       # tiled
        tw, th = tags[322][0], tags[323][0]
        across = (width + tw - 1) // tw
        for t, off in enumerate(tags[324]):
            tx, ty = (t % across) * tw, (t // across) * th
            for y in range(th):
                if ty + y >= height:
                    break
                row = off + y * tw * 4
                for x in range(min(tw, width - tx)):
                    out[(ty + y) * width + tx + x] = struct.unpack_from(fmt, blob, row + x * 4)[0]
    else:                                                 # strips
        rps = tags.get(278, (height,))[0]
        for s, off in enumerate(tags[273]):
            for y in range(rps):
                yy = s * rps + y
                if yy >= height:
                    break
                for x in range(width):
                    out[yy * width + x] = struct.unpack_from(fmt, blob, off + (y * width + x) * 4)[0]
    return width, height, out


# ---------------------------------------------------------------- steps
def fetch_ortho(bbox, px, path):
    e0, n0, e1, n1 = bbox
    params = {
        'SERVICE': 'WMS', 'VERSION': '1.3.0', 'REQUEST': 'GetMap', 'LAYERS': '1', 'STYLES': '',
        'CRS': 'EPSG:3046', 'BBOX': f'{n0},{e0},{n1},{e1}',   # WMS 1.3.0 uses northing,easting for EPSG:3046
        'WIDTH': px, 'HEIGHT': px, 'FORMAT': 'image/jpeg',
    }
    blob, ctype = fetch(ORTHO_WMS + '?' + urllib.parse.urlencode(params))
    if 'jpeg' not in ctype or len(blob) < 50000:
        raise RuntimeError(f'orthophoto request failed: {ctype}, {len(blob)} bytes')
    with open(path, 'wb') as f:
        f.write(blob)
    return len(blob)


def dem_point_bpv(lat, lon):
    """Official height above sea level (Bpv) of one point, used to calibrate the WCS heights."""
    params = {
        'geometry': f'{lon},{lat}', 'geometryType': 'esriGeometryPoint', 'sr': 4326, 'layers': 'all:3',
        'tolerance': 0, 'mapExtent': f'{lon - 0.01},{lat - 0.01},{lon + 0.01},{lat + 0.01}',
        'imageDisplay': '400,400,96', 'returnGeometry': 'false', 'f': 'json',
    }
    blob, _ = fetch(DEM_POINT + '?' + urllib.parse.urlencode(params), timeout=60)
    for r in json.loads(blob).get('results', []):
        value = r.get('attributes', {}).get('Stretch.Pixel Value')
        if value not in (None, '', 'NoData'):
            return float(value)
    raise RuntimeError('no DMR 5.0 height at the calibration point')


def fetch_dem(bbox, grid):
    e0, n0, e1, n1 = bbox
    params = [
        ('service', 'WCS'), ('version', '2.0.1'), ('request', 'GetCoverage'),
        ('coverageId', 'el__EL.GridCoverage'), ('format', 'image/tiff'),
        ('subset', f'E({e0},{e1})'), ('subset', f'N({n0},{n1})'), ('scaleSize', f'i({grid}),j({grid})'),
    ]
    blob, ctype = fetch(DEM_WCS + '?' + urllib.parse.urlencode(params), timeout=300)
    if 'tiff' not in ctype:
        raise RuntimeError(f'terrain request failed: {ctype}: {blob[:300]!r}')
    return read_float_tiff(blob)


def sample(heights, w, h, bbox, east, north):
    """Bilinear sample of the grid (row 0 = north edge, samples at pixel centres)."""
    e0, n0, e1, n1 = bbox
    fx = (east - e0) / (e1 - e0) * w - 0.5
    fy = (n1 - north) / (n1 - n0) * h - 0.5
    x0, y0 = max(0, min(w - 2, int(math.floor(fx)))), max(0, min(h - 2, int(math.floor(fy))))
    tx, ty = min(max(fx - x0, 0), 1), min(max(fy - y0, 0), 1)
    v = lambda x, y: heights[y * w + x]
    top = v(x0, y0) * (1 - tx) + v(x0 + 1, y0) * tx
    bottom = v(x0, y0 + 1) * (1 - tx) + v(x0 + 1, y0 + 1) * tx
    return top * (1 - ty) + bottom * ty


def parse_height(tags):
    for key in ('height', 'building:height'):
        raw = tags.get(key, '').replace('m', '').replace(',', '.').strip()
        try:
            return max(2.0, float(raw))
        except ValueError:
            pass
    try:
        levels = float(tags.get('building:levels', '').replace(',', '.'))
        if levels > 0:
            return levels * LEVEL_HEIGHT + (2 if tags.get('roof:shape', 'flat') != 'flat' else 0.5)
    except ValueError:
        pass
    return float(HEIGHT_BY_TYPE.get(tags.get('building', 'yes'), DEFAULT_HEIGHT))


def fetch_buildings(center_en, half):
    ce, cn = center_en
    dlat = half * 1.1 / 111320
    dlon = half * 1.1 / (111320 * math.cos(math.radians(CENTER_LAT)))
    s, w, n, e = CENTER_LAT - dlat, CENTER_LON - dlon, CENTER_LAT + dlat, CENTER_LON + dlon
    query = (f'[out:json][timeout:120];(way["building"]({s},{w},{n},{e});'
             f'relation["building"]({s},{w},{n},{e}););out tags geom;')
    blob, _ = fetch(OVERPASS, data=urllib.parse.urlencode({'data': query}).encode(), timeout=240)
    result, guessed = [], 0
    for el in json.loads(blob)['elements']:
        rings = []
        if el['type'] == 'way' and 'geometry' in el:
            rings.append(el['geometry'])
        elif el['type'] == 'relation':
            rings += [m['geometry'] for m in el.get('members', []) if m.get('role') == 'outer' and 'geometry' in m]
        tags = el.get('tags', {})
        height = parse_height(tags)
        is_guess = not any(k in tags for k in ('height', 'building:height', 'building:levels'))
        for ring in rings:
            pts = []
            for p in ring:
                pe, pn = ll_to_utm(p['lat'], p['lon'])
                pts += [round(pe - ce, 1), round(pn - cn, 1)]
            if len(pts) >= 8 and pts[:2] == pts[-2:]:
                pts = pts[:-2]                            # drop the closing point
            if len(pts) < 6:
                continue
            mx, my = sum(pts[0::2]) / (len(pts) / 2), sum(pts[1::2]) / (len(pts) / 2)
            if abs(mx) < half and abs(my) < half:
                result.append([round(height, 1), pts])
                guessed += is_guess
    return result, guessed


def write_bundle(out):
    """Pack meta, terrain, buildings and orthophoto into data.js (window.LIPTOV_DATA)."""
    read = lambda name, mode='rb': open(os.path.join(out, name), mode).read()
    meta = json.loads(read('meta.json', 'r'))
    bundle = ('/* Generated by tools/fetch_liptov_data.py. ' + meta['attribution'] + ' */\n'
              'window.LIPTOV_DATA = {\n'
              '  meta: ' + json.dumps(meta, ensure_ascii=False) + ',\n'
              '  terrain: "' + base64.b64encode(read(meta['terrain']['file'])).decode() + '",\n'
              '  ortho: "data:image/jpeg;base64,' + base64.b64encode(read(meta['ortho']['file'])).decode() + '",\n'
              '  buildings: ' + read(meta['buildings']['file'], 'r') + '\n};\n')
    with open(os.path.join(out, 'data.js'), 'w', encoding='utf-8') as f:
        f.write(bundle)
    print(f'Bundle: data.js, {len(bundle) / 1e6:.1f} MB')


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument('--size', type=int, default=6000, help='side of the square area in metres')
    ap.add_argument('--ortho', type=int, default=4096, help='orthophoto size in pixels (max 4096)')
    ap.add_argument('--grid', type=int, default=512, help='terrain grid size in samples')
    ap.add_argument('--out', default=os.path.join(os.path.dirname(__file__), '..', 'data', 'liptov'))
    ap.add_argument('--bundle-only', action='store_true', help='only rebuild data.js from downloaded files')
    args = ap.parse_args()
    os.makedirs(args.out, exist_ok=True)
    if args.bundle_only:
        write_bundle(args.out)
        return

    ce, cn = ll_to_utm(CENTER_LAT, CENTER_LON)
    ce, cn = round(ce), round(cn)
    half = args.size / 2
    bbox = (ce - half, cn - half, ce + half, cn + half)
    print(f'Area {args.size} m square around UTM34N E{ce} N{cn}')

    print(f'1/4 orthophoto {args.ortho}x{args.ortho} px ...')
    size = fetch_ortho(bbox, args.ortho, os.path.join(args.out, 'ortho.jpg'))
    print(f'    {size / 1e6:.1f} MB, {args.size / args.ortho:.2f} m/px')

    print(f'2/4 terrain {args.grid}x{args.grid} ...')
    w, h, heights = fetch_dem(bbox, args.grid)
    bad = sum(1 for v in heights if not (-100 < v < 5000))
    if bad:
        raise RuntimeError(f'{bad} terrain samples are missing (area outside Slovakia?)')

    print('3/4 calibrating ellipsoid -> sea level heights ...')
    checks = [(CENTER_LAT, CENTER_LON), (CENTER_LAT + 0.015, CENTER_LON - 0.02), (CENTER_LAT - 0.012, CENTER_LON + 0.025)]
    offsets = []
    for lat, lon in checks:
        pe, pn = ll_to_utm(lat, lon)
        offsets.append(sample(heights, w, h, bbox, pe, pn) - dem_point_bpv(lat, lon))
    offset = sorted(offsets)[len(offsets) // 2]          # median: one point on a slope must not skew the rest
    print('    offsets ' + ', '.join(f'{o:.2f}' for o in offsets) + f' m -> subtracting {offset:.2f} m')
    if max(offsets) - min(offsets) > 3:
        raise RuntimeError('calibration points disagree; terrain grid may be flipped or shifted')
    heights = [v - offset for v in heights]
    with open(os.path.join(args.out, 'terrain.bin'), 'wb') as f:
        f.write(struct.pack('<%df' % len(heights), *heights))
    print(f'    {min(heights):.1f} - {max(heights):.1f} m above sea level')

    print('4/4 buildings from OpenStreetMap ...')
    buildings, guessed = fetch_buildings((ce, cn), half)
    with open(os.path.join(args.out, 'buildings.json'), 'w', encoding='utf-8') as f:
        json.dump(buildings, f, separators=(',', ':'))
    print(f'    {len(buildings)} footprints, {guessed} heights guessed from the building type')

    meta = {
        'name': 'Liptovsky Mikulas', 'crs': 'EPSG:3046', 'generated': time.strftime('%Y-%m-%d'),
        'center': {'lat': CENTER_LAT, 'lon': CENTER_LON, 'east': ce, 'north': cn},
        'size': args.size,
        'ortho': {'file': 'ortho.jpg', 'px': args.ortho},
        'terrain': {'file': 'terrain.bin', 'w': w, 'h': h, 'min': round(min(heights), 1),
                    'max': round(max(heights), 1), 'ellipsoidOffset': round(offset, 2)},
        'buildings': {'file': 'buildings.json', 'count': len(buildings)},
        'attribution': ATTRIBUTION,
    }
    with open(os.path.join(args.out, 'meta.json'), 'w', encoding='utf-8') as f:
        json.dump(meta, f, ensure_ascii=False, indent=2)
    write_bundle(args.out)
    print('Done: ' + os.path.abspath(args.out))


if __name__ == '__main__':
    sys.exit(main())
