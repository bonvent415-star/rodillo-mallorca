"""Genera rutas/<id>.json y rutas/<id>.jpg (mapa): trazado de OpenStreetMap (vía Overture Maps) y altitud del MDT 2 m del IGN/CNIG.
Uso: python3 genera_ruta.py <id> mallorca.parquet dem2.tif ../rutas
Para añadir una ruta: ponla en RUTAS, genera sus archivos y añade su id a rutas/rutas.json.
MDT: WCS https://servicios.idee.es/wcs-inspire/mdt, cobertura Elevacion4258_2, en trozos de unos 0,04 x 0,03 grados."""
import heapq, json, sys
import numpy as np, pyarrow.parquet as pq, rasterio
from pyproj import Transformer
from scipy.ndimage import map_coordinates, gaussian_filter1d, median_filter
from PIL import Image, ImageDraw
from rasterio.warp import reproject, Resampling
import shapely
from shapely import wkb
from shapely.ops import substring

STEP = 5                      # metros entre muestras de cálculo
OFFS = np.arange(-8, 8.1, 1)  # metros a cada lado del eje donde buscar la calzada
to_m = Transformer.from_crs(4326, 25831, always_xy=True)
to_deg = Transformer.from_crs(25831, 4326, always_xy=True)

# 'tramos': cruces entre tramos de carretera. 'por': puntos (lon, lat) que se unen por el camino más cómodo en bici.
# 'preferir': calles que se eligen antes que otras. 'llana': altitud muy suavizada, para no inventar cuestas.
# 'carretera': por asfalto y respetando los sentidos únicos. 'suave': metros de suavizado de la altitud. 'cima': la ruta acaba en el punto más alto.
# 'tipo': grupo en el que sale en la app.
# Si cambia el trazado de una ruta publicada, se le da otro id y la anterior se queda con 'sustituida': así siguen valiendo sus sesiones guardadas.
SALIDA = (2.6821, 39.6129)  # Camí vell de Bunyola, cruce con el Camí de sa Fita
RUTAS = {
    'sa-calobra': {'nombre': 'Sa Calobra', 'desde': 'Puerto de sa Calobra', 'hasta': 'Coll dels Reis', 'final': '¡Arriba! Coll dels Reis', 'tipo': 'De montaña', 'cima': True,
                   'tramos': [('c01084', 'c01d02'), ('c01d02', '9ea1a0'), ('9ea1a0', 'ad92a5')]},
    'porto-pi-arenal': {'nombre': "Porto Pi a s'Arenal", 'desde': 'Porto Pi', 'hasta': "s'Arenal", 'final': "¡Has llegado a s'Arenal!", 'tipo': 'Cortas y suaves',
                        'por': [(2.6262, 39.5512), (2.7118, 39.5347), (2.7200, 39.5354), (2.7519, 39.5030)], 'preferir': ["carretera de s'Arenal", 'Carrer de Cartago'], 'llana': True},
    'marratxi-santa-maria-2': {'nombre': 'Marratxí a Santa Maria', 'desde': 'Marratxí', 'hasta': 'Santa Maria del Camí', 'final': '¡Has llegado a Santa Maria!',
                             'tipo': 'Cortas y suaves', 'por': [SALIDA, (2.7745, 39.6505)], 'preferir': ["Carretera vella d'Inca"], 'carretera': True, 'suave': 70},
    'marratxi-alaro-2': {'nombre': 'Marratxí a Alaró', 'desde': 'Marratxí', 'hasta': 'Alaró', 'final': '¡Has llegado a Alaró!',
                       'tipo': 'Medias, con cuestas', 'por': [SALIDA, (2.7735, 39.6512), (2.7911, 39.7058)], 'carretera': True, 'suave': 60},
    'marratxi-coll-soller-2': {'nombre': 'Marratxí al Coll de Sóller', 'desde': 'Marratxí', 'hasta': 'Coll de Sóller', 'final': '¡Arriba! Coll de Sóller',
                             'tipo': 'De montaña', 'por': [SALIDA, (2.6995, 39.6960), (2.6859, 39.7326)], 'carretera': True, 'suave': 50, 'cima': True},
    'marratxi-puigpunyent': {'nombre': 'Marratxí hacia Puigpunyent', 'desde': 'Marratxí', 'hasta': 'Carretera de Puigpunyent, km 10', 'final': '¡Has llegado! Carretera de Puigpunyent, km 10',
                             'tipo': 'Medias, con cuestas', 'por': [SALIDA, (2.5620, 39.6119)], 'carretera': True, 'suave': 60},
    'marratxi-galilea': {'nombre': 'Marratxí a Galilea', 'desde': 'Marratxí', 'hasta': 'Galilea', 'final': '¡Has llegado a Galilea!',
                         'tipo': 'De montaña', 'por': [SALIDA, (2.5620, 39.6119), (2.5043, 39.6080)], 'carretera': True, 'suave': 50},
}
COSTE = {'cycleway': 1, 'pedestrian': 1.8, 'footway': 2.5, 'path': 1.8, 'living_street': 1.6, 'residential': 1.7, 'unclassified': 1.7,
         'tertiary': 1.8, 'secondary': 2.2, 'primary': 2.6, 'service': 2.2, 'track': 2}
# Para bici de carretera: nada de caminos ni aceras, y las carreteras con mucho tráfico solo si hacen falta.
CARRETERA = {'cycleway': 1, 'tertiary': 1, 'secondary': 1.05, 'unclassified': 1.1, 'residential': 1.35, 'living_street': 1.5, 'primary': 1.6, 'service': 4}

def network(src, lo, hi, margin=.035):
    """Vías del rectángulo que contiene la ruta, como (fila, línea en metros)."""
    t = pq.read_table(src, columns=['geometry', 'class', 'names', 'connectors', 'road_flags', 'access_restrictions'])
    g = shapely.from_wkb(t['geometry'].to_numpy(zero_copy_only=False)); b = shapely.bounds(g)
    k = np.flatnonzero((b[:, 2] > lo[0] - margin) & (b[:, 0] < hi[0] + margin) & (b[:, 3] > lo[1] - margin) & (b[:, 1] < hi[1] + margin))
    rows = t.drop_columns(['geometry']).take(k).to_pylist()
    return [(x, shapely.LineString(np.column_stack(to_m.transform(*np.array(l.coords).T)))) for x, l in zip(rows, g[k])]

def oneway(x, heading):
    return any(a['access_type'] == 'denied' and a['when'] and a['when']['heading'] == heading and not a['when']['mode'] and not a['between'] for a in x['access_restrictions'] or [])

def follow(net, points, prefer=(), road=False):
    """Camino de menor coste que une los puntos. Devuelve metros y los huecos (puentes y túneles)."""
    edges, pos = {}, {}
    for x, l in net:
        cost = (CARRETERA if road else COSTE).get(x['class'])
        if not cost: continue
        if (x['names'] or {}).get('primary') in prefer: cost = .8
        ahead, behind = [9 if road and oneway(x, h) else 1 for h in ('forward', 'backward')]
        bridge = [f['between'] or [0, 1] for f in x['road_flags'] or [] if {'is_bridge', 'is_tunnel'} & set(f['values'])]
        q = sorted(x['connectors'], key=lambda c: c['at'])
        for u, v in zip(q, q[1:]):
            if v['at'] <= u['at']: continue
            p, w = u['at'], v['at'] - u['at']
            on = [(max(0, (i - p) / w), min(1, (j - p) / w)) for i, j in bridge if j > p and i < p + w]  # parte del tramo en puente o túnel
            a, b, s = u['connector_id'], v['connector_id'], substring(l, u['at'], v['at'], normalized=True)
            xy = np.array(s.coords); pos[a], pos[b] = xy[0], xy[-1]
            edges.setdefault(a, []).append((b, s.length * cost * ahead, xy, on, x))
            edges.setdefault(b, []).append((a, s.length * cost * behind, xy[::-1], [(1 - j, 1 - i) for i, j in on], x))
    ids = [i for i in pos if any(e[4]['class'] in (('cycleway', 'tertiary', 'secondary', 'primary') if road else ('cycleway', 'residential', 'tertiary')) for e in edges[i])]
    P = np.array([pos[i] for i in ids]); stops = [ids[int(np.hypot(*(P - to_m.transform(*p)).T).argmin())] for p in points]
    line, gaps, base = [], [], 0
    for a, z in zip(stops, stops[1:]):
        dist, back, heap = {a: 0}, {}, [(0, a)]
        while heap:
            d, u = heapq.heappop(heap)
            if u == z: break
            if d > dist[u]: continue
            for e in edges[u]:
                if d + e[1] < dist.get(e[0], 1e18): dist[e[0]] = d + e[1]; back[e[0]] = (u, e); heapq.heappush(heap, (d + e[1], e[0]))
        way = []
        while z != a: z, e = back[z]; way.append(e)
        last = None
        for e in way[::-1]:
            L = np.hypot(*np.diff(e[2], axis=0).T).sum(); name = (e[4]['class'], (e[4]['names'] or {}).get('primary'))
            if name != last: print(f'  {base/1000:5.2f} km', *name); last = name
            gaps += [(base + i * L, base + j * L) for i, j in e[3]]
            line.append(e[2] if not line else e[2][1:]); base += L
    return np.vstack(line), gaps

def streets(img, net, x0, y1, res):
    """Calles en claro sobre el mapa, para orientarse donde casi no hay relieve."""
    d = ImageDraw.Draw(img, 'RGBA')
    for x, l in net:
        w = {'motorway': 5, 'trunk': 5, 'primary': 4, 'secondary': 3, 'tertiary': 3}.get(x['class'], 2 if x['class'] in ('residential', 'unclassified', 'living_street') else 0)
        if w: d.line([((a - x0) / res, (y1 - b) / res) for a, b in l.coords], fill=(240, 234, 214, 130 if w > 2 else 75), width=w)

def segment(rows, a, b):
    """Tramo de carretera entre dos cruces (prefijo de connector_id), en el sentido a->b."""
    for x in rows:
        ids = [c['connector_id'][:6] for c in x['connectors']]
        if x['class'] != 'tertiary' or {ids[0], ids[-1]} != {a, b}: continue
        xy = np.array(wkb.loads(x['geometry']).coords)
        gaps = [f['between'] for f in x['road_flags'] or [] if {'is_bridge', 'is_tunnel'} & set(f['values']) and f['between']]
        if ids[0] == b: xy, gaps = xy[::-1], [[1 - q, 1 - p] for p, q in gaps]
        return xy, gaps
    raise SystemExit(f'falta el tramo {a}-{b}')

def relief(ds, x0, y1, w, h, out, net):
    """Relieve sombreado del MDT, con el mar en azul. Un píxel = res metros (4 o más, para que la imagen no pese)."""
    res = max(4, int(np.ceil(max(w, h) / 3200)))
    a = np.zeros((int(h / res), int(w / res)), 'float32')
    reproject(ds.read(1).astype('float32'), a, src_transform=ds.transform, src_crs=ds.crs, dst_crs='EPSG:25831',
              dst_transform=rasterio.transform.from_origin(x0, y1, res, res), resampling=Resampling.average)
    gy, gx = np.gradient(a, res); n = np.sqrt(gx**2 + gy**2 + 1)
    shade = np.clip((gx * .55 + gy * .55 + .63) / n, 0, 1)
    k = np.clip(a / 900, 0, 1)[..., None]
    low, mid, high = np.array([96, 128, 84.]), np.array([158, 154, 116.]), np.array([222, 214, 198.])
    c = np.where(k < .5, low + (mid - low) * k * 2, mid + (high - mid) * (k * 2 - 1)) * (.35 + .95 * shade[..., None])
    c[a < .5] = [32, 92, 118]
    img = Image.fromarray(np.clip(c, 0, 255).astype('uint8'))
    if net: streets(img, net, x0, y1, res)
    img.save(out, quality=78, optimize=True, progressive=True)

def main(name, src, dem, folder):
    R = RUTAS[name]; flat = R.get('llana'); net = None
    if 'por' in R:
        q = np.array(R['por']); net = network(src, q.min(0), q.max(0)); m, gaps = follow(net, R['por'], R.get('preferir', ()), R.get('carretera'))
    else:
        rows = pq.read_table(src, filters=[('class', '==', 'tertiary')]).to_pylist()
        pts, gaps, base = [], [], 0
        for a, b in R['tramos']:
            xy, g = segment(rows, a, b)
            m = np.column_stack(to_m.transform(xy[:, 0], xy[:, 1]))
            L = np.hypot(*np.diff(m, axis=0).T).sum()
            gaps += [(base + p * L, base + q * L) for p, q in g]
            pts.append(m if not pts else m[1:]); base += L
        m = np.vstack(pts)
    d = np.r_[0, np.cumsum(np.hypot(*np.diff(m, axis=0).T))]
    s = np.arange(0, d[-1], STEP)
    p = np.column_stack([np.interp(s, d, m[:, i]) for i in (0, 1)])
    t = np.gradient(p, axis=0); t /= np.hypot(*t.T)[:, None]
    normal = np.column_stack([-t[:, 1], t[:, 0]])
    ds = rasterio.open(dem); z = ds.read(1).astype(float)
    def height(q):
        lon, lat = to_deg.transform(q[:, 0], q[:, 1])
        c, r = ~ds.transform * (lon, lat)
        return map_coordinates(z, [np.array(r) - .5, np.array(c) - .5], order=1)
    H = np.column_stack([height(p + normal * o) for o in OFFS])
    # Camino de coste mínimo: la calzada es la franja lateral cuya altitud cambia sin saltos.
    n, k = H.shape; cost = .002 * OFFS**2; back = np.zeros((n, k), int)
    for i in range(1, n):
        dz = np.abs(H[i][:, None] - H[i - 1][None])
        c = cost[None] + dz**2 + 40 * np.maximum(0, dz - .15 * STEP)**2 + .05 * (OFFS[:, None] - OFFS[None])**2
        back[i] = c.argmin(1); cost = c.min(1) + .002 * OFFS**2
    j = int(cost.argmin()); path = [j]
    for i in range(n - 1, 0, -1): j = back[i, j]; path.append(j)
    raw = H[np.arange(n), path[::-1]]
    if flat: raw = median_filter(np.median(H[:, k // 2 - 3:k // 2 + 4], axis=1), 31, mode='nearest')  # el MDT va en metros enteros
    keep = np.ones(n, bool)
    for a, b in gaps: keep &= ~((s >= a - 15) & (s <= b + 15))  # puentes y túneles: se interpola
    e = gaussian_filter1d(np.interp(s, s[keep], raw[keep]), R.get('suave', 100 if flat else 35) / STEP, mode='nearest' if flat else 'reflect')
    top = int(e.argmax()) if R.get('cima') else n - 1; s, p, e = s[:top + 1], p[:top + 1], e[:top + 1]
    g = np.gradient(e, STEP) * 100
    print('km', round(s[-1] / 1000, 2), 'inicio', round(e[0], 1), 'cima', round(e[-1], 1), 'subida', round(np.maximum(0, np.diff(e)).sum()),
          'media', round((e[-1] - e[0]) / s[-1] * 100, 1), 'pend. min/max', g.min().round(1), g.max().round(1), 'eje-calzada máx dz', np.abs(raw - H[:, k // 2]).max().round(1))
    for q in range(0, int(s[-1]), 1000):
        w = (s >= q) & (s <= q + 1000); print(f'  km {q//1000+1}: {(e[w][-1]-e[w][0])/(s[w][-1]-s[w][0])*100:.1f} %')
    i = np.unique(np.r_[np.arange(0, len(s), 4), len(s) - 1])  # un punto cada 20 m
    pad = 450; size = np.ptp(p, axis=0) + 2 * pad
    side = pad + max(0, .6 * size[1] - size[0]) / 2  # que el mapa no quede como una tira
    tall = pad + max(0, .42 * size[0] - size[1]) / 2
    x0, y1 = np.floor(p[:, 0].min() - side), np.ceil(p[:, 1].max() + tall)
    w, h = [int(np.ceil(v / 4) * 4) for v in (p[:, 0].max() + side - x0, y1 - p[:, 1].min() + tall)]
    relief(ds, x0, y1, w, h, f'{folder}/{name}.jpg', net)
    # Cada punto: distancia (m), x e y en el mapa (m desde la esquina superior izquierda), altitud (m), latitud, longitud.
    lon, lat = to_deg.transform(p[i, 0], p[i, 1])
    json.dump({'id': name, **{k: R[k] for k in ('nombre', 'tipo', 'desde', 'hasta', 'final')},
               'mapa': {'imagen': name + '.jpg', 'ancho': w, 'alto': h},
               'puntos': [[int(round(a)), round(x - x0, 1), round(y1 - y, 1), round(v, 1), round(la, 6), round(lo, 6)]
                          for a, (x, y), v, la, lo in zip(s[i], p[i], e[i], lat, lon)]},
              open(f'{folder}/{name}.json', 'w'), ensure_ascii=False, separators=(',', ':'))

main(*sys.argv[1:])
