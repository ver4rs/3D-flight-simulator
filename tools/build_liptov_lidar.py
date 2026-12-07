#!/usr/bin/env python3
"""
Turn a DMP 1.0 export (lidar digital surface model, with buildings and trees) from the
ÚGKK MAPKA application into a compact height grid for demos/liptov_lidar.html.

Input:  an *uncompressed* float32 GeoTIFF in S-JTSK [JTSK03] / Krovak East North (EPSG:5514)
        with Bpv (sea level) heights, plus its .tfw world file. MAPKA delivers LZW, so first run
            tiffcp -c none -s -r 64 dmp1.tif dmp1_raw.tif
Output: <out>/dmp.bin.gz  uint16 heights, row 0 = north, on a regular WGS84 lat/lon grid,
                          value = (height_bpv - BASE) * 10, 0 = no data
        <out>/dmp.json    grid size, bounds and encoding

Pure standard library (no numpy/GDAL on this machine): the S-JTSK -> WGS84 mapping is computed
exactly on a coarse lattice and interpolated in between (the mapping is smooth, error < 1 cm).
"""
import argparse
import array
import gzip
import json
import math
import os
import struct
import sys

NODATA_ABOVE = 1e30
BASE = 0.0          # metres; heights are stored in decimetres above this
LATTICE = 64        # output pixels between exactly transformed lattice points

# ---------------------------------------------------------------- geodesy
BESSEL = (6377397.155, 1 / 299.1528128)
WGS84 = (6378137.0, 1 / 298.257223563)
# S-JTSK [JTSK03] -> ETRS89, position vector rotation, arc-seconds. Checked against ZBGIS's own
# projection of control points to within 1 cm (the coordinate frame reading is ~260 m off).
HELMERT = (485.014055, 169.473618, 483.842943, 7.78625453, 4.39770887, 4.10248899, 0.0)

# Krovak (EPSG:9819) parameters
PHI_C = math.radians(49.5)
LAM_0 = math.radians(24 + 50 / 60)
ALPHA_C = math.radians(30 + 17 / 60 + 17.30311 / 3600)
PHI_P = math.radians(78.5)
K_P = 0.9999


def _krovak_constants():
    a, f = BESSEL
    e2 = f * (2 - f)
    e = math.sqrt(e2)
    A = a * math.sqrt(1 - e2) / (1 - e2 * math.sin(PHI_C) ** 2)
    B = math.sqrt(1 + e2 * math.cos(PHI_C) ** 4 / (1 - e2))
    g0 = math.asin(math.sin(PHI_C) / B)
    t0 = (math.tan(math.pi / 4 + g0 / 2)
          * ((1 + e * math.sin(PHI_C)) / (1 - e * math.sin(PHI_C))) ** (e * B / 2)
          / math.tan(math.pi / 4 + PHI_C / 2) ** B)
    n = math.sin(PHI_P)
    r0 = K_P * A / math.tan(PHI_P)
    return e, B, t0, n, r0


KE, KB, KT0, KN, KR0 = _krovak_constants()


def krovak_forward(phi, lam):
    """Bessel lat/lon (radians) -> EPSG:5514 easting, northing (metres)."""
    s = KE * math.sin(phi)
    U = 2 * (math.atan(KT0 * math.tan(phi / 2 + math.pi / 4) ** KB / ((1 + s) / (1 - s)) ** (KE * KB / 2))
             - math.pi / 4)
    V = KB * (LAM_0 - lam)
    T = math.asin(math.cos(ALPHA_C) * math.sin(U) + math.sin(ALPHA_C) * math.cos(U) * math.cos(V))
    D = math.asin(math.cos(U) * math.sin(V) / math.cos(T))
    theta = KN * D
    r = KR0 * math.tan(math.pi / 4 + PHI_P / 2) ** KN / math.tan(T / 2 + math.pi / 4) ** KN
    southing, westing = r * math.cos(theta), r * math.sin(theta)
    return -westing, -southing


def geodetic_to_ecef(phi, lam, h, ell):
    a, f = ell
    e2 = f * (2 - f)
    N = a / math.sqrt(1 - e2 * math.sin(phi) ** 2)
    return ((N + h) * math.cos(phi) * math.cos(lam),
            (N + h) * math.cos(phi) * math.sin(lam),
            (N * (1 - e2) + h) * math.sin(phi))


def ecef_to_geodetic(x, y, z, ell):
    a, f = ell
    e2 = f * (2 - f)
    lam = math.atan2(y, x)
    p = math.hypot(x, y)
    phi = math.atan2(z, p * (1 - e2))
    for _ in range(6):
        N = a / math.sqrt(1 - e2 * math.sin(phi) ** 2)
        phi = math.atan2(z + e2 * N * math.sin(phi), p)
    return phi, lam


def wgs84_to_bessel(phi, lam):
    """Inverse of the JTSK03 -> ETRS89 Helmert (small-angle, position vector convention)."""
    tx, ty, tz, rx, ry, rz, ds = HELMERT
    sec = math.pi / 180 / 3600
    rx, ry, rz, m = rx * sec, ry * sec, rz * sec, 1 + ds * 1e-6
    x, y, z = geodetic_to_ecef(phi, lam, 0, WGS84)
    x, y, z = x - tx, y - ty, z - tz
    # forward: X' = T + m * R X with R = [[1, -rz, ry], [rz, 1, -rx], [-ry, rx, 1]]; invert with R^T
    xs = (x + rz * y - ry * z) / m
    ys = (-rz * x + y + rx * z) / m
    zs = (ry * x - rx * y + z) / m
    return ecef_to_geodetic(xs, ys, zs, BESSEL)


def wgs84_to_jtsk(lat_deg, lon_deg):
    phi, lam = wgs84_to_bessel(math.radians(lat_deg), math.radians(lon_deg))
    return krovak_forward(phi, lam)


def jtsk_to_wgs84(east, north):
    """Numerical inverse of wgs84_to_jtsk (Newton iterations), degrees."""
    lat, lon = 49.0, 19.5
    for _ in range(20):
        e0, n0 = wgs84_to_jtsk(lat, lon)
        d = 1e-5
        e1, n1 = wgs84_to_jtsk(lat + d, lon)
        e2_, n2 = wgs84_to_jtsk(lat, lon + d)
        j11, j12, j21, j22 = (e1 - e0) / d, (e2_ - e0) / d, (n1 - n0) / d, (n2 - n0) / d
        de, dn = east - e0, north - n0
        det = j11 * j22 - j12 * j21
        lat += (j22 * de - j12 * dn) / det
        lon += (-j21 * de + j11 * dn) / det
        if abs(de) < 1e-4 and abs(dn) < 1e-4:
            break
    return lat, lon


# ---------------------------------------------------------------- input
def read_strip_tiff(path):
    blob = open(path, 'rb').read()
    endian = {b'II': '<', b'MM': '>'}[blob[:2]]
    ifd = struct.unpack(endian + 'I', blob[4:8])[0]
    tags = {}
    for k in range(struct.unpack(endian + 'H', blob[ifd:ifd + 2])[0]):
        e = ifd + 2 + k * 12
        tag, typ, n = struct.unpack(endian + 'HHI', blob[e:e + 8])
        size = {3: 2, 4: 4}.get(typ)
        if not size:
            continue
        off = e + 8 if size * n <= 4 else struct.unpack(endian + 'I', blob[e + 8:e + 12])[0]
        tags[tag] = struct.unpack(endian + ('H' if typ == 3 else 'I') * n, blob[off:off + size * n])
    w, h = tags[256][0], tags[257][0]
    if tags.get(259, (1,))[0] != 1 or 322 in tags:
        sys.exit('expected an uncompressed, stripped TIFF (run tiffcp -c none -s first)')
    data = array.array('f')
    for off, cnt in zip(tags[273], tags[279]):
        data.frombytes(blob[off:off + cnt])
    if endian == '>' and sys.byteorder == 'little' or endian == '<' and sys.byteorder == 'big':
        data.byteswap()
    del data[w * h:]
    return w, h, data


def read_tfw(path):
    v = [float(x) for x in open(path).read().split()]
    return v[0], v[3], v[4], v[5]          # pixel size x, pixel size y (negative), centre of top-left pixel


# ---------------------------------------------------------------- main
def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument('tiff', help='uncompressed DMP GeoTIFF (EPSG:5514, Bpv)')
    ap.add_argument('tfw', help='world file of the original export')
    ap.add_argument('--out', default='data/liptov/lidar')
    ap.add_argument('--step', type=float, default=1.0, help='output grid spacing in metres')
    args = ap.parse_args()

    w, h, src = read_strip_tiff(args.tiff)
    sx, sy, x0, y0 = read_tfw(args.tfw)
    print(f'source {w}x{h}, {sx} m/px, top-left centre E {x0} N {y0}')

    # WGS84 bounds of the source raster (inner box so every output pixel has data around it)
    corners = [jtsk_to_wgs84(x0 + i * sx * (w - 1), y0 + j * sy * (h - 1)) for i in (0, 1) for j in (0, 1)]
    south = max(c[0] for c in corners if c[0] < sum(k[0] for k in corners) / 4)
    north = min(c[0] for c in corners if c[0] > sum(k[0] for k in corners) / 4)
    west = max(c[1] for c in corners if c[1] < sum(k[1] for k in corners) / 4)
    east = min(c[1] for c in corners if c[1] > sum(k[1] for k in corners) / 4)
    mid = math.radians((south + north) / 2)
    dlat = args.step / 111132.954
    dlon = args.step / (111319.488 * math.cos(mid))
    ow = int((east - west) / dlon) + 1
    oh = int((north - south) / dlat) + 1
    print(f'output {ow}x{oh} lat {south:.6f}..{north:.6f} lon {west:.6f}..{east:.6f}')

    # Exact mapping on a coarse lattice: output pixel -> fractional source pixel.
    lw, lh = (ow + LATTICE - 1) // LATTICE + 1, (oh + LATTICE - 1) // LATTICE + 1
    lat_px, lat_py = [], []
    for j in range(lh):
        for i in range(lw):
            e, n = wgs84_to_jtsk(north - j * LATTICE * dlat, west + i * LATTICE * dlon)
            lat_px.append((e - x0) / sx)
            lat_py.append((n - y0) / sy)

    out = array.array('H', bytes(2 * ow * oh))
    valid = 0
    for oy in range(oh):
        ly, fy = divmod(oy, LATTICE)
        fy /= LATTICE
        row = oy * ow
        for ox in range(ow):
            lx, fx = divmod(ox, LATTICE)
            fx /= LATTICE
            k = ly * lw + lx
            px = ((lat_px[k] * (1 - fx) + lat_px[k + 1] * fx) * (1 - fy)
                  + (lat_px[k + lw] * (1 - fx) + lat_px[k + lw + 1] * fx) * fy)
            py = ((lat_py[k] * (1 - fx) + lat_py[k + 1] * fx) * (1 - fy)
                  + (lat_py[k + lw] * (1 - fx) + lat_py[k + lw + 1] * fx) * fy)
            ix, iy = int(px), int(py)
            if ix < 0 or iy < 0 or ix >= w - 1 or iy >= h - 1:
                continue
            ax, ay = px - ix, py - iy
            s = iy * w + ix
            a, b, c, d = src[s], src[s + 1], src[s + w], src[s + w + 1]
            if a > NODATA_ABOVE or b > NODATA_ABOVE or c > NODATA_ABOVE or d > NODATA_ABOVE:
                continue
            v = (a * (1 - ax) + b * ax) * (1 - ay) + (c * (1 - ax) + d * ax) * ay
            out[row + ox] = max(1, min(65535, round((v - BASE) * 10)))
            valid += 1
        if oy % 500 == 0:
            print(f'  row {oy}/{oh}')

    os.makedirs(args.out, exist_ok=True)
    if sys.byteorder == 'big':
        out.byteswap()
    with gzip.open(os.path.join(args.out, 'dmp.bin.gz'), 'wb', compresslevel=9) as f:
        f.write(out.tobytes())
    meta = {
        'source': 'DMP 1.0 © ÚGKK SR (CC BY 4.0)',
        'width': ow, 'height': oh,
        'west': west, 'east': east, 'south': south, 'north': north,
        'encoding': 'uint16 little-endian, row 0 = north, height_bpv = BASE + value / 10, 0 = no data',
        'base': BASE,
        'valid': valid,
    }
    json.dump(meta, open(os.path.join(args.out, 'dmp.json'), 'w'), indent=2)
    print(f'wrote {ow}x{oh}, {valid / (ow * oh):.1%} valid, '
          f'{os.path.getsize(os.path.join(args.out, "dmp.bin.gz")) / 1e6:.1f} MB')


if __name__ == '__main__':
    main()
