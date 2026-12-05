"""Real building heights and roof shapes from Slovak lidar (ÚGKK SR, LLS products), standard library only.

Inputs (manual MAPKA export, see TUTORIAL_MESTO.md / CHANGELOG.md), in cities/<city>/data/.cache/lls/:
  dmp1.tif + dmp1.tfw   digital surface model (DMP 1.0, 1 m: buildings, trees, ground)
  dmr5.tif + dmr5.tfw   digital terrain model  (DMR 5.0, 1 m: bare ground)
Both are float32 GeoTIFFs in S-JTSK / Krovak East-North (EPSG:5514), heights Bpv, LZW-compressed tiles.

For every OSM footprint we take nDSM = DMP - DMR inside the footprint and fit a set of roof models
(Strategy: flat, gabled, hipped, pyramidal, skillion), each "eave height + roof height * shape(u, v)" in the
footprint's oriented frame. The best model gives the wall height, roof height, roof shape and ridge direction.
"""
import array
import math
import os
import struct
import sys

# ---------------------------------------------------------------------------------------------------------
# WGS84 -> S-JTSK (Krovak, EPSG:5514). Verified against the MAPKA export envelope to ~1 m.
A_W, F_W = 6378137.0, 1 / 298.257223563
A_B, F_B = 6377397.155, 1 / 299.1528128
TOWGS84 = (589.0, 76.0, 480.0)


def _geo2ecef(lat, lon, a, f):
    e2 = f * (2 - f)
    la, lo = math.radians(lat), math.radians(lon)
    n = a / math.sqrt(1 - e2 * math.sin(la) ** 2)
    return n * math.cos(la) * math.cos(lo), n * math.cos(la) * math.sin(lo), n * (1 - e2) * math.sin(la)


def _ecef2geo(x, y, z, a, f):
    e2 = f * (2 - f)
    lo, p = math.atan2(y, x), math.hypot(x, y)
    la = math.atan2(z, p * (1 - e2))
    for _ in range(6):
        n = a / math.sqrt(1 - e2 * math.sin(la) ** 2)
        h = p / math.cos(la) - n
        la = math.atan2(z, p * (1 - e2 * n / (n + h)))
    return math.degrees(la), math.degrees(lo)


def wgs_to_krovak(lat, lon):
    x, y, z = _geo2ecef(lat, lon, A_W, F_W)
    la, lo = _ecef2geo(x - TOWGS84[0], y - TOWGS84[1], z - TOWGS84[2], A_B, F_B)
    e = math.sqrt(F_B * (2 - F_B))
    phi_c, alpha_c, phi_p = math.radians(49.5), math.radians(30.28813975277778), math.radians(78.5)
    k_p, lam0 = 0.9999, math.radians(24.83333333333333)
    a_ = A_B * math.sqrt(1 - e * e) / (1 - e * e * math.sin(phi_c) ** 2)
    b = math.sqrt(1 + e * e * math.cos(phi_c) ** 4 / (1 - e * e))
    g0 = math.asin(math.sin(phi_c) / b)
    t0 = (math.tan(math.pi / 4 + g0 / 2) * ((1 + e * math.sin(phi_c)) / (1 - e * math.sin(phi_c))) ** (e * b / 2)
          / math.tan(math.pi / 4 + phi_c / 2) ** b)
    n, r0 = math.sin(phi_p), k_p * a_ / math.tan(phi_p)
    phi, lam = math.radians(la), math.radians(lo)
    u = 2 * (math.atan(t0 * math.tan(phi / 2 + math.pi / 4) ** b
                       / ((1 + e * math.sin(phi)) / (1 - e * math.sin(phi))) ** (e * b / 2)) - math.pi / 4)
    v = b * (lam0 - lam)
    t = math.asin(math.cos(alpha_c) * math.sin(u) + math.sin(alpha_c) * math.cos(u) * math.cos(v))
    d = math.asin(math.cos(u) * math.sin(v) / math.cos(t))
    th = n * d
    r = r0 * math.tan(math.pi / 4 + phi_p / 2) ** n / math.tan(t / 2 + math.pi / 4) ** n
    return -r * math.sin(th), -r * math.cos(th)


class LocalToKrovak:
    """Quadratic least-squares fit between the game's local metres (x east, z south; the game's projection is
    equirectangular, so it is not affine to Krovak) and S-JTSK, in both directions. Residual: centimetres."""

    def __init__(self, proj, half):
        step = half // 6
        rows = []
        for x in range(-half, half + 1, step):
            for z in range(-half, half + 1, step):
                lat, lon = proj.unproj(x, z)
                rows.append((x, z, *wgs_to_krovak(lat, lon)))
        self.k0 = (sum(r[2] for r in rows) / len(rows), sum(r[3] for r in rows) / len(rows))
        fwd = [(r[0], r[1], r[2] - self.k0[0], r[3] - self.k0[1]) for r in rows]
        self.fx = self._fit([(a, b, c) for a, b, c, _ in fwd])
        self.fy = self._fit([(a, b, d) for a, b, _, d in fwd])
        self.ix = self._fit([(c, d, a) for a, b, c, d in fwd])
        self.iz = self._fit([(c, d, b) for a, b, c, d in fwd])
        self.residual = max(max(math.hypot(self(r[0], r[1])[0] - r[2], self(r[0], r[1])[1] - r[3]),
                                math.hypot(self.inverse(r[2], r[3])[0] - r[0], self.inverse(r[2], r[3])[1] - r[1]))
                            for r in rows)

    @staticmethod
    def _terms(x, z):
        x, z = x / 1000, z / 1000                            # km keeps the normal equations well conditioned
        return (1.0, x, z, x * x, x * z, z * z)

    @classmethod
    def _fit(cls, samples):                                  # least squares v = c . terms(x, z)
        n = 6
        m = [[0.0] * (n + 1) for _ in range(n)]
        for x, z, v in samples:
            t = cls._terms(x, z)
            for i in range(n):
                for j in range(n):
                    m[i][j] += t[i] * t[j]
                m[i][n] += t[i] * v
        for i in range(n):                                   # Gauss-Jordan with partial pivoting
            piv = max(range(i, n), key=lambda r: abs(m[r][i]))
            m[i], m[piv] = m[piv], m[i]
            p = m[i][i]
            m[i] = [c / p for c in m[i]]
            for k in range(n):
                if k != i:
                    f = m[k][i]
                    m[k] = [a - f * b for a, b in zip(m[k], m[i])]
        return [m[i][n] for i in range(n)]

    @classmethod
    def _eval(cls, c, x, z):
        return sum(a * b for a, b in zip(c, cls._terms(x, z)))

    def __call__(self, x, z):
        return self.k0[0] + self._eval(self.fx, x, z), self.k0[1] + self._eval(self.fy, x, z)

    def inverse(self, kx, ky):
        kx, ky = kx - self.k0[0], ky - self.k0[1]
        return self._eval(self.ix, kx, ky), self._eval(self.iz, kx, ky)


# ---------------------------------------------------------------------------------------------------------
# GeoTIFF reading: tiled float32 with LZW (TIFF flavour: MSB-first codes, "early change").

def lzw_decode(data):
    out = bytearray()
    table = [bytes((i,)) for i in range(256)] + [b'', b'']
    append = table.append
    nbits, bitpos, end = 9, 0, len(data) * 8
    prev = None
    data = bytes(data) + b'\0\0\0'
    while bitpos + nbits <= end:
        byte = bitpos >> 3
        code = ((data[byte] << 16 | data[byte + 1] << 8 | data[byte + 2]) >> (24 - nbits - (bitpos & 7))) & ((1 << nbits) - 1)
        bitpos += nbits
        if code == 256:
            del table[258:]
            nbits, prev = 9, None
            continue
        if code == 257:
            break
        if prev is None:
            entry = table[code]
        elif code < len(table):
            entry = table[code]
            append(prev + entry[:1])
        else:
            entry = prev + prev[:1]
            append(entry)
        out += entry
        prev = entry
        n = len(table)
        if n >= 2047:
            nbits = 12
        elif n >= 1023:
            nbits = 11
        elif n >= 511:
            nbits = 10
    return out


class Raster:
    """A float32 GeoTIFF decoded once into a raw cache file (<name>.f32) next to it, then memory-light:
    array('f') of w*h values, row-major from the top-left corner given by the .tfw world file."""

    def __init__(self, tif_path, log=print):
        tfw = [float(v) for v in open(os.path.splitext(tif_path)[0] + '.tfw').read().split()]
        self.res, self.x0, self.y0 = tfw[0], tfw[4] - tfw[0] / 2, tfw[5] - tfw[3] / 2   # outer corner
        raw = tif_path + '.f32'
        blob = open(tif_path, 'rb').read()
        self.w, self.h, self.nodata = self._header(blob)
        self.v = array.array('f')
        if os.path.exists(raw) and os.path.getsize(raw) == self.w * self.h * 4:
            with open(raw, 'rb') as f:
                self.v.fromfile(f, self.w * self.h)
        else:
            log(f'  decoding {os.path.basename(tif_path)} ({self.w} x {self.h}) once; cached as .f32')
            self.v = self._decode(blob)
            with open(raw, 'wb') as f:
                self.v.tofile(f)

    def _header(self, blob):
        self.endian = {b'II': '<', b'MM': '>'}[blob[:2]]
        e = self.endian
        ifd = struct.unpack(e + 'I', blob[4:8])[0]
        count = struct.unpack(e + 'H', blob[ifd:ifd + 2])[0]
        sizes = {1: 1, 2: 1, 3: 2, 4: 4, 5: 8, 11: 4, 12: 8, 16: 8}
        codes = {1: 'B', 2: 'c', 3: 'H', 4: 'I', 11: 'f', 12: 'd', 16: 'Q'}
        tags = {}
        for k in range(count):
            p = ifd + 2 + k * 12
            tag, typ, n = struct.unpack(e + 'HHI', blob[p:p + 8])
            size = sizes.get(typ, 1) * n
            off = p + 8 if size <= 4 else struct.unpack(e + 'I', blob[p + 8:p + 12])[0]
            if typ in codes:
                tags[tag] = struct.unpack(e + codes[typ] * n, blob[off:off + sizes[typ] * n])
        if tags[258][0] != 32 or tags.get(339, (1,))[0] != 3 or tags.get(259, (1,))[0] not in (1, 5) \
                or tags.get(317, (1,))[0] != 1 or 322 not in tags:
            raise ValueError('expected a tiled float32 TIFF, uncompressed or LZW without predictor')
        self.tags = tags
        nodata = b''.join(tags[42113]).decode().strip('\0 ') if 42113 in tags else None
        return tags[256][0], tags[257][0], float(nodata) if nodata else None

    def _decode(self, blob):
        t, w, h = self.tags, self.w, self.h
        tw, th, lzw = t[322][0], t[323][0], t.get(259, (1,))[0] == 5
        across = (w + tw - 1) // tw
        out = array.array('f', bytes(w * h * 4))
        swap = (self.endian == '>') != (sys.byteorder == 'big')
        for i, (off, n) in enumerate(zip(t[324], t[325])):
            data = blob[off:off + n]
            if lzw:
                data = lzw_decode(data)
            tile = array.array('f')
            tile.frombytes(bytes(data[:tw * th * 4]).ljust(tw * th * 4, b'\0'))
            if swap:
                tile.byteswap()
            tx, ty = (i % across) * tw, (i // across) * th
            cols = min(tw, w - tx)
            for y in range(min(th, h - ty)):
                out[(ty + y) * w + tx:(ty + y) * w + tx + cols] = tile[y * tw:y * tw + cols]
        return out

    def at(self, kx, ky):
        """Value at Krovak (east, north), nearest pixel; None outside or on nodata."""
        i, j = int((kx - self.x0) / self.res), int((self.y0 - ky) / self.res)
        if 0 <= i < self.w and 0 <= j < self.h:
            v = self.v[j * self.w + i]
            if v > -1000 and (self.nodata is None or v != self.nodata):
                return v
        return None


# ---------------------------------------------------------------------------------------------------------
# Roof models (Strategy). Each is "min of planes" in the footprint's oriented frame (u along `ra`, v across),
# P = a*u + b*v + c, dimensionless; roof height above the eave = rh * min(P). engine/buildings.js uses the
# same table (CE.ROOF_PLANES), so the walls and roof planes it builds are exactly the fitted surface.
FLAT, GABLED, HIPPED, PYRAMIDAL, SKILLION, SKELETON = range(6)
SHAPE_NAMES = ['flat', 'gabled', 'hipped', 'pyramidal', 'skillion', 'ring']
# SKELETON is not a plane model: the roof rises with the distance d to the nearest wall (outer or courtyard),
# rh * min(1, d / rw). That is a hipped roof running round any footprint: courtyard blocks, L and U shapes.


def roof_planes(shape, half_l, half_w):
    w, l = max(half_w, 0.5), max(half_l, 0.5)
    if shape == GABLED:
        return [(0, -1 / w, 1), (0, 1 / w, 1)]
    if shape == HIPPED:
        return [(0, -1 / w, 1), (0, 1 / w, 1), (-1 / w, 0, l / w), (1 / w, 0, l / w)]
    if shape == PYRAMIDAL:
        return [(0, -1 / w, 1), (0, 1 / w, 1), (-1 / l, 0, 1), (1 / l, 0, 1)]
    if shape == SKILLION:
        return [(0, 1 / (2 * w), 0.5)]
    return [(0, 0, 0)]


def frame_of(poly, ra):
    """Oriented frame of a footprint (flat [x, z, ...]): centre and half extents along / across `ra`."""
    c, s = math.cos(ra), math.sin(ra)
    us = [x * c + z * s for x, z in zip(poly[0::2], poly[1::2])]
    vs = [-x * s + z * c for x, z in zip(poly[0::2], poly[1::2])]
    u0, u1, v0, v1 = min(us), max(us), min(vs), max(vs)
    uc, vc = (u0 + u1) / 2, (v0 + v1) / 2
    return uc * c - vc * s, uc * s + vc * c, (u1 - u0) / 2, (v1 - v0) / 2


def long_axis(poly):
    """Direction of the long side of the minimum-area rectangle around the footprint."""
    best = None
    n = len(poly) // 2
    for i in range(n):
        j = (i + 1) % n
        dx, dz = poly[j * 2] - poly[i * 2], poly[j * 2 + 1] - poly[i * 2 + 1]
        if dx * dx + dz * dz < 0.25:
            continue
        a = math.atan2(dz, dx)
        _, _, hl, hw = frame_of(poly, a)
        if best is None or hl * hw < best[0]:
            best = (hl * hw, a if hl >= hw else a + math.pi / 2)
    return best[1] if best else 0.0


def boundary_distance(x, z, rings):
    """Distance from a point to the nearest edge of any ring (flat [x, z, ...] lists)."""
    best = 1e18
    for r in rings:
        n = len(r) // 2
        for i in range(n):
            ax, az = r[i * 2], r[i * 2 + 1]
            bx, bz = r[(i + 1) % n * 2], r[(i + 1) % n * 2 + 1]
            ex, ez = bx - ax, bz - az
            l2 = ex * ex + ez * ez or 1e-9
            t = max(0.0, min(1.0, ((x - ax) * ex + (z - az) * ez) / l2))
            d = (x - ax - ex * t) ** 2 + (z - az - ez * t) ** 2
            if d < best:
                best = d
    return math.sqrt(best)


def convex_hull(points):
    pts = sorted(set(points))
    if len(pts) < 3:
        return pts
    cross = lambda o, a, b: (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0])
    lo, hi = [], []
    for p in pts:
        while len(lo) >= 2 and cross(lo[-2], lo[-1], p) <= 0:
            lo.pop()
        lo.append(p)
    for p in reversed(pts):
        while len(hi) >= 2 and cross(hi[-2], hi[-1], p) <= 0:
            hi.pop()
        hi.append(p)
    return lo[:-1] + hi[:-1]


def point_in_ring(x, z, r):
    ins = False
    n = len(r) // 2
    for i in range(n):
        xi, zi, xj, zj = r[i * 2], r[i * 2 + 1], r[(i - 1) % n * 2], r[(i - 1) % n * 2 + 1]
        if (zi > z) != (zj > z) and x < (xj - xi) * (z - zi) / (zj - zi) + xi:
            ins = not ins
    return ins


def ring_area(r):
    return abs(sum(r[i] * r[(i + 3) % len(r)] - r[(i + 2) % len(r)] * r[i + 1] for i in range(0, len(r), 2))) / 2


def _fit(fs, zs, flat):
    """z = e + r * f by least squares with two trimming passes; returns (e, r, score)."""
    idx = list(range(len(zs)))
    e = r = 0.0
    for _ in range(3):
        if flat:
            fs = fs or [0.0] * len(zs)
            sub = sorted(zs[i] for i in idx)
            e, r = sub[len(sub) // 2], 0.0
        else:
            n = len(idx)
            mf = sum(fs[i] for i in idx) / n
            mz = sum(zs[i] for i in idx) / n
            var = sum((fs[i] - mf) ** 2 for i in idx)
            r = sum((fs[i] - mf) * (zs[i] - mz) for i in idx) / var if var > 1e-9 else 0.0
            e = mz - r * mf
        res = [zs[i] - e - r * fs[i] for i in range(len(zs))]
        rms = math.sqrt(sum(res[i] ** 2 for i in idx) / len(idx))
        keep = [i for i in range(len(zs)) if abs(res[i]) <= max(0.8, 2.5 * rms)]
        if len(keep) < max(6, len(zs) // 3):
            break
        idx = keep
    score = sum(min(q * q, 4.0) for q in (zs[i] - e - r * fs[i] for i in range(len(zs)))) / len(zs)
    return e, r, score


class RoofFitter:
    """Facade over the two rasters: footprint in local metres -> {h, rh, rs, ra} or None."""

    def __init__(self, lls_dir, proj, half, log=print):
        self.dsm = Raster(os.path.join(lls_dir, 'dmp1.tif'), log)
        self.dtm = Raster(os.path.join(lls_dir, 'dmr5.tif'), log)
        if (self.dsm.w, self.dsm.h) != (self.dtm.w, self.dtm.h) or abs(self.dsm.x0 - self.dtm.x0) > 0.01 \
                or abs(self.dsm.y0 - self.dtm.y0) > 0.01:
            raise ValueError('dmp1.tif and dmr5.tif must come from the same export window')
        self.to_k = LocalToKrovak(proj, half)
        log(f'    lidar {self.dsm.w} x {self.dsm.h} m, local->S-JTSK fit residual {self.to_k.residual:.2f} m')

    def pixels(self, rings, raw=False):
        """Pixel centres (local x, z, surface, ground, column, row) inside the footprint (even-odd over outer ring and holes),
        without the outermost pixel ring (it mixes roof and ground)."""
        r = self.dsm
        kr = [[self.to_k(x, z) for x, z in zip(ring[0::2], ring[1::2])] for ring in rings]
        ys = [p[1] for p in kr[0]]
        xs = [p[0] for p in kr[0]]
        j0, j1 = max(0, int((r.y0 - max(ys)) / r.res)), min(r.h - 1, int((r.y0 - min(ys)) / r.res))
        inside = set()
        for j in range(j0, j1 + 1):
            ky = r.y0 - (j + 0.5) * r.res
            cross = []
            for ring in kr:
                for a, b in zip(ring, ring[1:] + ring[:1]):
                    if (a[1] > ky) != (b[1] > ky):
                        cross.append(a[0] + (ky - a[1]) * (b[0] - a[0]) / (b[1] - a[1]))
            cross.sort()
            for a, b in zip(cross[0::2], cross[1::2]):
                i0 = max(0, int(math.ceil((a - r.x0) / r.res - 0.5)))
                i1 = min(r.w - 1, int(math.floor((b - r.x0) / r.res - 0.5)))
                for i in range(i0, i1 + 1):
                    inside.add((i, j))
        if not inside or max(xs) < r.x0 or min(xs) > r.x0 + r.w * r.res:
            return []
        core = [p for p in inside if (p[0] + 1, p[1]) in inside and (p[0] - 1, p[1]) in inside
                and (p[0], p[1] + 1) in inside and (p[0], p[1] - 1) in inside]
        if len(core) < 8:
            core = list(inside)
        if raw:
            return core
        step = max(1, int(math.sqrt(len(core) / 3000)))
        out = []
        for i, j in core:
            if step > 1 and (i % step or j % step):
                continue
            k = j * r.w + i
            s, g = self.dsm.v[k], self.dtm.v[k]
            if -1000 < s < 5000 and -1000 < g < 5000:
                out.append((*self.to_k.inverse(r.x0 + (i + 0.5) * r.res, r.y0 - (j + 0.5) * r.res), s, g, i, j))
        return out

    def estimate_offset(self, polys, reach=8):
        """OSM footprints are traced from imagery and can sit metres off the lidar. Find the local shift
        (dx, dz) that puts the most lidar height inside a sample of footprints (1 m search grid)."""
        r = self.dsm
        sets = []
        for p in polys[:100]:
            pts = self.pixels([p], raw=True)
            if pts:
                sets.append(pts)
        if len(sets) < 25:
            return None
        kx0, ky0 = self.to_k(0, 0)
        best = (-1e9, 0, 0)
        for dx in range(-reach, reach + 1):
            for dz in range(-reach, reach + 1):
                kx, ky = self.to_k(dx, dz)
                di, dj = round((kx - kx0) / r.res), round((ky0 - ky) / r.res)
                tot = n = 0
                for pts in sets:
                    for i, j in pts:
                        i2, j2 = i + di, j + dj
                        if 0 <= i2 < r.w and 0 <= j2 < r.h:
                            k = j2 * r.w + i2
                            tot += min(self.dsm.v[k] - self.dtm.v[k], 40.0)
                            n += 1
                if n and tot / n > best[0]:
                    best = (tot / n, dx, dz)
        return float(best[1]), float(best[2])

    def courtyards(self, poly, holes, pts, zs, eave):
        """Inner yards seen by the lidar but drawn as solid roof in OSM: connected groups of low pixels
        (ground) inside the footprint that do not touch its edge. Returned as convex rings (local metres)."""
        if eave < 5 or len(pts) < 150:
            return []
        thr = max(2.5, 0.3 * eave)
        cells = {(p[4], p[5]): k for k, p in enumerate(pts)}
        low = {c for c, k in cells.items() if zs[k] < thr}
        seen, yards = set(), []
        for start in low:
            if start in seen:
                continue
            comp, stack, edge = [], [start], False
            seen.add(start)
            while stack:
                c = stack.pop()
                comp.append(c)
                for nb in ((c[0] + 1, c[1]), (c[0] - 1, c[1]), (c[0], c[1] + 1), (c[0], c[1] - 1)):
                    if nb not in cells:
                        edge = True                          # reaches the footprint edge: an open side, not a yard
                    elif nb in low and nb not in seen:
                        seen.add(nb)
                        stack.append(nb)
            if edge or len(comp) < 25 or len(comp) > 0.5 * len(pts):
                continue
            hull = convex_hull([(round(pts[cells[c]][0], 2), round(pts[cells[c]][1], 2)) for c in comp])
            if len(hull) < 3:
                continue
            cx, cz = sum(h[0] for h in hull) / len(hull), sum(h[1] for h in hull) / len(hull)
            ring = []
            for x, z in hull:                                 # grow by half a pixel: centres -> pixel edges
                d = math.hypot(x - cx, z - cz) or 1
                ring += [x + (x - cx) / d * 0.5, z + (z - cz) / d * 0.5]
            if all(point_in_ring(ring[i], ring[i + 1], poly) for i in range(0, len(ring), 2)) and \
                    not any(point_in_ring(ring[i], ring[i + 1], h) for h in holes for i in range(0, len(ring), 2)):
                yards.append(ring)
        return yards

    def refine_offset(self, pts, offset, reach=4):
        """Per-building correction on top of the tile shift: footprints that partly cover open ground in the
        lidar are moved (up to `reach` m) to where the most of them stands on something taller than 2 m."""
        r = self.dsm
        kx0, ky0 = self.to_k(0, 0)
        cells = [(p[4], p[5]) for p in pts]
        cover = lambda di, dj: sum(1 for i, j in cells if 0 <= i + di < r.w and 0 <= j + dj < r.h
                                   and r.v[(j + dj) * r.w + i + di] - self.dtm.v[(j + dj) * r.w + i + di] > 2.0)
        base = cover(0, 0)
        best = (base, 0, 0, 0)
        for dx in range(-reach, reach + 1):
            for dz in range(-reach, reach + 1):
                if not dx and not dz:
                    continue
                kx, ky = self.to_k(dx, dz)
                c = cover(round(kx - kx0), round(ky0 - ky))
                dist = abs(dx) + abs(dz)
                if c > best[0] or c == best[0] and dist < best[3]:
                    best = (c, dx, dz, dist)
        if best[0] < base + 0.05 * len(cells):
            return None
        return offset[0] + best[1], offset[1] + best[2]

    def fit(self, poly, holes, offset=(0.0, 0.0), refine=True):
        if refine:
            ring0 = [v + offset[i % 2] for i, v in enumerate(poly)]
            pts0 = self.pixels([ring0] + [[v + offset[i % 2] for i, v in enumerate(h)] for h in holes])
            if len(pts0) >= 20:
                cov = sum(1 for p in pts0 if p[2] - p[3] > 2.0) / len(pts0)
                if cov < 0.92:
                    better = self.refine_offset(pts0, offset)
                    if better:
                        return self.fit(poly, holes, better, refine=False)
        if offset != (0.0, 0.0):
            sh = lambda ring: [v + offset[i % 2] for i, v in enumerate(ring)]
            poly, holes = sh(poly), [sh(h) for h in holes]
        ground = [self.dtm.at(*self.to_k(x, z)) for x, z in zip(poly[0::2], poly[1::2])]
        ground = [g for g in ground if g is not None]
        if len(ground) < 3:
            return None
        g0 = sum(ground) / len(ground)
        pts = self.pixels([poly] + holes)
        if len(pts) < 6:
            return None
        zs = [p[2] - g0 for p in pts]
        e, _, flat_score = _fit(None, zs, True)
        if e < 1.6:                                         # nothing standing there in the scan (new or demolished)
            return None
        yards = self.courtyards(poly, holes, pts, zs, e)
        if yards:                                           # courtyards OSM does not map: cut them out of the footprint
            holes = holes + yards
            keep = [k for k, p in enumerate(pts) if not any(point_in_ring(p[0], p[1], h) for h in yards)]
            pts, zs = [pts[k] for k in keep], [zs[k] for k in keep]
            if len(pts) < 6:
                return None
            e, _, flat_score = _fit(None, zs, True)
        best = (FLAT, 0.0, e, 0.0, flat_score)
        if not holes and len(pts) >= 12:
            th = long_axis(poly)
            cands = [(GABLED, th), (GABLED, th + math.pi / 2), (HIPPED, th), (PYRAMIDAL, th),
                     (SKILLION, th), (SKILLION, th + math.pi), (SKILLION, th + math.pi / 2), (SKILLION, th - math.pi / 2)]
            for shape, ra in cands:
                cx, cz, hl, hw = frame_of(poly, ra)
                planes = roof_planes(shape, hl, hw)
                c, s = math.cos(ra), math.sin(ra)
                fs = []
                for x, z, *_ in pts:
                    u, v = (x - cx) * c + (z - cz) * s, -(x - cx) * s + (z - cz) * c
                    fs.append(min(a * u + b * v + k for a, b, k in planes))
                ee, rr, sc = _fit(fs, zs, False)
                if shape == SKILLION:
                    sc /= 0.8                                # one-sided roofs must win clearly (else half gables fit)
                if rr > 0.8 and sc < best[4]:
                    best = (shape, ra, ee, rr, sc)
        # courtyard blocks and footprints far from a rectangle: try the ring (skeleton) roof
        if len(pts) >= 12:
            _, _, hl, hw = frame_of(poly, long_axis(poly))
            fill = (ring_area(poly) - sum(ring_area(h) for h in holes)) / max(4 * hl * hw, 1e-6)
            if holes or fill < 0.8:
                rings = [poly] + holes
                ds = [boundary_distance(x, z, rings) for x, z, *_ in pts]
                dmax = sorted(ds)[int(len(ds) * 0.97)]
                for k in (0.7, 0.85, 1.0):
                    w = max(dmax * k, 1.5)
                    ee, rr, sc = _fit([min(1.0, d / w) for d in ds], zs, False)
                    if rr > 0.8 and sc < best[4]:
                        best = (SKELETON, w, ee, rr, sc)
        if best[0] != FLAT and best[4] > 0.8 * flat_score:   # a pitched model has to explain clearly more
            best = (FLAT, 0.0, e, 0.0, flat_score)
        shape, ra, ee, rr, _ = best
        ee = max(ee, 2.0)
        if ee + rr > 200:
            return None
        out = {'h': round(ee, 1), 'rs': shape}
        if yards:
            back = lambda ring: [round(v - offset[i % 2], 1) for i, v in enumerate(ring)]
            out['yd'] = [back(y) for y in yards]
        if shape == SKELETON:
            out['rh'], out['rw'] = round(rr, 1), round(ra, 1)
        elif shape != FLAT:
            out['rh'] = round(rr, 1)
            out['ra'] = round(math.atan2(math.sin(ra), math.cos(ra)), 3)
        return out



def apply(tiles, lls_dir, proj, half, log=print):
    """Replace guessed heights and roofs in the baked tiles with lidar measurements (in place)."""
    fitter = RoofFitter(lls_dir, proj, half, log)
    offsets = {}
    for k, t in tiles.items():
        offsets[k] = fitter.estimate_offset([b['p'] for b in t['b'] if 'ho' not in b])
    known = [o for o in offsets.values() if o]
    if known:
        med = (sorted(o[0] for o in known)[len(known) // 2], sorted(o[1] for o in known)[len(known) // 2])
    else:
        med = (0.0, 0.0)
    log(f'    OSM -> lidar shift per tile (m): median {med}, '
        + ', '.join(f'{k}:{o[0]:+.0f}/{o[1]:+.0f}' for k, o in offsets.items() if o))
    stats = [0] * len(SHAPE_NAMES) + [0]
    for k, t in tiles.items():
        off = offsets[k] or med
        for b in t['b']:
            r = fitter.fit(b['p'], b.get('ho', []), off)
            if r is None:
                stats[-1] += 1
                continue
            b.update(r)
            b.pop('rf', None)
            stats[r['rs']] += 1
    log('    lidar roofs: ' + ', '.join(f'{n} {c}' for n, c in zip(SHAPE_NAMES, stats)) + f', {stats[-1]} kept the OSM guess')


if __name__ == '__main__':
    import time
    t = time.time()
    r = Raster(sys.argv[1])
    print(r.w, r.h, r.res, r.x0, r.y0, r.nodata, f'{time.time() - t:.1f} s')
