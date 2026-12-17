// All the helper packs as tools. Pure calculators are "read" risk (they change nothing). Anything that saves has an undo.

import { Collection } from '../store.js';
import { uid, clip } from '../util.js';
import { convert, knownUnits } from './units.js';
import * as eng from './engineering.js';
import * as plan from './planning.js';
import * as arch from './arch.js';
import * as code from './code.js';
import * as work from './work.js';
import { Research, citation } from './research.js';

const str = (description) => ({ type: 'string', description });
const num = (description) => ({ type: 'number', description });
const obj = (properties, required = []) => ({ type: 'object', properties, required });
const calc = (name, description, properties, required, fn) => ({ name, description, risk: 'read', parameters: obj(properties, required), async run(a) { return { result: await fn(a) }; } });

export function packTools({ store, now = () => new Date() }) {
  const research = new Research(store, now);
  const adrs = new Collection(store, 'adr', () => uid('a'));
  const colls = { source: research.coll, adr: adrs };

  const tools = [
    // ----- everyday and engineering
    calc('convert_units', 'Convert between units: length, mass, volume, speed, pressure, energy, power (kW/hp/PS), torque (Nm/lb-ft), force, temperature, fuel economy (L/100km, km/l, mpg), data, time.', { value: num('Number.'), from: str('Unit, e.g. km/h.'), to: str('Unit, e.g. mph.') }, ['value', 'from', 'to'],
      ({ value, from, to }) => ({ value, from, to, result: convert(value, from, to) })),
    calc('list_units', 'Show which units Jini can convert.', {}, [], () => knownUnits()),
    calc('tyre_size', 'Decode a tyre code like 205/55R16: overall diameter, circumference, revs per km.', { code: str('Tyre code.') }, ['code'], ({ code: c }) => eng.tyreSize(c)),
    calc('vehicle_speed', 'Road speed from engine rpm, gear ratio, final drive and tyre diameter.', { rpm: num('Engine rpm.'), gear_ratio: num('Gear ratio.'), final_drive: num('Final drive ratio.'), tyre_diameter_mm: num('Tyre diameter in mm (see tyre_size).') }, ['rpm', 'gear_ratio', 'final_drive', 'tyre_diameter_mm'],
      (a) => eng.vehicleSpeed({ rpm: a.rpm, gearRatio: a.gear_ratio, finalDrive: a.final_drive, tyreDiameterMm: a.tyre_diameter_mm })),
    calc('gear_table', 'Speed in every gear at a chosen rpm.', { gears: { type: 'array', items: { type: 'number' }, description: 'Gear ratios 1st to last.' }, final_drive: num('Final drive.'), tyre_diameter_mm: num('Tyre diameter mm.'), rpm: num('Engine rpm.') }, ['gears', 'final_drive', 'tyre_diameter_mm', 'rpm'],
      (a) => eng.gearTable({ gears: a.gears, finalDrive: a.final_drive, tyreDiameterMm: a.tyre_diameter_mm, rpm: a.rpm })),
    calc('engine_power', 'Power from torque and rpm (give torque_nm), or torque from power and rpm (give power_kw).', { torque_nm: num('Torque in Nm.'), power_kw: num('Power in kW.'), rpm: num('Engine rpm.') }, ['rpm'], (a) => eng.enginePower({ torqueNm: a.torque_nm, powerKw: a.power_kw, rpm: a.rpm })),
    calc('engine_geometry', 'Displacement from bore, stroke and cylinders; compression ratio too if you give the clearance volume.', { bore_mm: num('Bore.'), stroke_mm: num('Stroke.'), cylinders: num('Cylinders.'), clearance_cc: num('Clearance volume per cylinder in cc (optional).') }, ['bore_mm', 'stroke_mm', 'cylinders'],
      (a) => eng.engineGeometry({ boreMm: a.bore_mm, strokeMm: a.stroke_mm, cylinders: a.cylinders, clearanceCc: a.clearance_cc })),
    calc('stopping_distance', 'Stopping distance: reaction plus braking. Friction 0.7 dry road, about 0.4 wet.', { speed_kmh: num('Speed.'), reaction_s: num('Reaction time (default 1.5).'), friction: num('Tyre-road friction (default 0.7).'), grade_percent: num('Slope, negative downhill.') }, ['speed_kmh'],
      (a) => eng.stoppingDistance({ speedKmh: a.speed_kmh, reactionS: a.reaction_s, friction: a.friction, gradePercent: a.grade_percent })),
    calc('wheel_force', 'Wheel torque and pushing force from engine torque, gearing and tyre size (and acceleration if you give the mass).', { engine_torque_nm: num('Engine torque.'), gear_ratio: num('Gear ratio.'), final_drive: num('Final drive.'), tyre_diameter_mm: num('Tyre diameter.'), efficiency: num('Drivetrain efficiency (default 0.9).'), mass_kg: num('Vehicle mass (optional).') }, ['engine_torque_nm', 'gear_ratio', 'final_drive', 'tyre_diameter_mm'],
      (a) => eng.wheelForce({ engineTorqueNm: a.engine_torque_nm, gearRatio: a.gear_ratio, finalDrive: a.final_drive, tyreDiameterMm: a.tyre_diameter_mm, efficiency: a.efficiency, massKg: a.mass_kg })),
    calc('ohms_law', 'Voltage, current, resistance, power: give any two, get all four.', { voltage: num('Volts.'), current: num('Amps.'), resistance: num('Ohms.'), power: num('Watts.') }, [], (a) => eng.ohmsLaw(a)),
    calc('fuel_cost', 'Fuel needed and cost for a trip.', { distance_km: num('Distance.'), litres_per_100km: num('Consumption.'), price_per_litre: num('Price per litre.') }, ['distance_km', 'litres_per_100km', 'price_per_litre'],
      (a) => eng.fuelCost({ distanceKm: a.distance_km, litresPer100km: a.litres_per_100km, pricePerLitre: a.price_per_litre })),

    // ----- planning and work
    calc('critical_path', 'Project schedule: which tasks cannot slip, how much slack the rest have, and the total days.', { tasks: { type: 'array', description: 'Each: { id, days, after: [ids it waits for], name }.', items: { type: 'object' } } }, ['tasks'], ({ tasks }) => plan.criticalPath(tasks)),
    calc('decision_matrix', 'Compare options by weighted criteria (scores 0 to 10). Says how close the call is and which criterion could flip it.', { criteria: { type: 'array', items: { type: 'object' }, description: '[{ name, weight }]' }, options: { type: 'array', items: { type: 'object' }, description: '[{ name, scores: { criterionName: 0-10 } }]' } }, ['criteria', 'options'], (a) => plan.decisionMatrix(a)),
    calc('estimate_time', 'Three-point estimate (optimistic, likely, pessimistic) with a safe number to plan with.', { optimistic: num('Best case.'), likely: num('Most likely.'), pessimistic: num('Worst case.') }, ['optimistic', 'likely', 'pessimistic'], (a) => plan.pert(a)),
    calc('date_math', 'Days between dates, add days or business days, weekday of a date.', { op: { type: 'string', enum: ['between', 'add', 'add_business', 'weekday'] }, from: str('YYYY-MM-DD.'), to: str('YYYY-MM-DD (for between).'), days: num('Days to add.') }, ['op', 'from'], (a) => plan.dateMath(a)),
    calc('convert_timezone', 'Convert a clock time between time zones (names like Africa/Nairobi, Europe/London, America/New_York).', { date: str('YYYY-MM-DD.'), time: str('HH:MM.'), from: str('Zone.'), to: str('Zone.') }, ['date', 'time', 'from', 'to'], (a) => plan.convertTime(a)),
    calc('summarize_text', 'Pick the most important sentences from a text (no rewriting, works offline).', { text: str('Text.'), sentences: num('How many (default 3).') }, ['text'], ({ text, sentences }) => work.extractiveSummary(text, Math.min(10, sentences || 3))),
    calc('extract_actions', 'Pull action items (who, what, by when) out of meeting notes.', { notes: str('Meeting notes.') }, ['notes'], ({ notes }) => work.extractActions(notes)),
    calc('write_from_template', `Fill a ready letter (English or Swahili). Templates: ${work.templateNames().join(', ')}.`, { template: str('Template name.'), language: { type: 'string', enum: ['en', 'sw'] }, fields: { type: 'object', description: 'name, topic, offer, when, me, done, next, blocked, a1, a2, a3' } }, ['template'], (a) => work.fillTemplate(a)),
    calc('check_readability', 'How easy a text is to read, and which sentences are too long.', { text: str('Text.') }, ['text'], ({ text }) => work.readability(text)),

    // ----- architecture
    calc('capacity_estimate', 'Back-of-envelope sizing: requests per second, bandwidth, storage per year, servers.', { daily_users: num('Daily active users.'), requests_per_user_per_day: num('Requests each.'), peak_factor: num('Busy hour vs average (default 3).'), avg_payload_kb: num('KB per request (default 10).'), write_share: num('Share of requests that save data (default 0.1).'), bytes_per_write: num('Bytes stored per write (default 1000).'), years: num('Years to keep (default 1).'), rps_per_server: num('Requests per second one server handles (default 200).') }, ['daily_users', 'requests_per_user_per_day'],
      (a) => arch.capacity({ dailyUsers: a.daily_users, requestsPerUserPerDay: a.requests_per_user_per_day, peakFactor: a.peak_factor, avgPayloadKb: a.avg_payload_kb, writeShare: a.write_share, bytesPerWrite: a.bytes_per_write, years: a.years, rpsPerServer: a.rps_per_server })),
    calc('availability_math', 'What 99.9% means in downtime, or the combined availability of components in a chain (serial) or with backups (parallel).', { availability_percent: num('For downtime (like 99.9).'), components: { type: 'array', items: { type: 'number' }, description: 'Availabilities in percent.' }, mode: { type: 'string', enum: ['serial', 'parallel'] } }, [],
      (a) => (a.components ? arch.combine({ components: a.components, mode: a.mode }) : arch.downtime(a.availability_percent))),
    calc('threat_model', 'A checklist of security questions (STRIDE) for each part of a system you describe.', { components: { type: 'array', items: { type: 'string' }, description: 'e.g. ["login page", "orders API", "database"].' }, data: { type: 'array', items: { type: 'string' }, description: 'Kinds of data kept.' } }, ['components'], (a) => arch.threatModel(a)),
    { name: 'adr_add', description: 'Write down an architecture decision: context, options, what you chose and why, and the consequences.', risk: 'write',
      parameters: obj({ title: str('Decision title.'), context: str('Why this had to be decided.'), options: { type: 'array', items: { type: 'string' } }, decision: str('What was chosen.'), reasons: str('Why.'), consequences: str('What this makes easier and harder.') }, ['title', 'decision']),
      async run(a) { const n = (await adrs.all()).length + 1; const x = await adrs.add({ number: n, title: clip(a.title, 120), context: clip(a.context || '', 800), options: (a.options || []).map(String).slice(0, 8), decision: clip(a.decision, 400), reasons: clip(a.reasons || '', 800), consequences: clip(a.consequences || '', 800), status: 'accepted' }); return { result: { id: x.id, number: n }, undo: { op: 'pack-remove', coll: 'adr', id: x.id } }; } },
    { name: 'adr_list', description: 'List recorded architecture decisions, or show one in full by number.', risk: 'read', parameters: obj({ number: num('Decision number (optional).') }),
      async run({ number }) { const all = (await adrs.all()).sort((a, b) => a.number - b.number); if (number) { const x = all.find((d) => d.number === number); if (!x) throw new Error('No such decision.'); return { result: `ADR ${x.number}: ${x.title} (${x.status})\n\nContext: ${x.context}\nOptions: ${x.options.join('; ')}\nDecision: ${x.decision}\nReasons: ${x.reasons}\nConsequences: ${x.consequences}` }; } return { result: all.map((d) => ({ number: d.number, title: d.title, status: d.status })) }; } },

    // ----- coding (no files needed)
    calc('regex_test', 'Try a regular expression on some text and see every match.', { pattern: str('Pattern.'), flags: str('Flags (i, m, s, u).'), text: str('Text to test on.') }, ['pattern', 'text'], (a) => code.regexTest(a)),
    calc('json_check', 'Check JSON is valid (with the line and column of an error), pretty-print it, or read one value by path like a.b[0].c.', { text: str('JSON text.'), path: str('Optional path.') }, ['text'], (a) => code.jsonCheck(a)),
    calc('text_diff', 'Show the lines added and removed between two texts.', { a: str('Old text.'), b: str('New text.') }, ['a', 'b'], ({ a, b }) => code.textDiff(a, b)),
    calc('code_outline', 'List the functions and classes in some source code (JavaScript, Python, Java, Go, Rust).', { text: str('Source code.') }, ['text'], ({ text }) => code.codeOutline(text)),
    calc('find_todos', 'Find TODO, FIXME and HACK notes in some source code.', { text: str('Source code.') }, ['text'], ({ text }) => code.findTodos(text)),
    calc('hash_text', 'Hash some text (SHA-256 by default).', { text: str('Text.'), algo: str('SHA-1, SHA-256, SHA-384 or SHA-512.') }, ['text'], async ({ text, algo }) => ({ hash: await code.hashText(text, algo) })),
    calc('encode_text', 'Encode or decode text: base64, base64-decode, url, url-decode, hex.', { text: str('Text.'), mode: str('Mode.') }, ['text', 'mode'], ({ text, mode }) => ({ result: code.encodeText(text, mode) })),

    // ----- research notebook
    { name: 'source_add', description: 'Save a finding with where it came from. Build up notes, then ask for a research_brief.', risk: 'write',
      parameters: obj({ topic: str('Topic.'), claim: str('What the source says, in your words.'), url: str('Link (strongly advised).'), title: str('Title of the page or paper.'), quote: str('A short exact quote (optional).'), confidence: { type: 'string', enum: ['low', 'medium', 'high'] } }, ['topic', 'claim']),
      async run(a) { const x = await research.add(a); return { result: { id: x.id, topic: x.topic }, undo: { op: 'pack-remove', coll: 'source', id: x.id } }; } },
    { name: 'research_topics', description: 'List research topics and how many notes each has.', risk: 'read', parameters: obj({}), async run() { return { result: await research.topics() }; } },
    { name: 'research_brief', description: 'Turn your saved notes on a topic into a numbered, cited brief that also lists its weak spots.', risk: 'read', parameters: obj({ topic: str('Topic.') }, ['topic']), async run({ topic }) { return { result: await research.brief(topic) }; } },
    { name: 'cite_sources', description: 'Reference list for a topic in APA or Harvard style.', risk: 'read', parameters: obj({ topic: str('Topic.'), style: { type: 'string', enum: ['apa', 'harvard'] } }, ['topic']),
      async run({ topic, style }) { const n = await research.forTopic(topic); if (!n.length) throw new Error('No notes on that topic yet.'); return { result: n.map((x) => citation(x, style)).sort() }; } },
  ];

  const undo = async (u) => { if (u.op === 'pack-remove' && colls[u.coll]) { await colls[u.coll].remove(u.id); return true; } return false; };
  return { tools, undo, research };
}
