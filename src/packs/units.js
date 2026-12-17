// Unit conversion with no libraries. Linear units go through a base unit; temperature and fuel economy have their own rules.

const T = {
  length: { base: 'm', u: { mm: 0.001, cm: 0.01, m: 1, km: 1000, in: 0.0254, ft: 0.3048, yd: 0.9144, mi: 1609.344, nmi: 1852 } },
  mass: { base: 'kg', u: { mg: 1e-6, g: 0.001, kg: 1, t: 1000, lb: 0.45359237, oz: 0.028349523125 } },
  volume: { base: 'l', u: { ml: 0.001, cc: 0.001, l: 1, m3: 1000, gal: 3.785411784, galuk: 4.54609, qt: 0.946352946, pt: 0.473176473, floz: 0.0295735295625 } },
  speed: { base: 'm/s', u: { 'm/s': 1, 'km/h': 1 / 3.6, mph: 0.44704, kn: 1852 / 3600 } },
  pressure: { base: 'pa', u: { pa: 1, kpa: 1e3, mpa: 1e6, bar: 1e5, mbar: 100, psi: 6894.757293168, atm: 101325, mmhg: 133.322387415 } },
  energy: { base: 'j', u: { j: 1, kj: 1e3, mj: 1e6, wh: 3600, kwh: 3.6e6, cal: 4.184, kcal: 4184, btu: 1055.05585262 } },
  power: { base: 'w', u: { w: 1, kw: 1e3, mw: 1e6, hp: 745.69987158227, ps: 735.49875, bhp: 745.69987158227 } },
  torque: { base: 'nm', u: { nm: 1, lbft: 1.3558179483314004, kgm: 9.80665 } },
  force: { base: 'n', u: { n: 1, kn: 1e3, lbf: 4.4482216152605, kgf: 9.80665 } },
  data: { base: 'b', u: { b: 1, kb: 1e3, mb: 1e6, gb: 1e9, tb: 1e12, kib: 1024, mib: 1048576, gib: 1073741824 } },
  time: { base: 's', u: { ms: 0.001, s: 1, min: 60, h: 3600, day: 86400, week: 604800 } },
};
const ALIAS = { kph: 'km/h', kmh: 'km/h', 'km/hr': 'km/h', mps: 'm/s', metre: 'm', meter: 'm', metres: 'm', meters: 'm', kilometre: 'km', kilometer: 'km', mile: 'mi', miles: 'mi', inch: 'in', inches: 'in', foot: 'ft', feet: 'ft',
  kilogram: 'kg', pound: 'lb', pounds: 'lb', lbs: 'lb', litre: 'l', liter: 'l', litres: 'l', liters: 'l', gallon: 'gal', 'gal(us)': 'gal', 'gal(uk)': 'galuk', 'n·m': 'nm', 'lb-ft': 'lbft', 'lb·ft': 'lbft', 'ft-lb': 'lbft', 'ft·lb': 'lbft',
  kilowatt: 'kw', horsepower: 'hp', hour: 'h', hours: 'h', hr: 'h', minute: 'min', minutes: 'min', second: 's', seconds: 's', days: 'day', weeks: 'week', 'm³': 'm3', pascal: 'pa', newton: 'n', joule: 'j' };
const TEMP = new Set(['c', 'f', 'k']);
const FUEL = { 'l/100km': 1, 'km/l': 1, mpg: 1, mpguk: 1 };

const norm = (u) => { const x = String(u).trim().toLowerCase().replace(/°/g, '').replace(/\s+/g, ''); return ALIAS[x] || x; };
const find = (u) => { for (const [k, v] of Object.entries(T)) if (u in v.u) return k; return null; };

function toL100(v, u) { if (u === 'l/100km') return v; if (u === 'km/l') return 100 / v; if (u === 'mpg') return 235.214583 / v; return 282.480936 / v; }
function fromL100(l, u) { if (u === 'l/100km') return l; if (u === 'km/l') return 100 / l; if (u === 'mpg') return 235.214583 / l; return 282.480936 / l; }
const round = (x) => Math.abs(x) >= 1000 ? Math.round(x * 100) / 100 : Number(x.toPrecision(8));

export function convert(value, from, to) {
  const v = Number(value); if (!Number.isFinite(v)) throw new Error('The value must be a number.');
  const a = norm(from), b = norm(to);
  if (TEMP.has(a) && TEMP.has(b)) {
    const k = a === 'c' ? v + 273.15 : a === 'f' ? (v - 32) * 5 / 9 + 273.15 : v;
    if (k < 0) throw new Error('That is below absolute zero.');
    return round(b === 'c' ? k - 273.15 : b === 'f' ? (k - 273.15) * 9 / 5 + 32 : k);
  }
  if (a in FUEL && b in FUEL) { if (v <= 0) throw new Error('Fuel economy must be above zero.'); return round(fromL100(toL100(v, a), b)); }
  const ka = find(a), kb = find(b);
  if (!ka || !kb) throw new Error(`I do not know the unit "${!ka ? from : to}".`);
  if (ka !== kb) throw new Error(`Cannot convert ${ka} to ${kb}.`);
  return round(v * T[ka].u[a] / T[kb].u[b]);
}
export const knownUnits = () => ({ ...Object.fromEntries(Object.entries(T).map(([k, v]) => [k, Object.keys(v.u)])), temperature: ['c', 'f', 'k'], 'fuel economy': Object.keys(FUEL) });
