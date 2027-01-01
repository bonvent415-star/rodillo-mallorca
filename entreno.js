// Entrenos por tiempo, en tres niveles: suave y medio (ritmo constante) y fuerte (tramos de 2 min fuertes y 2 de recuperación).
// Regula la pendiente del rodillo para acercarse a un objetivo de potencia. Con el reloj, el pulso corrige ese objetivo;
// en el fuerte solo sirve de tope, porque en tramos cortos el pulso llega con retraso.
const Entreno = (() => {
  // warm y cool en segundos; pulse: partes del pulso máximo; watts: respecto al objetivo del nivel suave; max: pendiente máxima (%)
  const LEVELS = {
    suave: { name: 'suave', warm: 300, cool: 300, pulse: [.6, .7], watts: 1, max: 4 },
    medio: { name: 'medio', warm: 300, cool: 300, pulse: [.7, .8], watts: 1.3, max: 5 },
    fuerte: { name: 'fuerte', pulse: [0, .85], watts: 1.7, max: 6, on: 120, off: 120,
      // según los minutos cambia el número de tramos fuertes, nunca su duración ni la recuperación
      by: { 30: { warm: 480, cool: 360, times: 4 }, 40: { warm: 600, cool: 360, times: 6 }, 45: { warm: 720, cool: 540, times: 6 }, 60: { warm: 960, cool: 720, times: 8 } } },
  };
  const MIN = -1, REST = .45; // pendiente mínima, y parte del objetivo en la recuperación
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  const level = plan => { const L = LEVELS[plan.level] || LEVELS.suave; return L.by ? { ...L, ...(L.by[plan.min] || L.by[45]) } : L; };
  // Pulso máximo estimado: 208 menos 0,7 por la edad. Es orientativo: el real puede variar 10 latidos o más.
  const range = (age, name) => age >= 14 && age <= 95 ? LEVELS[name].pulse.map(k => Math.round((208 - .7 * age) * k)) : null;

  // En qué parte del entreno se está: {ph, until (segundo en que acaba), n (tramo fuerte)}
  function phase(t, plan) {
    const L = level(plan), end = plan.min * 60;
    if (t < L.warm) return { ph: 'calentar', until: L.warm };
    if (t >= end - L.cool) return { ph: 'calma', until: end };
    if (!L.on) return { ph: 'principal', until: end - L.cool };
    const n = Math.floor((t - L.warm) / (L.on + L.off)), from = L.warm + n * (L.on + L.off);
    return t < from + L.on ? { ph: 'fuerte', until: from + L.on, n: n + 1 } : { ph: 'recupera', until: from + L.on + L.off, n: n + 1 };
  }
  // Parte del objetivo que toca en cada momento
  function share(t, plan) {
    const L = level(plan), { ph } = phase(t, plan), up = t / L.warm, down = clamp((t - plan.min * 60 + L.cool) / L.cool, 0, 1);
    if (ph === 'calentar') return L.on ? .35 + .3 * up : .6 + .4 * up;
    if (ph === 'calma') return L.on ? REST - .15 * down : 1 - .5 * down;
    return ph === 'recupera' ? REST : 1;
  }
  const kcal = plan => { let s = 0; for (let t = 5; t < plan.min * 60; t += 10) s += share(t, plan) * plan.watts * 10; return s / 4184 / .24; };

  // plan: {level, min, watts, base, lo, hi, grade}. Se guarda con la sesión. Devuelve qué mostrar.
  // beat 0 si no hay pulso; hi nulo si no se guía por pulso.
  function guide(plan, t, dt, power, cadence, beat) {
    const L = level(plan), { ph } = phase(t, plan), steady = ph === 'principal', byPulse = !!(plan.hi && beat);
    // Cada tipo de tramo recuerda su pendiente, para que el cambio de fuerte a suave sea inmediato.
    if (L.on && plan.ph !== ph) {
      plan.seen ??= {};
      if (plan.ph) plan.seen[plan.ph] = plan.grade;
      if (ph === 'fuerte') plan.grade = plan.seen.fuerte ?? plan.grade + 1;
      else if (ph === 'recupera') plan.grade = plan.seen.recupera ?? Math.min(plan.grade, plan.seen.calentar ?? 0);
      plan.avg = null; plan.settle = 8;
    }
    plan.ph = ph;
    plan.settle = Math.max(0, (plan.settle || 0) - dt);
    plan.avg = plan.avg == null ? power : plan.avg + (power - plan.avg) * Math.min(1, dt / (L.on ? 5 : 8));
    plan.hr = !beat ? null : plan.hr == null ? beat : plan.hr + (beat - plan.hr) * Math.min(1, dt / (L.on ? 5 : 10));
    const over = byPulse ? plan.hr - plan.hi : 0;
    if (byPulse && power > 0) {
      // El pulso tarda en responder: se corrige como mucho cada 20 segundos, y solo se sube en la parte principal de los ritmos constantes.
      plan.wait = (plan.wait ?? 20) - dt;
      if (plan.wait <= 0) {
        if (over > 0) {
          plan.watts = Math.max(30, plan.watts - Math.max(over > 8 ? 10 : 5, L.on ? Math.round(plan.watts * .08) : 0)); plan.wait = 20;
          if (L.on) { plan.grade = Math.max(MIN, plan.grade - .4); if (plan.seen?.fuerte != null) plan.seen.fuerte = Math.max(MIN, plan.seen.fuerte - .4); }
        } else if (steady && plan.hr < plan.lo) { plan.watts = Math.min(Math.round(plan.base * 1.3), plan.watts + 3); plan.wait = 20; }
      }
    }
    const goal = Math.round(plan.watts * share(t, plan)), gap = goal - plan.avg, speed = L.on ? 2 : 1;
    if (power > 0 && !plan.settle && Math.abs(gap) > 4 && !(gap > 0 && (cadence < 50 || over > 0)))
      plan.grade = clamp(plan.grade + clamp(gap * .001, -.06, .04) * speed * dt, MIN, L.max);
    const margin = Math.max(10, goal * .15);
    const state = !power ? 'para' : over > 0 ? 'baja' : plan.settle ? 'bien' : byPulse && steady ? (plan.hr < plan.lo ? 'sube' : 'bien')
      : gap < -margin ? 'baja' : gap > margin ? 'sube' : 'bien';
    return { ph, goal, byPulse, state, high: over > 0 };
  }
  // Botón «Más suave»: baja el objetivo un 15 % y afloja el rodillo al momento
  function ease(plan) {
    plan.watts = plan.base = Math.max(30, Math.round(plan.watts * .85)); plan.wait = 60;
    plan.grade = Math.max(MIN, plan.grade - .7);
    for (const k in plan.seen || {}) plan.seen[k] = Math.max(MIN, plan.seen[k] - .7);
  }
  return { LEVELS, level, range, phase, share, kcal, guide, ease };
})();
