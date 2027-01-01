// Crea un archivo de actividad FIT (ciclismo virtual) para Garmin Connect y otros servicios.
// Formato: cabecera, mensajes con su definición y suma CRC-16. Se comprueba con el SDK oficial de Garmin.
const Fit = (() => {
  const EPOCH = 631065600; // 31-12-1989, origen de tiempos de FIT
  // tipo base: [código, bytes, valor "sin dato"]
  const T = { enum: [0x00, 1, 0xFF], u8: [0x02, 1, 0xFF], u16: [0x84, 2, 0xFFFF], s32: [0x85, 4, 0x7FFFFFFF], u32: [0x86, 4, 0xFFFFFFFF], u32z: [0x8C, 4, 0] };
  const CRC = [0, 0xCC01, 0xD801, 0x1400, 0xF001, 0x3C00, 0x2800, 0xE401, 0xA001, 0x6C00, 0x7800, 0xB401, 0x5000, 0x9C01, 0x8801, 0x4400];
  const crc = a => { let c = 0; for (const b of a) for (const n of [b & 15, b >> 4]) c = ((c >> 4) & 0x0FFF) ^ CRC[c & 15] ^ CRC[n]; return c; };

  // pts: [{t, d, v, w, c, h, alt, lat, lon}] uno por segundo; timer en segundos; kcal; ascent en metros
  function encode({ pts, timer, kcal, ascent }) {
    const out = [], defs = {};
    const num = (v, n) => { for (let i = 0; i < n; i++) out.push(Math.floor(v / 2 ** (8 * i)) & 255); };
    // fields: [número de campo, tipo, valor]
    function message(local, global, fields) {
      if (!defs[local]) {
        defs[local] = true;
        out.push(0x40 | local, 0, 0); num(global, 2); out.push(fields.length);
        for (const [id, t] of fields) out.push(id, T[t][1], T[t][0]);
      }
      out.push(local);
      for (const [, t, v] of fields) num(v == null || Number.isNaN(v) ? T[t][2] : Math.round(v), T[t][1]);
    }
    const mean = f => { const a = pts.map(f).filter(x => x > 0); return a.length ? a.reduce((x, y) => x + y) / a.length : null; };
    const max = f => pts.reduce((m, p) => Math.max(m, f(p)), 0) || null;
    const ts = t => t - EPOCH, semi = g => g * 2 ** 31 / 180;
    const a = pts[0], z = pts.at(-1), end = ts(z.t + 1), elapsed = (z.t + 1 - a.t) * 1000, active = Math.min(elapsed, timer * 1000);
    const power = pts.reduce((s, p) => s + p.w, 0) / pts.length, dist = z.d * 100, speed = z.d / (active / 1000) * 1000;

    message(0, 0, [[0, 'enum', 4], [1, 'u16', 255], [2, 'u16', 1], [3, 'u32z', a.t], [4, 'u32', ts(a.t)]]);
    message(1, 21, [[253, 'u32', ts(a.t)], [0, 'enum', 0], [1, 'enum', 0]]);
    let prev = a.t;
    for (const p of pts) {
      if (p.t - prev > 5) { // pausa: el cronómetro se para y vuelve a arrancar
        message(1, 21, [[253, 'u32', ts(prev)], [0, 'enum', 0], [1, 'enum', 4]]);
        message(1, 21, [[253, 'u32', ts(p.t)], [0, 'enum', 0], [1, 'enum', 0]]);
      }
      prev = p.t;
      message(2, 20, [[253, 'u32', ts(p.t)], [0, 's32', semi(p.lat)], [1, 's32', semi(p.lon)], [2, 'u16', (p.alt + 500) * 5], [5, 'u32', p.d * 100],
        [6, 'u16', p.v * 1000], [7, 'u16', p.w], [4, 'u8', p.c], [3, 'u8', p.h || null]]);
    }
    message(1, 21, [[253, 'u32', end], [0, 'enum', 0], [1, 'enum', 4]]);
    const common = [[253, 'u32', end], [2, 'u32', ts(a.t)], [7, 'u32', elapsed], [8, 'u32', active], [9, 'u32', dist], [11, 'u16', kcal]];
    message(3, 19, [[254, 'u16', 0], ...common, [0, 'enum', 9], [1, 'enum', 1], [13, 'u16', speed], [15, 'u8', mean(p => p.h)], [16, 'u8', max(p => p.h)],
      [17, 'u8', mean(p => p.c)], [19, 'u16', power], [20, 'u16', max(p => p.w)], [21, 'u16', Math.max(0, ascent)], [25, 'enum', 2], [39, 'enum', 58]]);
    message(4, 18, [[254, 'u16', 0], ...common, [0, 'enum', 8], [1, 'enum', 1], [5, 'enum', 2], [6, 'enum', 58], [14, 'u16', speed], [16, 'u8', mean(p => p.h)],
      [17, 'u8', max(p => p.h)], [18, 'u8', mean(p => p.c)], [20, 'u16', power], [21, 'u16', max(p => p.w)], [22, 'u16', Math.max(0, ascent)], [25, 'u16', 0], [26, 'u16', 1]]);
    message(5, 34, [[253, 'u32', end], [0, 'u32', active], [1, 'u16', 1], [2, 'enum', 0], [3, 'enum', 26], [4, 'enum', 1],
      [5, 'u32', end - new Date(z.t * 1000).getTimezoneOffset() * 60]]);

    const head = new DataView(new ArrayBuffer(14));
    head.setUint8(0, 14); head.setUint8(1, 0x20); head.setUint16(2, 2132, true); head.setUint32(4, out.length, true);
    [...'.FIT'].forEach((c, i) => head.setUint8(8 + i, c.charCodeAt(0)));
    const h = new Uint8Array(head.buffer); head.setUint16(12, crc(h.subarray(0, 12)), true);
    const all = new Uint8Array(14 + out.length + 2); all.set(h); all.set(out, 14);
    const sum = crc(all.subarray(0, 14 + out.length)); all[14 + out.length] = sum & 255; all[15 + out.length] = sum >> 8;
    return all;
  }
  return { encode };
})();
