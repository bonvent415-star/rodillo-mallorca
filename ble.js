// Conexión Bluetooth con el rodillo (FTMS) y con el reloj o banda de pulso.
// Si se corta, vuelve a conectar solo con el mismo aparato, sin abrir la lista. Comprobado con un Elite Drivo II real desde Bluefy.
const Ble = (() => {
  // Bluefy rechaza los identificadores numéricos (0x1826): hay que escribirlos enteros, como texto.
  const uuid = n => '0000' + n.toString(16).padStart(4, '0') + '-0000-1000-8000-00805f9b34fb';
  const FTMS = uuid(0x1826), BIKE = uuid(0x2AD2), CTRL = uuid(0x2AD9), HEART = uuid(0x180D), PULSE = uuid(0x2A37);
  const lines = [];
  const log = t => { lines.push(new Date().toLocaleTimeString('es-ES') + '  ' + t); if (lines.length > 300) lines.shift(); };
  const errText = e => e && typeof e === 'object' ? (e.name || 'Error') + ': ' + (e.message || 'sin texto') : 'código ' + String(e);

  // Abre la lista de aparatos. Si el navegador rechaza la petición al instante, prueba la siguiente forma.
  async function choose(label, options) {
    const errors = [];
    for (const o of options) {
      const t0 = Date.now();
      try { return await navigator.bluetooth.requestDevice(o); } catch (e) {
        const ms = Date.now() - t0;
        errors.push(errText(e) + ' (' + ms + ' ms)');
        log(label + ', ' + errors.at(-1));
        if (ms >= 400) throw Error('No has elegido ningún aparato. Si no salía en la lista, usa «Buscar todos». [' + errors.at(-1) + ']');
      }
    }
    throw Error('El navegador no ha abierto la lista de aparatos. [' + errors.join(' · ') + ']');
  }

  // Reintentos tras un corte. s: {turn, dev, trying, hurry}; attach(aparato, turno) conecta. Cualquier conexión a mano cambia el turno y los para.
  const WAITS = [1, 2, 4, 8, 15, 30, 30, 30];
  async function revive(s, label, attach, events) {
    let mine = ++s.turn; s.trying = true;
    for (const w of WAITS) {
      await new Promise(r => { const t = setTimeout(r, w * 1000); s.hurry = () => { clearTimeout(t); r(); }; });
      if (s.turn !== mine) return;
      mine = ++s.turn;
      try {
        const name = await attach(s.dev, mine);
        if (s.turn === mine) { s.trying = false; log(label + ' conectado otra vez'); events.back(name); }
        return;
      } catch (e) { log(label + ', reintento: ' + errText(e)); }
      if (s.turn !== mine) return;
    }
    s.trying = false; events.gone();
  }
  // El aparato puede no contestar nunca: se deja de esperar a los 12 segundos.
  const inTime = p => Promise.race([p, new Promise((_, no) => setTimeout(() => no(Error('sin respuesta')), 12000))]);
  const hangUp = d => { try { d?.gatt.disconnect(); } catch (e) {} };

  // Indoor Bike Data: los campos van en este orden y solo están si su bit lo indica.
  function parseBike(v) {
    const f = v.getUint16(0, true), o = {}; let i = 2;
    if (!(f & 1)) { o.speed = v.getUint16(i, true) / 100; i += 2; }
    if (f & 2) i += 2;
    if (f & 4) { o.cadence = v.getUint16(i, true) / 2; i += 2; }
    if (f & 8) i += 2;
    if (f & 16) i += 3;
    if (f & 32) i += 2;
    if (f & 64) o.power = v.getInt16(i, true);
    return o;
  }
  const parsePulse = v => v.getUint8(0) & 1 ? v.getUint16(1, true) : v.getUint8(1);

  // 0x11: viento 0,001 m/s · pendiente 0,01 % · rodadura 0,0001 · aire 0,01 kg/m
  function simCommand(grade) {
    const b = new DataView(new ArrayBuffer(7));
    b.setUint8(0, 0x11); b.setInt16(1, 0, true); b.setInt16(3, Math.round(grade * 100), true);
    const k = Math.max(0, Math.min(1, 1 + grade)); // al bajar se suelta poco a poco; desde -1 %, lo más suelto posible
    b.setUint8(5, Math.round(40 * k)); b.setUint8(6, Math.round(51 * k));
    return new Uint8Array(b.buffer);
  }

  // events: data({power,cadence,speed}), grade(valor aceptado), refused(código), lost() al cortarse, back(nombre) al volver solo, gone() si no vuelve
  function trainer(events) {
    const s = { turn: 0, dev: null, trying: false };
    let link = null, wait = null, chain = Promise.resolve(), target = 0, sent = null, busy = false, ease = true;

    function reply(v) {
      if (v.byteLength < 3 || v.getUint8(0) !== 0x80) return;
      if (wait && wait.op === v.getUint8(1)) { const w = wait; wait = null; w.done(v.getUint8(2)); }
    }
    // Una orden cada vez: se escribe y se espera la respuesta del rodillo.
    function command(bytes) {
      const l = link;
      const p = chain.then(async () => {
        if (!l || link !== l) return 0;
        const answer = new Promise(done => {
          const w = { op: bytes[0], done }; wait = w;
          setTimeout(() => { if (wait === w) { wait = null; done(0); } }, 3000);
        });
        await l.write(bytes);
        return answer;
      });
      chain = p.catch(() => {});
      return p;
    }
    async function send(g) {
      let r = await command(simCommand(g));
      if (r === 5) { await command(new Uint8Array([0])); r = await command(simCommand(g)); } // perdió el control: se pide otra vez
      if (!link) return;
      if (r === 1) { sent = g; events.grade(g); } else { log('Pendiente ' + g.toFixed(1) + ' %: respuesta ' + r); events.refused(r); }
    }
    setInterval(async () => {
      if (!link || busy) return;
      const from = sent ?? 0;
      if (sent !== null && Math.abs(target - from) < 0.1) return;
      // Cambios graduales: medio punto cada medio segundo; al aflojar por pausa, de golpe.
      const next = sent === null ? 0 : ease ? Math.max(from - 0.5, Math.min(from + 0.5, target)) : target;
      busy = true;
      try { await send(next); } catch (e) { log('Error al enviar: ' + errText(e)); }
      busy = false;
    }, 500);

    function drop() { s.turn++; s.trying = false; clear(); }
    function clear() { link = null; sent = null; target = 0; if (wait) { wait.done(0); wait = null; } chain = Promise.resolve(); }
    async function begin(l) { link = l; sent = null; target = 0; const r = await command(new Uint8Array([0])); await command(new Uint8Array([7])); return r; }

    async function attach(d, mine) {
      try {
        log('Rodillo: ' + (d.name || 'sin nombre'));
        d.addEventListener('gattserverdisconnected', () => { if (mine !== s.turn || !link) return; log('Rodillo desconectado'); drop(); revive(s, 'Rodillo', attach, events); events.lost(); });
        const svc = await (await inTime(d.gatt.connect())).getPrimaryService(FTMS);
        const bike = await svc.getCharacteristic(BIKE), ctrl = await svc.getCharacteristic(CTRL);
        bike.addEventListener('characteristicvaluechanged', e => {
          if (mine !== s.turn) return;
          let v; try { v = parseBike(e.target.value); } catch (x) { return; }
          events.data(v);
        });
        ctrl.addEventListener('characteristicvaluechanged', e => { if (mine === s.turn) reply(e.target.value); });
        await bike.startNotifications(); await ctrl.startNotifications();
        if (mine !== s.turn) { hangUp(d); return null; }
        const r = await begin({ write: b => ctrl.writeValueWithResponse ? ctrl.writeValueWithResponse(b) : ctrl.writeValue(b), close: () => hangUp(d) });
        if (mine !== s.turn) return null;
        s.dev = d; log('Control: respuesta ' + r);
        return d.name || 'rodillo';
      } catch (e) { if (mine === s.turn) { clear(); hangUp(d); } throw e; }
    }

    return {
      get connected() { return !!link; },
      setGrade(g, gradual = true) { target = g; ease = gradual; },
      get trying() { return s.trying; },
      hurry() { if (s.trying) s.hurry?.(); },
      async connect(all) {
        const old = s.dev; drop(); hangUp(old); // un aparato que sigue enlazado no sale en la lista
        const mine = s.turn, optionalServices = [FTMS], any = { acceptAllDevices: true, optionalServices };
        let d;
        try { d = await choose('Rodillo', all ? [any] : [{ filters: [{ services: [FTMS] }, { namePrefix: 'DR' }, { namePrefix: 'Drivo' }], optionalServices }, any]); }
        catch (e) { if (old && mine === s.turn) revive(s, 'Rodillo', attach, events); throw e; }
        if (mine !== s.turn) return null;
        try { return await attach(d, mine); } catch (e) {
          log('Rodillo, ' + errText(e));
          if (mine === s.turn) drop();
          throw Error('No se ha podido conectar. Comprueba que el rodillo está enchufado y que ninguna otra app lo usa. [' + errText(e) + ']');
        }
      },
      // Rodillo simulado, para ver la app sin aparato.
      async demo() {
        const old = s.dev; drop(); hangUp(old); s.dev = null; const mine = s.turn; let n = 0;
        const t = setInterval(() => {
          if (mine !== s.turn) { clearInterval(t); return; }
          n++; events.data({ power: Math.round(205 + 25 * Math.sin(n / 9) + 8 * Math.sin(n / 2)), cadence: 74 + 4 * Math.sin(n / 7), speed: 12 });
        }, 500);
        await begin({ write: async b => { setTimeout(() => { if (mine === s.turn) reply(new DataView(new Uint8Array([0x80, b[0], 1]).buffer)); }, 50); }, close() {} });
      },
      async disconnect() {
        const l = link; if (!l) return;
        target = 0;
        try { await Promise.race([send(0), new Promise(r => setTimeout(r, 1500))]); } catch (e) {}
        if (link === l) { drop(); l.close(); }
      },
    };
  }

  // events: pulse(ppm), lost(), back(nombre), gone()
  function watch(events) {
    const s = { turn: 0, dev: null, trying: false }; let on = false;
    async function attach(d, mine) {
      try {
        d.addEventListener('gattserverdisconnected', () => { if (mine !== s.turn || !on) return; on = false; log('Reloj desconectado'); revive(s, 'Reloj', attach, events); events.lost(); });
        const ch = await (await (await inTime(d.gatt.connect())).getPrimaryService(HEART)).getCharacteristic(PULSE);
        ch.addEventListener('characteristicvaluechanged', e => { if (mine === s.turn) try { events.pulse(parsePulse(e.target.value)); } catch (x) {} });
        await ch.startNotifications();
        if (mine !== s.turn) { hangUp(d); return null; }
        s.dev = d; on = true; log('Reloj: ' + (d.name || 'sin nombre'));
        return d.name || 'reloj';
      } catch (e) { if (mine === s.turn) hangUp(d); throw e; }
    }
    function stop() { s.turn++; s.trying = on = false; hangUp(s.dev); }
    return {
      get trying() { return s.trying; },
      hurry() { if (s.trying) s.hurry?.(); },
      async connect(all) {
        stop();
        const mine = s.turn, any = { acceptAllDevices: true, optionalServices: [HEART] };
        let d;
        try { d = await choose('Reloj', all ? [any] : [{ filters: [{ services: [HEART] }, { namePrefix: 'epix' }, { namePrefix: 'EPIX' }, { namePrefix: 'Garmin' }], optionalServices: [HEART] }, any]); }
        catch (e) { if (s.dev && mine === s.turn) revive(s, 'Reloj', attach, events); throw e; }
        if (mine !== s.turn) return null;
        try { return await attach(d, mine); } catch (e) {
          log('Reloj elegido: ' + (d.name || 'sin nombre') + ', ' + errText(e));
          throw Error('Ese aparato no envía el pulso. Comprueba que el reloj está transmitiendo. [' + errText(e) + ']');
        }
      },
      disconnect() { stop(); s.dev = null; },
    };
  }
  return { trainer, watch, log, report: () => navigator.userAgent + '\n' + lines.join('\n') };
})();
