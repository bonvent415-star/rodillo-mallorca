// Entreno por tiempo: calentamiento, parte principal a esfuerzo cómodo y vuelta a la calma.
// Regula la pendiente del rodillo poco a poco para acercarse a un objetivo de potencia; con el reloj, el pulso ajusta ese objetivo.
const Entreno = (() => {
  const WARM = 300, COOL = 300, MIN = -1, MAX = 4; // segundos, y límites de la pendiente (%)
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  // Esfuerzo suave: 60 a 70 % del pulso máximo estimado (208 menos 0,7 por la edad). Es orientativo: el máximo real puede variar 10 latidos o más.
  const range = age => age >= 14 && age <= 95 ? [.6, .7].map(k => Math.round((208 - .7 * age) * k)) : null;
  const phase = (t, min) => t < WARM ? 'calentar' : t < min * 60 - COOL ? 'principal' : 'calma';
  // Parte del objetivo que toca en cada momento
  function share(t, min) {
    const end = min * 60;
    return t < WARM ? .6 + .4 * t / WARM : t < end - COOL ? 1 : 1 - .5 * clamp((t - end + COOL) / COOL, 0, 1);
  }
  const kcal = (min, watts) => { let s = 0; for (let t = 5; t < min * 60; t += 10) s += share(t, min) * watts * 10; return s / 4184 / .24; };

  // plan: {min, watts, base, lo, hi, grade}. Se guarda con la sesión. Devuelve qué mostrar.
  // now en segundos; beat 0 si no hay pulso; lo y hi nulos si no se guía por pulso.
  function guide(plan, t, dt, power, cadence, beat) {
    const ph = phase(t, plan.min), byPulse = !!(plan.lo && beat);
    plan.avg = plan.avg == null ? power : plan.avg + (power - plan.avg) * Math.min(1, dt / 8);
    plan.hr = !beat ? null : plan.hr == null ? beat : plan.hr + (beat - plan.hr) * Math.min(1, dt / 10);
    if (byPulse && power > 0) {
      // El pulso tarda en responder: se corrige como mucho cada 20 segundos, y para subir hace falta la parte principal.
      plan.wait = (plan.wait ?? 20) - dt;
      if (plan.wait <= 0) {
        const over = plan.hr - plan.hi;
        if (over > 0) { plan.watts = Math.max(30, plan.watts - (over > 8 ? 10 : 5)); plan.wait = 20; }
        else if (ph === 'principal' && plan.hr < plan.lo) { plan.watts = Math.min(Math.round(plan.base * 1.3), plan.watts + 3); plan.wait = 20; }
      }
    }
    const goal = Math.round(plan.watts * share(t, plan.min)), gap = goal - plan.avg;
    if (power > 0 && Math.abs(gap) > 4 && !(gap > 0 && cadence < 50)) plan.grade = clamp(plan.grade + clamp(gap * .001, -.06, .04) * dt, MIN, MAX);
    const margin = Math.max(10, goal * .15);
    const state = !power ? 'para' : byPulse && plan.hr > plan.hi ? 'baja' : byPulse && ph === 'principal' ? (plan.hr < plan.lo ? 'sube' : 'bien')
      : gap < -margin ? 'baja' : gap > margin ? 'sube' : 'bien';
    return { ph, goal, byPulse, state };
  }
  return { WARM, COOL, range, phase, share, kcal, guide };
})();
