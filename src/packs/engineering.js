// Engineering formulas, with the working shown so you can learn from them. Automotive first.

const PI = Math.PI, G = 9.80665;
const need = (o, ...ks) => { for (const k of ks) if (!Number.isFinite(Number(o[k])) || Number(o[k]) <= 0) throw new Error(`${k} must be a positive number.`); };
const r = (x, d = 2) => Math.round(x * 10 ** d) / 10 ** d;

export function tyreSize(code) {
  const m = /^\s*(\d{3})\s*\/\s*(\d{2})\s*(?:Z?R|-)\s*(\d{2})\s*$/i.exec(String(code));
  if (!m) throw new Error('Use a tyre code like 205/55R16.');
  const [w, ar, rim] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const sidewall = w * ar / 100, d = rim * 25.4 + 2 * sidewall, circ = PI * d;
  return { widthMm: w, aspectPercent: ar, rimInch: rim, sidewallMm: r(sidewall), diameterMm: r(d), circumferenceMm: r(circ), revsPerKm: r(1e6 / circ),
    working: `diameter = rim ${rim} x 25.4 + 2 x sidewall (${w} x ${ar}% = ${r(sidewall)} mm) = ${r(d)} mm; circumference = pi x diameter = ${r(circ)} mm` };
}
export function vehicleSpeed({ rpm, gearRatio, finalDrive, tyreDiameterMm }) {
  need({ rpm, gearRatio, finalDrive, tyreDiameterMm }, 'rpm', 'gearRatio', 'finalDrive', 'tyreDiameterMm');
  const wheelRpm = rpm / (gearRatio * finalDrive), kmh = wheelRpm * PI * tyreDiameterMm * 60 / 1e6;
  return { kmh: r(kmh), mph: r(kmh / 1.609344), wheelRpm: r(wheelRpm), working: `wheel rpm = ${rpm} / (${gearRatio} x ${finalDrive}) = ${r(wheelRpm)}; speed = wheel rpm x pi x ${tyreDiameterMm} mm x 60 / 1,000,000` };
}
export function gearTable({ gears, finalDrive, tyreDiameterMm, rpm }) {
  if (!Array.isArray(gears) || !gears.length) throw new Error('Give the gear ratios as a list.');
  return gears.map((g, i) => ({ gear: i + 1, ratio: g, overall: r(g * finalDrive, 3), kmhAtRpm: vehicleSpeed({ rpm, gearRatio: g, finalDrive, tyreDiameterMm }).kmh }));
}
export function enginePower({ torqueNm, powerKw, rpm }) {
  need({ rpm }, 'rpm'); const w = 2 * PI * rpm / 60;
  if (torqueNm !== undefined && torqueNm !== null) { need({ torqueNm }, 'torqueNm'); const kw = torqueNm * w / 1000; return { powerKw: r(kw), ps: r(kw / 0.73549875), hp: r(kw / 0.74569987), working: `P = torque x angular speed = ${torqueNm} Nm x ${r(w, 3)} rad/s = ${r(kw)} kW` }; }
  need({ powerKw }, 'powerKw'); const t = powerKw * 1000 / w;
  return { torqueNm: r(t), lbft: r(t / 1.3558179), working: `torque = power / angular speed = ${powerKw * 1000} W / ${r(w, 3)} rad/s = ${r(t)} Nm` };
}
export function engineGeometry({ boreMm, strokeMm, cylinders, clearanceCc }) {
  need({ boreMm, strokeMm, cylinders }, 'boreMm', 'strokeMm', 'cylinders');
  const per = PI / 4 * boreMm ** 2 * strokeMm / 1000, total = per * cylinders;
  const out = { sweptPerCylinderCc: r(per), displacementCc: r(total), litres: r(total / 1000, 3), boreStrokeRatio: r(boreMm / strokeMm, 3), working: `swept volume = pi/4 x bore^2 x stroke = ${r(per)} cc per cylinder, x ${cylinders} cylinders` };
  if (clearanceCc) { need({ clearanceCc }, 'clearanceCc'); out.compressionRatio = r((per + clearanceCc) / clearanceCc, 2); out.working += `; compression ratio = (swept + clearance) / clearance = ${out.compressionRatio}:1`; }
  return out;
}
export function stoppingDistance({ speedKmh, reactionS = 1.5, friction = 0.7, gradePercent = 0 }) {
  need({ speedKmh, friction }, 'speedKmh', 'friction');
  const v = speedKmh / 3.6, react = v * reactionS, a = G * (friction + gradePercent / 100); // uphill helps, downhill (negative) hurts
  if (a <= 0) throw new Error('That slope is too steep for this friction: the car cannot stop.');
  const brake = v * v / (2 * a);
  return { reactionM: r(react), brakingM: r(brake), totalM: r(react + brake), decelMs2: r(a), working: `reaction = v x t = ${r(v)} m/s x ${reactionS} s; braking = v^2 / (2 x a), a = g x (friction + grade) = ${r(a)} m/s^2` };
}
export function wheelForce({ engineTorqueNm, gearRatio, finalDrive, efficiency = 0.9, tyreDiameterMm, massKg }) {
  need({ engineTorqueNm, gearRatio, finalDrive, tyreDiameterMm }, 'engineTorqueNm', 'gearRatio', 'finalDrive', 'tyreDiameterMm');
  const wt = engineTorqueNm * gearRatio * finalDrive * efficiency, f = wt / (tyreDiameterMm / 2000);
  const out = { wheelTorqueNm: r(wt), tractiveForceN: r(f), working: `wheel torque = engine torque x gear x final drive x efficiency = ${r(wt)} Nm; force = torque / wheel radius` };
  if (massKg) { need({ massKg }, 'massKg'); out.accelerationMs2 = r(f / massKg); out.note = 'Ignores drag, rolling resistance and rotating inertia, so real acceleration is lower.'; }
  return out;
}
export function ohmsLaw({ voltage, current, resistance, power }) {
  const g = { V: voltage, I: current, R: resistance, P: power }; const have = Object.entries(g).filter(([, v]) => v !== undefined && v !== null && v !== '');
  if (have.length !== 2) throw new Error('Give exactly two of voltage, current, resistance, power.');
  have.forEach(([k, v]) => { if (!Number.isFinite(Number(v))) throw new Error(`${k} must be a number.`); });
  let { V, I, R, P } = Object.fromEntries(have.map(([k, v]) => [k, Number(v)]));
  const has = (k) => have.some(([x]) => x === k);
  if (has('V') && has('I')) { R = V / I; P = V * I; } else if (has('V') && has('R')) { I = V / R; P = V * V / R; } else if (has('I') && has('R')) { V = I * R; P = I * I * R; }
  else if (has('V') && has('P')) { I = P / V; R = V * V / P; } else if (has('I') && has('P')) { V = P / I; R = P / (I * I); } else { V = Math.sqrt(P * R); I = Math.sqrt(P / R); }
  if (![V, I, R, P].every(Number.isFinite)) throw new Error('Those values cannot be used (check for zero).');
  return { voltageV: r(V, 4), currentA: r(I, 4), resistanceOhm: r(R, 4), powerW: r(P, 4) };
}
export function fuelCost({ distanceKm, litresPer100km, pricePerLitre }) {
  need({ distanceKm, litresPer100km, pricePerLitre }, 'distanceKm', 'litresPer100km', 'pricePerLitre');
  const l = distanceKm * litresPer100km / 100; return { litres: r(l), cost: r(l * pricePerLitre), costPerKm: r(l * pricePerLitre / distanceKm, 3) };
}
