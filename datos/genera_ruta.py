"""Genera rutas/sa-calobra.json y rutas/sa-calobra.jpg (relieve): trazado de OpenStreetMap (vía Overture Maps) y altitud del MDT 2 m del IGN/CNIG.
Uso: python3 genera_ruta.py mallorca.parquet dem2.tif rutas/sa-calobra.json"""
import json, sys
import numpy as np, pyarrow.parquet as pq, rasterio
from pyproj import Transformer
from scipy.ndimage import map_coordinates, gaussian_filter1d
from PIL import Image
from rasterio.warp import reproject, Resampling
from shapely import wkb

STEP = 5                      # metros entre muestras de cálculo
OFFS = np.arange(-8, 8.1, 1)  # metros a cada lado del eje donde buscar la calzada
to_m = Transformer.from_crs(4326, 25831, always_xy=True)
to_deg = Transformer.from_crs(25831, 4326, always_xy=True)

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

def relief(ds, x0, y1, w, h, out, res=4):
    """Relieve sombreado del MDT, con el mar en azul. Un píxel = res metros."""
    a = np.zeros((int(h / res), int(w / res)), 'float32')
    reproject(ds.read(1).astype('float32'), a, src_transform=ds.transform, src_crs=ds.crs, dst_crs='EPSG:25831',
              dst_transform=rasterio.transform.from_origin(x0, y1, res, res), resampling=Resampling.average)
    gy, gx = np.gradient(a, res); n = np.sqrt(gx**2 + gy**2 + 1)
    shade = np.clip((gx * .55 + gy * .55 + .63) / n, 0, 1)
    k = np.clip(a / 900, 0, 1)[..., None]
    low, mid, high = np.array([96, 128, 84.]), np.array([158, 154, 116.]), np.array([222, 214, 198.])
    c = np.where(k < .5, low + (mid - low) * k * 2, mid + (high - mid) * (k * 2 - 1)) * (.35 + .95 * shade[..., None])
    c[a < .5] = [32, 92, 118]
    Image.fromarray(np.clip(c, 0, 255).astype('uint8')).save(out, quality=78, optimize=True, progressive=True)

def main(src, dem, out):
    rows = pq.read_table(src, filters=[('class', '==', 'tertiary')]).to_pylist()
    pts, gaps, base = [], [], 0
    for a, b in [('c01084', 'c01d02'), ('c01d02', '9ea1a0'), ('9ea1a0', 'ad92a5')]:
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
    keep = np.ones(n, bool)
    for a, b in gaps: keep &= ~((s >= a - 15) & (s <= b + 15))  # puentes y túneles: se interpola
    e = gaussian_filter1d(np.interp(s, s[keep], raw[keep]), 35 / STEP)
    top = int(e.argmax()); s, p, e = s[:top + 1], p[:top + 1], e[:top + 1]
    g = np.gradient(e, STEP) * 100
    print('km', round(s[-1] / 1000, 2), 'inicio', round(e[0], 1), 'cima', round(e[-1], 1), 'subida', round(np.maximum(0, np.diff(e)).sum()),
          'media', round((e[-1] - e[0]) / s[-1] * 100, 1), 'pend. min/max', g.min().round(1), g.max().round(1), 'eje-calzada máx dz', np.abs(raw - H[:, k // 2]).max().round(1))
    for q in range(0, int(s[-1]), 1000):
        w = (s >= q) & (s <= q + 1000); print(f'  km {q//1000+1}: {(e[w][-1]-e[w][0])/(s[w][-1]-s[w][0])*100:.1f} %')
    i = np.unique(np.r_[np.arange(0, len(s), 4), len(s) - 1])  # un punto cada 20 m
    pad = 450
    x0, y1 = np.floor(p[:, 0].min() - pad), np.ceil(p[:, 1].max() + pad)
    w, h = [int(np.ceil((v + pad) / 4) * 4) for v in (p[:, 0].max() - x0, y1 - p[:, 1].min())]
    relief(ds, x0, y1, w, h, out.replace('.json', '.jpg'))
    # Cada punto: distancia (m), x e y en el mapa (m desde la esquina superior izquierda), altitud (m), latitud, longitud.
    lon, lat = to_deg.transform(p[i, 0], p[i, 1])
    json.dump({'id': 'sa-calobra', 'nombre': 'Sa Calobra', 'desde': 'Puerto de sa Calobra', 'hasta': 'Coll dels Reis',
               'mapa': {'imagen': 'sa-calobra.jpg', 'ancho': w, 'alto': h},
               'puntos': [[int(round(a)), round(x - x0, 1), round(y1 - y, 1), round(v, 1), round(la, 6), round(lo, 6)]
                          for a, (x, y), v, la, lo in zip(s[i], p[i], e[i], lat, lon)]},
              open(out, 'w'), ensure_ascii=False, separators=(',', ':'))

main(*sys.argv[1:])
