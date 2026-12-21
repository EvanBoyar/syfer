#!/usr/bin/env python3
"""Build Syfer's offline data snapshot.

Downloads every NYC restaurant inspection record, the centre point of each
restaurant's tax lot (so map pins sit on the building, not the street), and
OpenStreetMap's vegan tags, and writes compact files the app ships with:

  data/restaurants.json   one row per restaurant: current grade, location, flags
  data/dict.json          shared text: violation wording, inspection types, actions
  data/d/NN.json          full inspection history, split into 64 files by restaurant id
  data/transit.json       subway lines and stations for the map's transit overlay

Run from the project root:   python3 tools/build_data.py
Only the Python standard library is needed. The app also updates itself from the
city's live data, so this snapshot is the starting point, not the only source.
"""
import unicodedata
import math
import csv, io, json, math, os, re, sys, time, urllib.parse, urllib.request
from concurrent.futures import ThreadPoolExecutor

OUT = os.path.join(os.path.dirname(__file__), '..', 'app', 'src', 'main', 'assets', 'www', 'data')
CITY = 'https://data.cityofnewyork.us/resource/'
INSPECTIONS, TAX_LOTS, ADDRESS_POINTS = '43nn-pn8j', '64uk-42ks', 'uf93-f8nk'
STATE = 'https://data.ny.gov/resource/'
SUBWAY_LINES, SUBWAY_STATIONS = 's692-irgq', '39hk-dx4f'  # published by the MTA
GEOSEARCH = 'https://geosearch.planninglabs.nyc/v2/search'
OVERPASS = ['https://overpass.openstreetmap.fr/api/interpreter', 'https://overpass-api.de/api/interpreter',
            'https://overpass.kumi.systems/api/interpreter']
SHARDS = 64
UA = {'User-Agent': 'Syfer-data-build/2.0'}

def get(url, data=None, timeout=180, tries=4):
    for attempt in range(tries):
        try:
            req = urllib.request.Request(url, data=data, headers=UA)
            with urllib.request.urlopen(req, timeout=timeout) as r:
                return r.read()
        except Exception as e:  # noqa: BLE001 - retry anything transient
            if attempt == tries - 1: raise
            time.sleep(3 * (attempt + 1))

def soql(dataset, fmt='json', host=CITY, **params):
    return get(host + dataset + '.' + fmt + '?' + urllib.parse.urlencode({'$' + k: v for k, v in params.items()}))

# ------------------------------------------------------------- inspections
COLS = ('camis,dba,boro,building,street,zipcode,phone,cuisine_description,inspection_date,action,violation_code,'
        'violation_description,critical_flag,score,grade,inspection_type,latitude,longitude,bbl,record_date')

def download_inspections():
    rows, offset = [], 0
    while True:
        text = soql(INSPECTIONS, 'csv', select=COLS, order='camis,inspection_date DESC,:id', limit=50000, offset=offset).decode('utf-8')
        page = list(csv.DictReader(io.StringIO(text)))
        rows += page
        print('  inspections: %d rows' % len(rows), flush=True)
        if len(page) < 50000: return rows
        offset += 50000

def is_closure(action): return bool(re.search(r'closed by dohmh|re-closed', action or '', re.I))

# ------------------------------------------------------------ name matching
STOP = {'THE', 'AND', 'OF', 'NYC', 'NY', 'INC', 'LLC', 'CORP', 'RESTAURANT', 'NEW', 'YORK'}
def tokens(s):
    s = re.sub(r"['’`]", '', (s or '').upper())
    s = re.sub(r'([A-Z])(\d)', r'\1 \2', s)
    return [t for t in re.sub(r'[^A-Z0-9\u00C0-\u00FF]+', ' ', s).split() if t not in STOP]
def squash(s):
    s = unicodedata.normalize('NFD', (s or '').upper())
    return re.sub(r'[^A-Z0-9]', '', ''.join(ch for ch in s if not unicodedata.combining(ch)))

def close_word(a, b):
    """One typo apart: a wrong, missing or extra letter."""
    if len(a) < 4 or len(b) < 4 or a[0] != b[0] or abs(len(a) - len(b)) > 1: return False
    if len(a) > len(b): a, b = b, a
    for i in range(len(b)):
        if len(a) == len(b):
            if a[:i] + a[i + 1:] == b[:i] + b[i + 1:]: return True
        elif a == b[:i] + b[i + 1:]: return True
    return False

def similar(a, b):
    """Loosely the same name: 'Tofubox' / 'TOFU BOX', 'Taïm' / 'TAIM', 'Bodhi' / 'BODAI'."""
    A, B = squash(a), squash(b)
    if min(len(A), len(B)) >= 3 and (A in B or B in A): return True
    return any(close_word(t, u) for t in tokens(a) for u in tokens(b))

def name_score(a, b):
    A, B = tokens(a), tokens(b)
    if not A or not B: return 0.0
    small, big = (A, B) if len(A) <= len(B) else (B, A)
    return sum(1 for t in small if t in big) / len(small)
STREET_WORDS = {'E': 'EAST', 'W': 'WEST', 'N': 'NORTH', 'S': 'SOUTH', 'ST': 'STREET', 'AVE': 'AVENUE', 'AV': 'AVENUE', 'BLVD': 'BOULEVARD', 'PL': 'PLACE',
                'RD': 'ROAD', 'DR': 'DRIVE', 'PKWY': 'PARKWAY', 'HWY': 'HIGHWAY', 'TPKE': 'TURNPIKE', 'EXPY': 'EXPRESSWAY', 'LN': 'LANE', 'CT': 'COURT',
                'TER': 'TERRACE', 'SQ': 'SQUARE', 'FT': 'FORT', 'MT': 'MOUNT', 'PLZ': 'PLAZA', 'CIR': 'CIRCLE', 'BRG': 'BRIDGE', 'HTS': 'HEIGHTS',
                'FIRST': '1', 'SECOND': '2', 'THIRD': '3', 'FOURTH': '4', 'FIFTH': '5', 'SIXTH': '6', 'SEVENTH': '7', 'EIGHTH': '8', 'NINTH': '9', 'TENTH': '10'}
def street_key(street):
    """'E 9th St', 'EAST 9 STREET' and 'East Ninth Street' all become 'EAST 9 STREET'."""
    w = re.sub(r'[^A-Z0-9]+', ' ', re.sub(r"['’`]", '', (street or '').upper())).split()
    out = []
    for i, x in enumerate(w):
        if x == 'ST' and i < len(w) - 1: out.append('SAINT')
        else: out.append(STREET_WORDS.get(x) or re.sub(r'^(\d+)(ST|ND|RD|TH)$', r'\1', x))
    return ' '.join(out)
def house_key(number): return re.sub(r'[^A-Z0-9]', '', (number or '').upper())
BORO_CODE = {'Manhattan': '1', 'Bronx': '2', 'Brooklyn': '3', 'Queens': '4', 'Staten Island': '5'}

def download_address_points():
    """Every street address in the city with the point the city maps it to: {(boro, street, house): (lat, lng)}."""
    total = int(json.loads(soql(ADDRESS_POINTS, select='count(*) as n'))[0]['n'])
    def page(offset):
        text = soql(ADDRESS_POINTS, 'csv', select='boroughcode,house_number,house_number_suffix,full_street_name,the_geom',
                    order='objectid', limit=50000, offset=offset).decode('utf-8')
        return list(csv.DictReader(io.StringIO(text)))
    points = {}
    with ThreadPoolExecutor(6) as pool:
        for rows in pool.map(page, range(0, total, 50000)):
            for row in rows:
                m = re.match(r'POINT \((-?[\d.]+) (-?[\d.]+)\)', row['the_geom'] or '')
                if not m: continue
                key = (row['boroughcode'], street_key(row['full_street_name']), house_key(row['house_number'] + (row['house_number_suffix'] or '')))
                points.setdefault(key, (round(float(m.group(2)), 6), round(float(m.group(1)), 6)))
    return points

def metres(lat1, lng1, lat2, lng2):
    x = math.radians(lng2 - lng1) * math.cos(math.radians((lat1 + lat2) / 2))
    return 6371000 * math.hypot(x, math.radians(lat2 - lat1))

def main():
    t0 = time.time()
    print('Downloading inspection records…', flush=True)
    raw = download_inspections()

    texts, types, actions, cuisines, boros = {}, {}, {}, {}, {}
    def idx(table, value):
        if value not in table: table[value] = len(table)
        return table[value]

    by_camis = {}
    for r in raw: by_camis.setdefault(r['camis'], []).append(r)
    record_date = max((r['record_date'] or '') for r in raw)[:10]

    restaurants, shards = [], [dict() for _ in range(SHARDS)]
    for camis, rs in by_camis.items():
        first = rs[0]
        insp = {}
        for r in rs:
            d = (r['inspection_date'] or '')[:10]
            if not d or d < '1901': continue
            key = (d, r['inspection_type'] or '')
            i = insp.get(key)
            if i is None:
                i = insp[key] = {'date': d, 'type': r['inspection_type'] or '', 'score': None, 'grade': '', 'action': r['action'] or '', 'viol': [], 'seen': set()}
            if r['score'] not in ('', None):
                try: i['score'] = int(float(r['score']))
                except ValueError: pass
            if r['grade']: i['grade'] = r['grade']
            if r['action'] and not i['action']: i['action'] = r['action']
            text = (r['violation_description'] or '').strip()
            code = r['violation_code'] or ''
            if (text or code) and (code, text) not in i['seen']:
                i['seen'].add((code, text))
                crit = {'Critical': 1, 'Not Critical': 0}.get(r['critical_flag'], 2)
                i['viol'].append([idx(texts, text), code, crit])
        lst = sorted(insp.values(), key=lambda i: i['date'], reverse=True)
        graded = next((i for i in lst if i['grade']), None)
        scored = next((i for i in lst if i['score'] is not None), None)  # latest visit that was scored, graded or not
        last = lst[0]['date'] if lst else ''
        latest_actions = [i['action'] for i in lst if i['date'] == last]
        closed_now = int(any(is_closure(a) for a in latest_actions) and not any(re.search('re-opened', a or '', re.I) for a in latest_actions))
        last_closed = next((i['date'] for i in lst if is_closure(i['action'])), '')
        try: lat, lng = float(first['latitude'] or 0), float(first['longitude'] or 0)
        except ValueError: lat = lng = 0.0
        bbl = first['bbl'] if re.fullmatch(r'\d{10}', first['bbl'] or '') else ''
        boro = first['boro'] if first['boro'] and first['boro'] != '0' else ''
        restaurants.append({
            'camis': camis, 'dba': first['dba'] or '', 'building': (first['building'] or '').strip(), 'street': ' '.join((first['street'] or '').split()),
            'boro': boro, 'zip': first['zipcode'] or '', 'cuisine': first['cuisine_description'] or '', 'lat': lat, 'lng': lng, 'slat': lat, 'slng': lng,
            'last': last, 'grade': graded['grade'] if graded else '', 'gdate': graded['date'] if graded else '',
            'pscore': graded['score'] if graded else None, 'closed': closed_now, 'lclosed': last_closed,
            'phone': re.sub(r'\D', '', first['phone'] or '')[-10:], 'bbl': bbl, 'vegan': 0, 'osm': '', 'aka': '', 'lot': 0,
            'lscore': scored['score'] if scored else None, 'ldate': scored['date'] if scored else ''})
        if lst:
            shards[int(camis) % SHARDS][camis] = [[i['date'], idx(types, i['type']), i['score'], i['grade'], idx(actions, i['action']), i['viol']] for i in lst]
    print('%d restaurants, %d inspection rows, city data as of %s' % (len(restaurants), len(raw), record_date), flush=True)

    # ---------------------------------------------------------- lot centres
    print('Looking up building lots…', flush=True)
    bbls = sorted({r['bbl'] for r in restaurants if r['bbl']})
    def lots_for(chunk):
        where = 'bbl in(' + ','.join("'%s'" % b for b in chunk) + ')'
        return json.loads(soql(TAX_LOTS, select='bbl,latitude,longitude', where=where, limit=5000))
    centre = {}
    with ThreadPoolExecutor(6) as pool:
        for rows in pool.map(lots_for, [bbls[i:i + 150] for i in range(0, len(bbls), 150)]):
            for row in rows:
                if row.get('latitude') and row.get('longitude'):
                    centre[str(round(float(row['bbl'])))] = (float(row['latitude']), float(row['longitude']))
    moved = 0
    for r in restaurants:
        c = centre.get(r['bbl'])
        if r['slat']: r['door'] = (r['slat'], r['slng'])
        # Ignore a lot centre implausibly far from the street address (bad lot id).
        if c and r['slat'] and metres(r['slat'], r['slng'], c[0], c[1]) < 400:
            r['lat'], r['lng'], r['lot'] = c[0], c[1], 1; moved += 1
        elif c and not r['slat']:
            r['lat'], r['lng'], r['lot'] = c[0], c[1], 1; moved += 1
    print('  %d of %d restaurants placed on their lot' % (moved, len(restaurants)), flush=True)

    # ------------------------------------------ one lot, several storefronts
    # A row of shops is often a single tax lot, which would stack every restaurant on its centre.
    # The city also gives each address a point on the street by its door. For lots holding more
    # than one address, start from that point and step off the street into the building.
    by_lot = {}
    for r in restaurants:
        if r['lot'] and r.get('door'): by_lot.setdefault(r['bbl'], []).append(r)
    spread = 0
    for group in by_lot.values():
        if len({(r['building'], r['street']) for r in group}) < 2: continue
        centre = (group[0]['lat'], group[0]['lng'])
        k = math.cos(math.radians(centre[0]))
        to_m = lambda p: ((p[1] - centre[1]) * 111320 * k, (p[0] - centre[0]) * 110540)     # metres east, north of the lot centre
        streets = {}
        for r in group: streets.setdefault(r['street'], []).append(r)
        for rs in streets.values():
            pts = [to_m(r['door']) for r in rs]
            a, b = max(((p, q) for p in pts for q in pts), key=lambda pq: (pq[0][0] - pq[1][0]) ** 2 + (pq[0][1] - pq[1][1]) ** 2)
            run = math.hypot(b[0] - a[0], b[1] - a[1])
            for r, p in zip(rs, pts):
                if run >= 4:        # the doors trace the street: step sideways off it, toward the lot
                    ux, uy = (b[0] - a[0]) / run, (b[1] - a[1]) / run
                    side = -((0 - a[0]) * -uy + (0 - a[1]) * ux)       # signed distance from the street line to the lot centre
                    nx, ny = (uy, -ux) if side > 0 else (-uy, ux)
                    step = min(max(abs(side) * 0.6, 8), 20)
                else:               # one door on this street: step toward the lot centre
                    d = math.hypot(p[0], p[1]) or 1
                    nx, ny, step = -p[0] / d, -p[1] / d, min(d * 0.6, 18)
                x, y = p[0] + nx * step, p[1] + ny * step
                r['lat'], r['lng'] = round(centre[0] + y / 110540, 6), round(centre[1] + x / (111320 * k), 6)
                spread += 1
    print('  %d restaurants on shared lots moved to their own storefront' % spread, flush=True)

    # --------------------------------------------------------- address points
    # Best of all is the city's own point for the exact street address, which sits at the building's
    # front, where the map draws the house number. Lot centres and storefront guesses are the fallback.
    print('Downloading the city\'s address points…', flush=True)
    try:
        points = download_address_points()
    except Exception as e:
        points = {}
        print('  unavailable (%s); keeping lot-based positions' % e, flush=True)
    exact = 0
    for r in restaurants:
        code, house = BORO_CODE.get(r['boro']), house_key(r['building'])
        if not code or not house: continue
        at = points.get((code, street_key(r['street']), house)) or points.get((code, street_key(r['street']), re.sub(r'[A-Z]+$', '', house)))
        # Trust it only when it agrees roughly with where the city's inspection data puts the restaurant.
        if at and (not r.get('door') or metres(r['door'][0], r['door'][1], at[0], at[1]) < 250):
            r['lat'], r['lng'], r['lot'] = at[0], at[1], 1; exact += 1
    print('  %d address points; %d of %d restaurants placed at their exact address' % (len(points), exact, len(restaurants)), flush=True)

    # ------------------------------------------- addresses the city left blank
    # Some records have a street address but no coordinates. NYC's own geocoder fills most of them.
    print('Finding restaurants the city left off the map…', flush=True)
    def locate(r):
        text = '%s %s, %s' % (r['building'], r['street'], r['boro'])
        try:
            found = json.loads(get(GEOSEARCH + '?' + urllib.parse.urlencode({'text': text, 'size': 1}), timeout=20, tries=2))['features']
        except Exception:
            return None
        if not found: return None
        p, (lng, lat) = found[0]['properties'], found[0]['geometry']['coordinates']
        same_number = (p.get('housenumber') or '').replace('-', '') == r['building'].replace('-', '')
        same_street = tokens(r['street'])[:1] == tokens(p.get('street') or '')[:1]
        same_boro = (p.get('borough') or '').lower() == r['boro'].lower()
        return (lat, lng) if same_number and same_street and same_boro and 40.4 < lat < 41 else None
    blank = [r for r in restaurants if not r['lat'] and r['building'] and r['street'] and r['boro']]
    placed = 0
    with ThreadPoolExecutor(6) as pool:
        for r, at in zip(blank, pool.map(locate, blank)):
            if at: r['lat'], r['lng'], r['lot'] = round(at[0], 6), round(at[1], 6), 1; placed += 1
    print('  placed %d of %d' % (placed, len(blank)), flush=True)

    # ------------------------------------------------------ vegan (OSM tags)
    print('Fetching OpenStreetMap vegan tags…', flush=True)
    q = '[out:json][timeout:90];nwr["diet:vegan"~"yes|only"](40.49,-74.26,40.92,-73.69);out center tags;'
    osm = []
    for host in OVERPASS:
        try:
            osm = json.loads(get(host, data=urllib.parse.urlencode({'data': q}).encode(), timeout=150, tries=1))['elements']
            break
        except Exception as e:  # noqa: BLE001
            print('  %s failed (%s)' % (host, type(e).__name__), flush=True)
    if not osm:
        # Every OpenStreetMap server failed: keep the vegan tags from the previous snapshot.
        try:
            old = json.load(open(os.path.join(OUT, 'restaurants.json'), encoding='utf-8'))
            c = old['cols']; aka_at = c.index('aka') if 'aka' in c else None
            prev = {row[c.index('camis')]: (row[c.index('vegan')], row[c.index('osm')], row[aka_at] if aka_at is not None else '') for row in old['rows']}
            for r in restaurants: r['vegan'], r['osm'], r['aka'] = prev.get(r['camis'], (0, '', ''))
            print('  kept vegan tags from the previous snapshot', flush=True)
        except (OSError, ValueError, KeyError):
            print('  no previous snapshot to fall back on; vegan tags will be thin', flush=True)
    grid = {}
    for r in restaurants:
        if r['slat']:
            grid.setdefault((round(r['slat'] * 1000), round(r['slng'] * 1000)), []).append(r)
    matched = 0
    for el in osm:
        tags = el.get('tags', {})
        lat = el.get('lat') or (el.get('center') or {}).get('lat'); lng = el.get('lon') or (el.get('center') or {}).get('lon')
        name = tags.get('name')
        if not (lat and lng and name): continue
        best, best_score, same_house = None, 0.0, []
        phone = re.sub(r'\D', '', tags.get('phone') or tags.get('contact:phone') or '')[-10:]
        house = (tags.get('addr:housenumber') or '').replace('-', '')
        gx, gy = round(lat * 1000), round(lng * 1000)
        for dx in (-1, 0, 1):
            for dy in (-1, 0, 1):
                for r in grid.get((gx + dx, gy + dy), []):
                    dist = min(metres(lat, lng, r['slat'], r['slng']), metres(lat, lng, r['lat'], r['lng']))
                    if dist > 90: continue
                    sc = name_score(name, r['dba']) - dist / 1000
                    if len(phone) == 10 and r['phone'] == phone: sc += 1
                    if house and dist <= 70 and r['building'].replace('-', '') == house: same_house.append(r)
                    if sc > best_score: best, best_score = r, sc
        # The city often files a restaurant under a slightly different name: same street number and a similar name counts too.
        if best_score < 0.6:
            alike = [r for r in same_house if similar(name, r['dba'])]
            if len(alike) == 1: best, best_score = alike[0], 0.6
        if best and best_score >= 0.6:
            best['vegan'] = max(best['vegan'], 2 if tags.get('diet:vegan') == 'only' else 1)
            best['osm'] = tags.get('cuisine', '')[:60]
            if name_score(name, best['dba']) < 1 and squash(name) not in squash(best['dba']) and squash(best['dba']) not in squash(name): best['aka'] = name[:80]
            matched += 1
    for r in restaurants:
        if r['cuisine'] == 'Vegan' or re.search(r'\bVEGAN\b|PLANT[ -]?BASED', r['dba'].upper()): r['vegan'] = 2
    print('  %d OSM vegan places, %d matched to city records; %d restaurants flagged vegan-friendly' % (len(osm), matched, sum(1 for r in restaurants if r['vegan'])), flush=True)

    # ---------------------------------------------------------------- transit
    print('Fetching subway lines and stations…', flush=True)
    def thin(points, tol=0.00004):
        """Drop points that barely bend the line (Douglas-Peucker), to keep the file small."""
        if len(points) < 3: return points
        (x1, y1), (x2, y2) = points[0], points[-1]
        dx, dy = x2 - x1, y2 - y1; norm_ = math.hypot(dx, dy) or 1e-12
        worst, at = 0.0, 0
        for i in range(1, len(points) - 1):
            d = abs(dy * (points[i][0] - x1) - dx * (points[i][1] - y1)) / norm_
            if d > worst: worst, at = d, i
        if worst <= tol: return [points[0], points[-1]]
        return thin(points[:at + 1], tol)[:-1] + thin(points[at:], tol)
    transit = {'lines': [], 'stations': []}
    try:
        for row in json.loads(soql(SUBWAY_LINES, host=STATE, select='service,geometry', limit=5000)):
            g = row.get('geometry') or {}
            parts = g.get('coordinates', []) if g.get('type') == 'MultiLineString' else [g.get('coordinates', [])]
            for part in parts:
                pts = thin([[round(x, 5), round(y, 5)] for x, y in part])
                if len(pts) > 1: transit['lines'].append([row.get('service', ''), pts])
        seen = {}
        for row in json.loads(soql(SUBWAY_STATIONS, host=STATE, select='complex_id,stop_name,daytime_routes,gtfs_latitude,gtfs_longitude', limit=5000)):
            key = (row.get('complex_id'), row.get('stop_name'))
            routes = (row.get('daytime_routes') or '').split()
            if key in seen:
                seen[key][1] = sorted(set(seen[key][1]) | set(routes)); continue
            seen[key] = [row.get('stop_name', ''), routes, round(float(row['gtfs_latitude']), 5), round(float(row['gtfs_longitude']), 5)]
        transit['stations'] = [[n, ' '.join(r), la, lo] for n, r, la, lo in seen.values()]
        print('  %d line segments, %d stations' % (len(transit['lines']), len(transit['stations'])), flush=True)
    except Exception as e:  # noqa: BLE001
        print('  transit download failed (%s); keeping any existing file' % type(e).__name__, flush=True)
        transit = None

    # ------------------------------------------------------------- write out
    os.makedirs(os.path.join(OUT, 'd'), exist_ok=True)
    def dump(path, obj):
        with open(os.path.join(OUT, path), 'w', encoding='utf-8') as f:
            json.dump(obj, f, ensure_ascii=False, separators=(',', ':'))
    rows = [[r['camis'], r['dba'], r['building'], r['street'], idx(boros, r['boro']), r['zip'], idx(cuisines, r['cuisine']),
             round(r['lat'], 5), round(r['lng'], 5), r['last'], r['grade'], r['gdate'], r['pscore'], r['closed'], r['lclosed'],
             r['phone'], r['bbl'], r['vegan'], r['osm'], r['lot'], r['lscore'], r['ldate'], r['aka']] for r in restaurants]
    dump('restaurants.json', {
        'built': time.strftime('%Y-%m-%d'), 'recordDate': record_date, 'shards': SHARDS,
        'cols': ['camis', 'dba', 'building', 'street', 'boro', 'zip', 'cuisine', 'lat', 'lng', 'last', 'grade', 'gdate', 'pscore',
                 'closed', 'lclosed', 'phone', 'bbl', 'vegan', 'osm', 'lot', 'lscore', 'ldate', 'aka'],
        'boros': list(boros), 'cuisines': list(cuisines), 'rows': rows})
    if transit: dump('transit.json', transit)
    dump('dict.json', {'texts': list(texts), 'types': list(types), 'actions': list(actions)})
    for n, shard in enumerate(shards): dump('d/%02d.json' % n, shard)
    total = sum(os.path.getsize(os.path.join(dp, f)) for dp, _, fs in os.walk(OUT) for f in fs)
    print('Wrote %s (%.1f MB) in %.0fs' % (os.path.normpath(OUT), total / 1e6, time.time() - t0))

if __name__ == '__main__':
    sys.exit(main())
