#!/usr/bin/env python3
"""
Fetch & process Italy's Dolomites Sella Ronda Four-Pass Loop (SS243 / SS244 / SR48 / SS242)
from OpenStreetMap (OSRM driving route) + Copernicus/SRTM DEM elevation (Open-Meteo Elevation API)
into src/core/sellaronda.ts for Thumb GT's Endless Highway Mode.

Usage:
  python3 tools/sellaronda.py fetch   # Fetch OSRM GeoJSON & Open-Meteo DEM into .tmp/
  python3 tools/sellaronda.py build   # Process local .tmp/ JSON -> src/core/sellaronda.ts
"""
import json
import math
import os
import sys
import time
import urllib.request

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
TMP_DIR = os.path.join(ROOT, '.tmp')
RAW_ROUTE_PATH = os.path.join(TMP_DIR, 'sellaronda_raw.json')
RAW_ELEV_PATH = os.path.join(TMP_DIR, 'sellaronda_elev.json')
OUT_TS_PATH = os.path.join(ROOT, 'src', 'core', 'sellaronda.ts')

# Closed 4-pass Sella Ronda loop waypoints (lon, lat):
# Plan de Gralba -> Passo Gardena -> Corvara -> Passo Campolongo -> Arabba -> Passo Pordoi -> Passo Sella -> Plan de Gralba
WAYPOINTS = [
    (11.7713, 46.5336, '普兰德格拉尔巴 (Plan de Gralba)'),
    (11.8094, 46.5500, '加尔代纳垭口 (Passo Gardena)'),
    (11.8743, 46.5526, '科尔瓦拉 (Corvara in Badia)'),
    (11.8742, 46.5200, '坎波隆戈垭口 (Passo Campolongo)'),
    (11.8738, 46.4972, '阿拉巴 (Arabba)'),
    (11.8361, 46.4847, '波尔多伊垭口 (Passo Pordoi)'),
    (11.7628, 46.5086, '塞拉垭口 (Passo Sella)'),
    (11.7713, 46.5336, None),
]

HEADERS = {
    'User-Agent': 'ThumbGT-RallyStageBuilder/1.0 (+https://github.com/thumb-gt)',
    'Accept': 'application/json',
}


def http_get_json(url: str) -> dict:
    req = urllib.request.Request(url, headers=HEADERS)
    with urllib.request.urlopen(req, timeout=30) as resp:
        return json.loads(resp.read().decode('utf-8'))


def cmd_fetch() -> None:
    os.makedirs(TMP_DIR, exist_ok=True)
    coords_str = ';'.join(f'{lon:.6f},{lat:.6f}' for lon, lat, _ in WAYPOINTS)
    osrm_url = (
        f'https://router.project-osrm.org/route/v1/driving/{coords_str}'
        '?overview=full&geometries=geojson&steps=false'
    )
    print('Fetching Sella Ronda road geometry from OSRM...')
    route_data = http_get_json(osrm_url)
    if route_data.get('code') != 'Ok' or not route_data.get('routes'):
        raise RuntimeError(f'OSRM failed: {route_data}')
    route = route_data['routes'][0]
    coords = route['geometry']['coordinates']  # [[lon, lat], ...]
    print(f'OSRM route fetched: {len(coords)} raw points, {route["distance"] / 1000:.2f} km')
    with open(RAW_ROUTE_PATH, 'w', encoding='utf-8') as f:
        json.dump({'distance_m': route['distance'], 'coordinates': coords}, f)

    # Subsample evenly by index/count (~440 pts) for Open-Meteo Elevation API
    target_n = 440
    step = max(1, len(coords) / target_n)
    idxs = sorted(set(min(len(coords) - 1, int(round(k * step))) for k in range(target_n)))
    if idxs[-1] != len(coords) - 1:
        idxs.append(len(coords) - 1)
    sample_pts = [(coords[i][1], coords[i][0], i) for i in idxs]

    elevations = []
    batch_size = 85
    print(f'Fetching DEM elevations for {len(sample_pts)} points in batches of {batch_size}...')
    for b in range(0, len(sample_pts), batch_size):
        chunk = sample_pts[b : b + batch_size]
        lats = ','.join(f'{lat:.6f}' for lat, _, _ in chunk)
        lons = ','.join(f'{lon:.6f}' for _, lon, _ in chunk)
        elev_url = f'https://api.open-meteo.com/v1/elevation?latitude={lats}&longitude={lons}'
        res = http_get_json(elev_url)
        vals = res.get('elevation')
        if not vals or len(vals) != len(chunk):
            raise RuntimeError(f'Elevation batch {b} failed: {res}')
        for (_, _, raw_idx), el in zip(chunk, vals):
            elevations.append([raw_idx, float(el)])
        print(f'  batch {b // batch_size + 1}: min={min(vals):.1f}m max={max(vals):.1f}m')
        time.sleep(0.25)

    with open(RAW_ELEV_PATH, 'w', encoding='utf-8') as f:
        json.dump({'elevations': elevations}, f)
    print(f'Saved {RAW_ROUTE_PATH} and {RAW_ELEV_PATH}')


def cmd_build() -> None:
    import numpy as np

    if not os.path.exists(RAW_ROUTE_PATH) or not os.path.exists(RAW_ELEV_PATH):
        raise FileNotFoundError('Run `python3 tools/sellaronda.py fetch` first.')

    with open(RAW_ROUTE_PATH, 'r', encoding='utf-8') as f:
        raw_route = json.load(f)
    with open(RAW_ELEV_PATH, 'r', encoding='utf-8') as f:
        raw_elev = json.load(f)

    raw_coords = np.array(raw_route['coordinates'], dtype=np.float64)  # [lon, lat]
    elev_pairs = np.array(raw_elev['elevations'], dtype=np.float64)    # [raw_idx, elev]

    # Map elevation onto every raw coordinate by raw index
    raw_idx_arr = np.arange(len(raw_coords), dtype=np.float64)
    raw_elev_all = np.interp(raw_idx_arr, elev_pairs[:, 0], elev_pairs[:, 1])

    # Drop duplicate closing endpoint if close
    if np.linalg.norm(raw_coords[0] - raw_coords[-1]) < 1e-4:
        raw_coords = raw_coords[:-1]
        raw_elev_all = raw_elev_all[:-1]

    lat0 = float(np.mean(raw_coords[:, 1]))
    lon_m = math.cos(math.radians(lat0)) * 111320.0
    lat_m = 111132.0

    def ll_to_xz(ll: np.ndarray) -> np.ndarray:
        return np.stack([(ll[:, 0] - np.mean(raw_coords[:, 0])) * lon_m, (ll[:, 1] - lat0) * lat_m], axis=1)

    xz0 = ll_to_xz(raw_coords)
    # Trim any out-and-back approach spur where the route starts and ends on the same road
    n_raw = len(xz0)
    trim_lo, trim_hi = 0, n_raw
    for i_t in range(min(300, n_raw // 4)):
        d_tail = np.linalg.norm(xz0[n_raw - min(300, n_raw // 4):] - xz0[i_t], axis=1)
        if float(np.min(d_tail)) < 8.0:
            trim_lo = i_t
            trim_hi = (n_raw - min(300, n_raw // 4)) + int(np.argmin(d_tail))
    if trim_lo > 0 and trim_hi - trim_lo > n_raw // 2:
        raw_coords = raw_coords[trim_lo:trim_hi]
        xz0 = xz0[trim_lo:trim_hi]
        raw_elev_all = raw_elev_all[trim_lo:trim_hi]
        print(f'Trimmed out-and-back spur: indices [{trim_lo}..{trim_hi}] -> {len(raw_coords)} pts', flush=True)

    # Strip any tiny local U-turn vertex spur
    keep = np.ones(len(xz0), dtype=bool)
    for _pass in range(4):
        idx_list = np.flatnonzero(keep)
        m = len(idx_list)
        changed = False
        for k in range(m):
            ip = idx_list[(k - 1) % m]
            ic = idx_list[k]
            inext = idx_list[(k + 1) % m]
            v1 = xz0[ic] - xz0[ip]
            v2 = xz0[inext] - xz0[ic]
            l1 = float(np.linalg.norm(v1))
            l2 = float(np.linalg.norm(v2))
            if l1 < 1e-3 or l2 < 1e-3:
                keep[ic] = False
                changed = True
                continue
            cos_a = float(np.dot(v1, v2) / (l1 * l2))
            if cos_a < -0.92 and min(l1, l2) < 90.0:
                keep[ic] = False
                changed = True
        if not changed:
            break

    coords_clean = raw_coords[keep]
    xz_clean = xz0[keep]
    elev_clean = raw_elev_all[keep]
    print(f'Cleaned route points: {len(coords_clean)}', flush=True)

    # Compute raw arc length & scale horizontally to target ~19.5 km
    diffs = np.diff(np.vstack([xz_clean, xz_clean[:1]]), axis=0)
    raw_seg_lens = np.linalg.norm(diffs, axis=1)
    raw_len_m = float(np.sum(raw_seg_lens))
    target_len_m = 19500.0
    h_scale = target_len_m / raw_len_m
    print(f'Raw loop length: {raw_len_m / 1000:.2f} km -> h_scale={h_scale:.4f} (target {target_len_m / 1000:.1f} km)', flush=True)

    xz_scaled = xz_clean * h_scale

    # Shift index 0 to start straight near Plan de Gralba and rotate so start tangent points along +Z
    # Rotate clockwise/counter-clockwise around origin so tangent[0] aligns with (0, +1)
    def resample_3d(pts_xz: np.ndarray, elev: np.ndarray, ll: np.ndarray, step: float = 5.0):
        n = len(pts_xz)
        q_xz = np.vstack([pts_xz, pts_xz[:1]])
        q_el = np.r_[elev, elev[:1]]
        q_ll = np.vstack([ll, ll[:1]])
        d = np.r_[0.0, np.cumsum(np.linalg.norm(np.diff(q_xz, axis=0), axis=1))]
        L = float(d[-1])
        cnt = int(round(L / step))
        s = np.arange(cnt) * (L / cnt)
        out_xz = np.stack([np.interp(s, d, q_xz[:, 0]), np.interp(s, d, q_xz[:, 1])], axis=1)
        out_el = np.interp(s, d, q_el)
        out_ll = np.stack([np.interp(s, d, q_ll[:, 0]), np.interp(s, d, q_ll[:, 1])], axis=1)
        return out_xz, out_el, out_ll, L

    def gaussian_smooth_loop(arr: np.ndarray, sigma_pts: float) -> np.ndarray:
        rad = int(sigma_pts * 3) + 1
        w = np.exp(-0.5 * (np.arange(-rad, rad + 1) / sigma_pts) ** 2)
        w /= w.sum()
        out = np.zeros_like(arr)
        for j, wj in zip(range(-rad, rad + 1), w):
            out += wj * np.roll(arr, -j, axis=0)
        return out

    def kappa(p: np.ndarray, w: int = 2) -> np.ndarray:
        t = np.roll(p, -w, axis=0) - np.roll(p, w, axis=0)
        h = np.arctan2(t[:, 0], t[:, 1])
        dh = np.roll(h, -w) - np.roll(h, w)
        dh = (dh + math.pi) % (2 * math.pi) - math.pi
        seg = np.linalg.norm(t, axis=1)
        return dh / np.maximum(seg, 1e-6)

    p, el_m, ll_m, L = resample_3d(xz_scaled, elev_clean, coords_clean, step=4.0)
    p = gaussian_smooth_loop(p, 2.0)

    # Smooth curvature flow (Rmin = 24m) interleaved with non-adjacent separation repulsion
    # Step = 4.0 m -> 92 m arc window = 23 samples; 34 m euclid separation keeps parallel switchbacks cleanly apart
    rmin = 24.0
    min_gap_target = 34.0
    arc_excl = 23
    print('Running curvature flow + non-adjacent switchback separation...', flush=True)

    def non_adjacent_repel(pts: np.ndarray, do_repel: bool = True):
        n = len(pts)
        cell = max(min_gap_target, 36.0)
        gx = np.floor(pts[:, 0] / cell).astype(np.int32)
        gz = np.floor(pts[:, 1] / cell).astype(np.int32)
        buckets = {}
        for idx_p in range(n):
            key = (int(gx[idx_p]), int(gz[idx_p]))
            buckets.setdefault(key, []).append(idx_p)
        repel = np.zeros_like(pts) if do_repel else None
        min_gap_now = 1e9
        t2 = min_gap_target ** 2
        for idx_p in range(n):
            cx, cz = int(gx[idx_p]), int(gz[idx_p])
            px, pz = float(pts[idx_p, 0]), float(pts[idx_p, 1])
            for ox in (-1, 0, 1):
                for oz in (-1, 0, 1):
                    cand = buckets.get((cx + ox, cz + oz))
                    if not cand:
                        continue
                    for j in cand:
                        ad = abs(j - idx_p)
                        if ad > n - ad:
                            ad = n - ad
                        if ad <= arc_excl:
                            continue
                        dx = px - float(pts[j, 0])
                        dz = pz - float(pts[j, 1])
                        d2 = dx * dx + dz * dz
                        if d2 < min_gap_now:
                            min_gap_now = d2
                        if do_repel and d2 < t2:
                            dist = math.sqrt(max(d2, 1e-6))
                            push = (min_gap_target - dist) / dist
                            repel[idx_p, 0] += dx * push * 0.14
                            repel[idx_p, 1] += dz * push * 0.14
        return math.sqrt(min_gap_now), repel

    for it in range(1200):
        k = kappa(p, w=2)
        tight = (np.abs(k) > 1.0 / rmin).astype(np.float64)
        n_tight = int(tight.sum())
        if n_tight > 0:
            m = np.clip(gaussian_smooth_loop(tight[:, None], 2.5) * 3.5, 0.0, 1.0)
            lap = 0.5 * (np.roll(p, 1, axis=0) + np.roll(p, -1, axis=0)) - p
            p = p + 0.42 * m * lap

        if it % 8 == 0:
            min_gap_now, repel = non_adjacent_repel(p, True)
            if np.any(repel != 0):
                p += gaussian_smooth_loop(repel, 2.5)
            if it % 120 == 0:
                print(f'  iter {it:4d}: n_tight={n_tight}, min_gap={min_gap_now:.1f}m', flush=True)
            if n_tight == 0 and min_gap_now >= 31.5:
                print(f'  converged at iter {it}: n_tight={n_tight}, min_gap={min_gap_now:.1f}m', flush=True)
                break
        if it % 80 == 79:
            p, el_m, ll_m, L = resample_3d(p, el_m, ll_m, step=4.0)
            # Keep total loop length in the 18-21 km range instead of shrinking inward
            if L < 18500.0:
                s_fix = 19500.0 / L
                center_p = np.mean(p, axis=0)
                p = center_p + (p - center_p) * s_fix
                L = 19500.0

    p, el_m, ll_m, L = resample_3d(p, el_m, ll_m, step=4.0)
    if L < 18000.0 or L > 21000.0:
        s_fix = 19500.0 / L
        center_p = np.mean(p, axis=0)
        p = center_p + (p - center_p) * s_fix
        p, el_m, ll_m, L = resample_3d(p, el_m, ll_m, step=4.0)
    p = gaussian_smooth_loop(p, 1.2)

    # Recenter to centroid and align start straight (lowest local curvature near index 0) along +Z
    k_final = kappa(p, w=3)
    # Find straightest point within +/- 40 samples of start (Plan de Gralba)
    best_s_idx = 0
    best_k = 1e9
    for idx in range(-35, 36):
        ii = idx % len(p)
        local_k = float(np.max(np.abs(np.roll(k_final, -ii)[:6])))
        if local_k < best_k:
            best_k = local_k
            best_s_idx = ii

    p = np.roll(p, -best_s_idx, axis=0)
    el_m = np.roll(el_m, -best_s_idx, axis=0)
    ll_m = np.roll(ll_m, -best_s_idx, axis=0)

    # Rotate XZ so tangent at 0 points along (0, +1) -> heading 0 (+Z)
    t0 = p[3] - p[-3]
    ang = math.atan2(t0[0], t0[1])  # angle from +Z toward +X
    c_rot, s_rot = math.cos(ang), math.sin(ang)
    # Rotate by -ang so (sin(ang), cos(ang)) -> (0, 1): x' = x*cos - z*sin, z' = x*sin + z*cos ... wait:
    # Let (tx, tz) = (sin(a), cos(a)). x' = x*cos(a) - z*sin(a) -> 0; z' = x*sin(a) + z*cos(a) -> 1.
    rx = p[:, 0] * c_rot - p[:, 1] * s_rot
    rz = p[:, 0] * s_rot + p[:, 1] * c_rot
    p = np.stack([rx, rz], axis=1)
    p -= np.mean(p, axis=0)

    # Process elevation: scale by 0.24, smooth, enforce |dy/ds| <= 0.072 with clean periodic closure
    el_smooth = gaussian_smooth_loop(el_m, 4.0)  # sigma = 16m
    y_raw = (el_smooth - el_smooth[0]) * 0.24
    # Recompute exact horizontal step ds
    seg_h = np.linalg.norm(np.diff(np.vstack([p, p[:1]]), axis=0), axis=1)
    dy = np.diff(np.r_[y_raw, y_raw[0]])
    max_grade = 0.070
    dy_clamped = np.clip(dy, -max_grade * seg_h, max_grade * seg_h)
    # Remove any tiny residual sum proportionally to arc length so y closes to 0
    resid = float(np.sum(dy_clamped))
    dy_clamped -= resid * (seg_h / np.sum(seg_h))
    y_game = np.r_[0.0, np.cumsum(dy_clamped[:-1])]
    y_game = gaussian_smooth_loop(y_game, 2.0)
    y_game -= y_game[0]

    # Locate the 7 real-world landmarks along the loop by GPS distance
    landmark_defs = [
        (11.7713, 46.5336, '普兰德格拉尔巴 (Plan de Gralba)'),
        (11.8094, 46.5500, '加尔代纳垭口 (Passo Gardena)'),
        (11.8743, 46.5526, '科尔瓦拉 (Corvara)'),
        (11.8742, 46.5200, '坎波隆戈垭口 (Passo Campolongo)'),
        (11.8738, 46.4972, '阿拉巴 (Arabba)'),
        (11.8361, 46.4847, '波尔多伊垭口 (Passo Pordoi)'),
        (11.7628, 46.5086, '塞拉垭口 (Passo Sella)'),
    ]
    lm_fine = []
    for lon_l, lat_l, lname in landmark_defs:
        d2 = ((ll_m[:, 0] - lon_l) * lon_m) ** 2 + ((ll_m[:, 1] - lat_l) * lat_m) ** 2
        idx_l = int(np.argmin(d2))
        lm_fine.append((idx_l, lname, int(round(el_m[idx_l]))))

    # Map fine indices to progress order for clean 4-biome segmentation:
    # forest=0, cliff=1, meadow=2, snow=3
    # Route progression from Plan de Gralba (0) -> Gardena -> Corvara -> Campolongo -> Arabba -> Pordoi -> Sella -> Plan de Gralba
    n_fine = len(p)
    i_gardena = lm_fine[1][0]
    i_corvara = lm_fine[2][0]
    i_campolongo = lm_fine[3][0]
    i_arabba = lm_fine[4][0]
    i_pordoi = lm_fine[5][0]
    i_sella = lm_fine[6][0]

    # Define smooth biome anchors around the loop
    # 0 -> halfway to Gardena: forest (0)
    # climb to Gardena & upper descent toward Colfosco: cliff (1)
    # Corvara -> Campolongo -> Arabba valley: meadow (2)
    # Arabba -> Pordoi -> Sella high pass zone (elev >= 1950 or between Pordoi-40% and Sella+25%): snow (3)
    # final descent back into Plan de Gralba pines: forest (0)
    b_cliff_start = int(0.42 * i_gardena)
    b_meadow_start = int(i_gardena + 0.55 * ((i_corvara - i_gardena) % n_fine))
    b_snow_start = int(i_arabba + 0.35 * ((i_pordoi - i_arabba) % n_fine))
    b_forest_end = int(i_sella + 0.42 * ((n_fine - i_sella) % n_fine))

    biomes_fine = np.zeros(n_fine, dtype=int)
    for i in range(n_fine):
        if i < b_cliff_start:
            biomes_fine[i] = 0  # forest
        elif i < b_meadow_start:
            biomes_fine[i] = 1  # cliff
        elif i < b_snow_start:
            biomes_fine[i] = 2  # meadow
        elif i < b_forest_end:
            biomes_fine[i] = 3  # snow
        else:
            biomes_fine[i] = 0  # forest

    # Adaptive control point sampling: tighter in curves, sparser on straights -> target ~380-450 CPs
    k_final = kappa(p, w=3)
    cp_indices = [0]
    i = 0
    while True:
        R = 1.0 / max(abs(float(k_final[i])), 1e-4)
        # step in meters: ~16m in sharp bends, up to 52m on long sweeps
        step_m = max(16.0, min(52.0, 0.45 * R))
        step_i = max(4, int(round(step_m / 4.0)))
        if i + step_i >= n_fine - 5:
            break
        i += step_i
        cp_indices.append(i)

    # Ensure every landmark snaps nicely to nearest CP
    lm_out = []
    for idx_l, lname, el_real in lm_fine:
        best_cp = min(range(len(cp_indices)), key=lambda c: min(abs(cp_indices[c] - idx_l), n_fine - abs(cp_indices[c] - idx_l)))
        lm_out.append({
            'cp': best_cp,
            'name': lname,
            'elevM': el_real,
            'biome': int(biomes_fine[cp_indices[best_cp]]),
        })

    # Roadside tags (sideL, sideR) driven by curvature (outer edge has rail/open valley, inner slope has cliff/trees) & biome
    BIOME_NAMES = ['forest', 'cliff', 'meadow', 'snow']
    points_out = []
    corners_out = []
    for cp_i, fi in enumerate(cp_indices):
        kv = float(k_final[fi])
        b_idx = int(biomes_fine[fi])
        b_name = BIOME_NAMES[b_idx]
        # +k = left turn -> left is inside (mountain), right is outside (valley)
        if b_name == 'cliff':
            if kv > 1 / 140:
                sL, sR = 'cliff', 'rail'
            elif kv < -1 / 140:
                sL, sR = 'rail', 'cliff'
            else:
                sL, sR = 'cliff', 'open'
        elif b_name == 'meadow':
            if abs(kv) > 1 / 95:
                sL, sR = ('trees', 'rail') if kv > 0 else ('rail', 'trees')
            else:
                sL, sR = ('open', 'trees') if (cp_i // 4) % 2 == 0 else ('trees', 'open')
        elif b_name == 'snow':
            if abs(kv) > 1 / 95:
                sL, sR = ('cliff', 'rail') if kv > 0 else ('rail', 'cliff')
            else:
                sL, sR = 'trees', 'trees'
        else:  # forest
            if abs(kv) > 1 / 90:
                sL, sR = ('trees', 'rail') if kv > 0 else ('rail', 'trees')
            else:
                sL, sR = 'trees', 'trees'
        points_out.append([
            round(float(p[fi, 0]), 2),
            round(float(y_game[fi]), 2),
            round(float(p[fi, 1]), 2),
            sL,
            sR,
            b_name,
        ])

    # Identify significant corner CPs
    ak = np.abs(k_final)
    for cp_i, fi in enumerate(cp_indices):
        fi_p = cp_indices[(cp_i - 1) % len(cp_indices)]
        fi_n = cp_indices[(cp_i + 1) % len(cp_indices)]
        if ak[fi] > 1 / 85 and ak[fi] >= ak[fi_p] and ak[fi] > ak[fi_n]:
            if not corners_out or cp_i - corners_out[-1] > 2:
                corners_out.append(cp_i)

    # Verification metrics
    final_len = float(np.sum(np.linalg.norm(np.diff(np.vstack([p, p[:1]]), axis=0), axis=1)))
    rmin_actual = 1.0 / max(float(np.max(ak)), 1e-6)
    max_grade_actual = float(np.max(np.abs(np.diff(np.r_[y_game, y_game[0]])) / seg_h))

    # Exact final non-adjacent gap verification
    n = len(p)
    idx_a = np.arange(n)
    min_gap_final = 1e9
    for s0 in range(0, n, 256):
        s1 = min(n, s0 + 256)
        d = p[s0:s1, None, :] - p[None, :, :]
        d2 = d[:, :, 0] ** 2 + d[:, :, 1] ** 2
        ad = np.abs(idx_a[s0:s1, None] - idx_a[None, :])
        ad = np.minimum(ad, n - ad)
        d2[ad <= arc_excl] = 1e12
        g = float(np.sqrt(np.min(d2)))
        if g < min_gap_final:
            min_gap_final = g

    m_cp = len(points_out)
    payload = {
        'length': round(final_len),
        'realLengthKm': round(raw_len_m / 1000.0, 2),
        'minElevM': round(float(np.min(elev_clean))),
        'maxElevM': round(float(np.max(elev_clean))),
        'points': points_out,
        'landmarks': lm_out,
        'corners': corners_out,
        'sectors': [m_cp // 3, (2 * m_cp) // 3],
    }

    ts_src = (
        '/**\n'
        ' * Real-world Sella Ronda Four-Pass Dolomites Highway Loop (SS242/SS243/SS244/SR48).\n'
        ' * GENERATED by tools/sellaronda.py from OpenStreetMap (OSRM) + Copernicus/SRTM DEM (Open-Meteo).\n'
        ' * Do not edit by hand.\n'
        ' *\n'
        ' * Each point: [x, y, z, sideL, sideR, biome].\n'
        ' */\n'
        "import type { HighwayBiome } from './types';\n\n"
        'export interface SellaRondaData {\n'
        '  length: number;\n'
        '  realLengthKm: number;\n'
        '  minElevM: number;\n'
        '  maxElevM: number;\n'
        '  points: [number, number, number, string, string, HighwayBiome][];\n'
        '  landmarks: { cp: number; name: string; elevM: number; biome: number }[];\n'
        '  corners: number[];\n'
        '  sectors: [number, number];\n'
        '}\n\n'
        'export const SELLA_RONDA_DATA: SellaRondaData = '
        + json.dumps(payload, ensure_ascii=False, separators=(',', ':'))
        + ';\n'
    )

    with open(OUT_TS_PATH, 'w', encoding='utf-8') as f:
        f.write(ts_src)

    print('\n=== SELLA RONDA BUILD REPORT ===')
    print(f'Raw GPS loop length : {raw_len_m / 1000:.2f} km')
    print(f'Game loop length    : {final_len:.0f} m ({final_len / 1000:.2f} km)')
    print(f'Real DEM elevation  : {payload["minElevM"]} m .. {payload["maxElevM"]} m')
    print(f'Game Y elevation    : {float(np.min(y_game)):.1f} m .. {float(np.max(y_game)):.1f} m')
    print(f'Min corner radius   : {rmin_actual:.1f} m')
    print(f'Min non-adj gap     : {min_gap_final:.1f} m')
    print(f'Max road grade      : {max_grade_actual * 100:.2f}%')
    print(f'Control points      : {m_cp} ({len(corners_out)} corners)')
    print('Landmarks:')
    for lm in lm_out:
        print(f'  CP {lm["cp"]:3d} ({BIOME_NAMES[lm["biome"]]:6s}): {lm["name"]} · {lm["elevM"]}m')
    print(f'Written: {OUT_TS_PATH}')


if __name__ == '__main__':
    cmd = sys.argv[1] if len(sys.argv) > 1 else ''
    if cmd == 'fetch':
        cmd_fetch()
    elif cmd == 'build':
        cmd_build()
    else:
        print('Usage: python3 tools/sellaronda.py [fetch|build]')
        sys.exit(1)
