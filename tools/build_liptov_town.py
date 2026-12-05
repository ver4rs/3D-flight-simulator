#!/usr/bin/env python3
"""
Build the flyable "game-style" town for demos/liptov_town.html: the whole area of the
DMP 1.0 lidar export (west Liptovský Mikuláš, Palúdzka, Liptovská Mara shore) with
buildings and trees measured from lidar, plus a coarse landscape ring around it.

The area is processed in 400 m tiles with the same analysis as the street sample
(tools/build_street_sample.py). Output in <out>:
  scene.json        buildings, trees and the layout of all files below
  ground.bin        float32 heights of the detailed area, 5 m grid nodes, row 0 = north
  ring.bin          float32 heights of the landscape ring, 50 m grid nodes, row 0 = north
  ortho/low.jpg     orthophoto of the whole detailed area (4096 px, ~0.9 m/px)
  ortho/t_I_J.jpg   orthophoto per tile (2048 px, ~0.2 m/px), I = column from west, J = row from north
  ortho/ring.jpg    orthophoto of the ring (4096 px, ~5 m/px)
Coordinates: local metres in ETRS89 / UTM 34N (x east, y north) from the area centre,
heights in metres above the lowest ground point of the detailed area.
"""
import argparse
import array
import json
import math
import os
import sys
import time
import urllib.parse
from concurrent.futures import ThreadPoolExecutor

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import fetch_liptov_data as liptov  # noqa: E402
import build_street_sample as street  # noqa: E402

TILE = 400            # m, side of one analysis / orthophoto tile
MARGIN = 50           # m of extra lidar around each tile, so buildings on the edge are whole
GROUND_STEP = 5       # m between ground mesh nodes in the detailed area
RING_STEP = 50        # m between ground mesh nodes in the landscape ring
TILE_PX = 2048        # orthophoto pixels per tile
PARALLEL = 4          # simultaneous downloads


def centroid(pts):
    return sum(p[0] for p in pts) / len(pts), sum(p[1] for p in pts) / len(pts)


def fetch_buildings(lat, lon, half):
    query = (f'[out:json][timeout:240];way["building"]'
             f'({lat - half * 1.1 / 111320},{lon - half * 1.1 / 72900},'
             f'{lat + half * 1.1 / 111320},{lon + half * 1.1 / 72900});out tags geom;')
    blob, _ = liptov.fetch(liptov.OVERPASS, data=urllib.parse.urlencode({'data': query}).encode(), timeout=300)
    return json.loads(blob)['elements']


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument('--lidar', default='data/liptov/lidar')
    ap.add_argument('--tiles', type=int, default=9, help='tiles per side of the detailed square')
    ap.add_argument('--ring', type=int, default=21600, help='side of the landscape ring in metres')
    ap.add_argument('--out', default='data/liptov/town')
    args = ap.parse_args()

    meta, dmp_data = street.load_dmp(args.lidar)
    lat = (meta['south'] + meta['north']) / 2
    lon = (meta['west'] + meta['east']) / 2
    ce, cn = (round(v) for v in liptov.ll_to_utm(lat, lon))
    size = args.tiles * TILE
    half = size / 2
    os.makedirs(os.path.join(args.out, 'ortho'), exist_ok=True)
    t0 = time.time()
    log = lambda msg: print(f'[{time.time() - t0:6.0f} s] {msg}', flush=True)
    log(f'area {size} m around {lat:.5f}, {lon:.5f} ({args.tiles}x{args.tiles} tiles)')

    # ------------------------------------------------ orthophotos (downloads run in the background)
    jobs = []
    pool = ThreadPoolExecutor(PARALLEL)

    def ortho_job(bbox, px, name):
        path = os.path.join(args.out, 'ortho', name)
        if os.path.exists(path) and os.path.getsize(path) > 50000:
            return
        jobs.append(pool.submit(liptov.fetch_ortho, bbox, px, path))

    rh = args.ring / 2
    ortho_job((ce - half, cn - half, ce + half, cn + half), 4096, 'low.jpg')
    ortho_job((ce - rh, cn - rh, ce + rh, cn + rh), 4096, 'ring.jpg')
    for J in range(args.tiles):
        for I in range(args.tiles):
            x0, y1 = -half + I * TILE, half - J * TILE
            ortho_job((ce + x0, cn + y1 - TILE, ce + x0 + TILE, cn + y1), TILE_PX, f't_{I}_{J}.jpg')

    # ------------------------------------------------ landscape ring (coarse DMR)
    log('landscape ring')
    rn = int(args.ring / RING_STEP) + 1                # nodes; fetched as cell centres of a slightly bigger square
    ring = street.fetch_dmr(ce, cn, rh + RING_STEP / 2, rn)

    # ------------------------------------------------ buildings from OpenStreetMap
    log('buildings (Overpass)')
    footprints = []
    for el in fetch_buildings(lat, lon, half):
        if 'geometry' not in el:
            continue
        pts = []
        for p in el['geometry']:
            e, n = liptov.ll_to_utm(p['lat'], p['lon'])
            pts.append((e - ce, n - cn))
        if len(pts) > 3 and pts[0] == pts[-1]:
            pts = pts[:-1]
        if len(pts) < 3 or not all(abs(x) < half and abs(y) < half for x, y in pts):
            continue
        footprints.append((pts, el.get('tags', {}).get('building', 'yes')))
    log(f'    {len(footprints)} footprints')

    # ------------------------------------------------ tiles: lidar analysis
    gn = int(size / GROUND_STEP) + 1
    ground = array.array('f', [0.0]) * (gn * gn)
    buildings, trees = [], []
    offset = None
    th = TILE / 2 + MARGIN                              # half side of a tile with its margin
    tile_n = int(2 * th)                                # 1 m cells
    for J in range(args.tiles):
        for I in range(args.tiles):
            tx, ty = -half + (I + 0.5) * TILE, half - (J + 0.5) * TILE   # tile centre, local
            dmr = street.fetch_dmr(ce + tx, cn + ty, th, tile_n)
            if offset is None:
                # sea level (DMP) -> ellipsoid (DMR), calibrated once on open ground (see build_street_sample)
                probe = street.dmp_local_grid(meta, dmp_data, ce + tx, cn + ty, th, 50, 0.0)
                diffs = sorted(dmr.at(-th + (i + 0.5) * 2 * th / 50, th - (j + 0.5) * 2 * th / 50) - probe.data[j * 50 + i]
                               for j in range(50) for i in range(50) if probe.data[j * 50 + i] == probe.data[j * 50 + i])
                offset = diffs[int(len(diffs) * 0.75)] if diffs else 42.75
                log(f'    geoid offset {offset:.2f} m')
            dmp = street.dmp_local_grid(meta, dmp_data, ce + tx, cn + ty, th, tile_n, offset)

            # ground nodes inside this tile (edges shared with the neighbours are simply written twice)
            k0, k1 = int(round(I * TILE / GROUND_STEP)), int(round((I + 1) * TILE / GROUND_STEP))
            m0, m1 = int(round(J * TILE / GROUND_STEP)), int(round((J + 1) * TILE / GROUND_STEP))
            for j in range(m0, m1 + 1):
                for i in range(k0, k1 + 1):
                    ground[j * gn + i] = dmr.at(-half + i * GROUND_STEP - tx, half - j * GROUND_STEP - ty)

            # buildings whose centre lies in this tile, and every footprint near it (blocks tree detection)
            near, mine = [], []
            for pts, kind in footprints:
                local = [(x - tx, y - ty) for x, y in pts]
                if all(abs(x) > th or abs(y) > th for x, y in local):
                    continue
                near.append({'pts': local})
                cx, cy = centroid(local)
                if abs(cx) <= TILE / 2 and abs(cy) <= TILE / 2 and all(abs(x) < th - 1 and abs(y) < th - 1 for x, y in local):
                    mine.append((local, kind))
            for local, kind in mine:
                info = street.analyse_building(local, dmr, dmp)
                if not info:
                    continue
                info['pts'] = [(x + tx, y + ty) for x, y in local]
                if 'rect' in info:
                    r = info['rect']
                    info['rect'] = [r[0] + tx, r[1] + ty, r[2], r[3], r[4]]
                info['kind'] = kind
                buildings.append(info)
            for x, y, g, h, r in street.find_trees(dmr, dmp, near, th, tile_n):
                if abs(x) <= TILE / 2 and abs(y) <= TILE / 2:
                    trees.append([x + tx, y + ty, g, h, r])
            log(f'tile {J * args.tiles + I + 1}/{args.tiles ** 2}: {len(mine)} buildings, {len(trees)} trees so far')

    for job in jobs:
        job.result()                                    # raises if a download failed
    pool.shutdown()
    log('orthophotos done')

    # ------------------------------------------------ write
    zero = min(ground)
    for k in range(len(ground)):
        ground[k] -= zero
    ring_nodes = array.array('f', (v - zero for v in ring.data))
    for name, arr in (('ground.bin', ground), ('ring.bin', ring_nodes)):
        if sys.byteorder == 'big':
            arr.byteswap()
        with open(os.path.join(args.out, name), 'wb') as f:
            arr.tofile(f)

    shapes = {}
    for b in buildings:
        shapes[b['roof']] = shapes.get(b['roof'], 0) + 1
    r1 = lambda v: round(v, 1)
    r2 = lambda v: round(v - zero, 2)
    scene = {
        'attribution': street.ATTRIBUTION,
        'center': {'lat': lat, 'lon': lon, 'east': ce, 'north': cn},
        'size': size, 'tile': TILE, 'tiles': args.tiles,
        'zero': round(zero, 2), 'geoid': round(offset, 2),
        'ground': {'file': 'ground.bin', 'n': gn, 'step': GROUND_STEP},
        'ring': {'file': 'ring.bin', 'n': rn, 'step': RING_STEP, 'size': args.ring},
        'ortho': {'low': 'ortho/low.jpg', 'ring': 'ortho/ring.jpg', 'tile': 'ortho/t_{I}_{J}.jpg'},
        'buildings': [{
            'pts': [[r1(x), r1(y)] for x, y in b['pts']],
            'base': r2(b['base']), 'eave': r2(b['eave']), 'ridge': r2(b['ridge']), 'roof': b['roof'],
            'rect': [r1(b['rect'][0]), r1(b['rect'][1]), r1(b['rect'][2]), r1(b['rect'][3]), round(b['rect'][4], 4)]
            if 'rect' in b else None,
            'kind': b['kind'],
        } for b in buildings],
        'trees': [[r1(t[0]), r1(t[1]), r2(t[2]), t[3], t[4]] for t in trees],
    }
    with open(os.path.join(args.out, 'scene.json'), 'w') as f:
        json.dump(scene, f, separators=(',', ':'))
    log(f'{len(buildings)} buildings {shapes}, {len(trees)} trees, '
        f'scene.json {os.path.getsize(os.path.join(args.out, "scene.json")) / 1e6:.1f} MB')


if __name__ == '__main__':
    main()
