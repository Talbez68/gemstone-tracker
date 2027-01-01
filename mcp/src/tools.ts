/* The tools an assistant (Claude, Muse...) gets. Each one reads or changes the
   same gemstones.json the app syncs through, via gemstones.ts. */
import {
  addStone, addVendor, change, deleteStone, Drive, findStone, findTrip, load, SHAPES, stoneView,
  tripTotals, updateStone, UserError, vendorCode, vendorTotals, type State,
} from './gemstones';

export const INSTRUCTIONS = `This is the Gemstone Tracker: a gem trader's record of the stones he buys on each business trip.
Data is organised as trips (נסיעות) -> vendors (ספקים) -> stones. Names of trips and vendors are usually in Hebrew; answer in the language the user writes in.
Each stone has: serial (סריה, like MS-03: the vendor's code and a running number, given automatically), weight in carats (משקל), number of stones in the lot (מספר אבנים),
shape (צורה), cost per carat (עלות לקראט), total cost = weight x cost per carat (סה"כ עלות, worked out automatically), notes (הערות), and maybe a certificate photo.
Money is in US dollars. When a trip is not named, tools use the most recent trip: say which trip you used.
Before adding, changing or deleting, repeat back what you are about to do in one line if the user's request is at all unclear.
Changes sync to the user's phone and computer through Google Drive within a minute or so of the app being open.`;

const json = (o: unknown) => ({ content: [{ type: 'text' as const, text: JSON.stringify(o, null, 1) }] });
async function run(fn: () => Promise<unknown>) {
  try { return json(await fn()); }
  catch (e: any) {
    return { isError: true, content: [{ type: 'text' as const, text: e instanceof UserError ? e.message : 'Error: ' + (e && e.message || e) }] };
  }
}
const newId = (p: string) => p + Math.random().toString(36).slice(2, 9);

/* JSON Schema, written out (the MCP tool format) */
type Schema = Record<string, any>;
const str = (description?: string): Schema => ({ type: 'string', ...(description ? { description } : {}) });
const numOrStr = (description: string): Schema => ({ type: ['number', 'string'], description });
const num = (description?: string): Schema => ({ type: 'number', ...(description ? { description } : {}) });
const obj = (properties: Record<string, Schema>, required: string[] = []): Schema =>
  ({ type: 'object', properties, ...(required.length ? { required } : {}), additionalProperties: false });

const tripArg = str('Trip name (or part of it), date YYYY-MM-DD, or id. Leave out for the most recent trip.');
const stoneTripArg = str('Trip name, date or id. Only needed if the same serial is in more than one trip.');
const stoneFields = {
  weight: numOrStr('Weight in carats, e.g. 1.25'),
  stones: numOrStr('How many stones in this lot (whole number)'),
  shape: str('One of: ' + SHAPES.join(', ')),
  cost: numOrStr('Cost per carat in USD'),
  notes: str('Free-text notes'),
};

export type Tool = {
  name: string; title: string; description: string; inputSchema: Schema;
  annotations?: Record<string, boolean>;
  call: (args: any) => Promise<{ content: { type: 'text'; text: string }[]; isError?: boolean }>;
};

/* the arguments an assistant sends, checked against the tool's schema */
export function checkArgs(schema: Schema, args: any) {
  if (args == null) args = {};
  if (typeof args !== 'object' || Array.isArray(args)) throw new UserError('Arguments must be an object.');
  for (const k of schema.required || []) if (args[k] === undefined || args[k] === null || args[k] === '') throw new UserError(`Missing "${k}".`);
  for (const [k, v] of Object.entries(args)) {
    const p = schema.properties[k];
    if (!p) throw new UserError(`Unknown argument "${k}". Arguments: ${Object.keys(schema.properties).join(', ') || 'none'}.`);
    if (v === undefined || v === null) continue;
    const types = ([] as string[]).concat(p.type);
    if (!types.includes(typeof v)) throw new UserError(`"${k}" must be ${types.join(' or ')}.`);
  }
  return args;
}

export function tools(drive: () => Promise<Drive>): Tool[] {
  const list: Tool[] = [];
  const server = { registerTool(name: string, cfg: Omit<Tool, 'name' | 'call'>, cb: (a: any) => Promise<any>) {
    list.push({ name, ...cfg, call: (args: any) => { try { args = checkArgs(cfg.inputSchema, args); } catch (e: any) { return run(async () => { throw e; }); } return cb(args); } });
  } };

  server.registerTool('list_trips', {
    title: 'List trips',
    description: 'All business trips, newest first, with how many vendors and stones each has and its total carats and cost.',
    inputSchema: obj({}),
    annotations: { readOnlyHint: true },
  }, async () => run(async () => {
    const { state } = await load(await drive());
    return [...state!.trips].sort((a, b) => (b.date || '').localeCompare(a.date || ''))
      .map((t) => ({ id: t.id, name: t.name, date: t.date || '', ...tripTotals(t), vendor_names: t.vendors.map((v) => v.name) }));
  }));

  server.registerTool('get_trip', {
    title: 'Show a trip',
    description: 'One trip in full: every vendor with its code, totals, and stones (serial, weight, count, shape, cost per carat, total cost, notes). Optionally only one vendor.',
    inputSchema: obj({ trip: tripArg, vendor: str('Only this vendor (name or code)') }),
    annotations: { readOnlyHint: true },
  }, async ({ trip, vendor }) => run(async () => {
    const { state } = await load(await drive());
    const t = findTrip(state!, trip);
    const vs = t.vendors.filter((v) => !vendor || v.name === vendor || vendorCode(state!, v).toLowerCase() === vendor.toLowerCase() || v.name.includes(vendor));
    if (vendor && !vs.length) throw new UserError(`No vendor "${vendor}" in "${t.name}". Vendors: ${t.vendors.map((v) => v.name).join(', ')}.`);
    return { id: t.id, name: t.name, date: t.date || '', totals: tripTotals(t), currency: state!.currency,
      vendors: vs.map((v) => ({ id: v.id, name: v.name, code: vendorCode(state!, v), totals: vendorTotals(v),
        stones: v.rows.filter((r) => r.weight || r.stones || r.shape || r.cost || r.notes || r.cert || r.serial).map(stoneView) })) };
  }));

  server.registerTool('search_stones', {
    title: 'Search stones',
    description: 'Find stones across all trips (or one trip) by serial, shape, vendor, words in the notes, and weight or cost-per-carat ranges. Returns up to 200 matches.',
    inputSchema: obj({
      text: str('Matches serial, notes, vendor name or shape'),
      trip: str('Only this trip (name, date or id)'),
      vendor: str('Only this vendor (name or code)'),
      shape: str(),
      min_weight: num('Minimum weight in carats'), max_weight: num('Maximum weight in carats'),
      min_cost: num('Minimum cost per carat'), max_cost: num('Maximum cost per carat'),
    }),
    annotations: { readOnlyHint: true },
  }, async (a) => run(async () => {
    const { state } = await load(await drive());
    const st = state as State;
    const trips = a.trip ? [findTrip(st, a.trip)] : st.trips;
    const lc = (s: any) => String(s ?? '').toLowerCase();
    const out: any[] = [];
    for (const t of trips) for (const v of t.vendors) {
      if (a.vendor && !(lc(v.name).includes(lc(a.vendor)) || lc(vendorCode(st, v)) === lc(a.vendor))) continue;
      for (const r of v.rows) {
        if (!(r.weight || r.stones || r.shape || r.cost || r.notes || r.cert)) continue;
        const w = parseFloat(r.weight), c = parseFloat(r.cost);
        if (a.shape && lc(r.shape) !== lc(a.shape)) continue;
        if (a.min_weight != null && !(w >= a.min_weight)) continue;
        if (a.max_weight != null && !(w <= a.max_weight)) continue;
        if (a.min_cost != null && !(c >= a.min_cost)) continue;
        if (a.max_cost != null && !(c <= a.max_cost)) continue;
        if (a.text && ![r.serial, r.notes, v.name, r.shape].some((x) => lc(x).includes(lc(a.text)))) continue;
        out.push({ trip: t.name, trip_date: t.date || '', vendor: v.name, ...stoneView(r) });
      }
    }
    return { matches: out.length, stones: out.slice(0, 200) };
  }));

  server.registerTool('get_stone', {
    title: 'Show a stone',
    description: 'One stone by its serial (e.g. MS-03). If the serial is used in more than one trip, give the trip too.',
    inputSchema: obj({ serial: str('e.g. MS-03'), trip: stoneTripArg }, ['serial']),
    annotations: { readOnlyHint: true },
  }, async ({ serial, trip }) => run(async () => {
    const { state } = await load(await drive());
    const h = findStone(state!, serial, trip);
    return { trip: h.trip.name, trip_date: h.trip.date || '', vendor: h.vendor.name, ...stoneView(h.stone) };
  }));

  server.registerTool('add_stone', {
    title: 'Add a stone',
    description: 'Add a stone to a vendor in a trip. The serial is given automatically (vendor code + next number) unless one is passed. Total cost is worked out from weight x cost per carat.',
    inputSchema: obj({ trip: tripArg, vendor: str('Vendor name or code, e.g. שפירא or MS'),
      serial: str('Only if he wants a specific serial'), ...stoneFields }, ['vendor']),
  }, async ({ trip, vendor, serial, ...f }) => run(async () => {
    const id = newId('r');
    return change(await drive(), (doc, clock) => addStone(doc, clock, { trip, vendor, stone: { serial, ...f }, newId: id }));
  }));

  server.registerTool('update_stone', {
    title: 'Change a stone',
    description: 'Change some fields of a stone, found by serial. Only the fields given are changed.',
    inputSchema: obj({ serial: str('The stone to change, e.g. MS-03'), trip: stoneTripArg,
      new_serial: str('Rename the serial'), ...stoneFields }, ['serial']),
    annotations: { idempotentHint: true },
  }, async ({ serial, trip, new_serial, ...f }) => run(async () =>
    change(await drive(), (doc, clock) => updateStone(doc, clock, { stone: serial, trip, changes: { serial: new_serial, ...f } }))));

  server.registerTool('delete_stone', {
    title: 'Delete a stone',
    description: 'Remove a stone from its vendor. Confirm with the user first. It can be brought back from the app\'s version history (↩️ שחזר גרסה קודמת).',
    inputSchema: obj({ serial: str('e.g. MS-03'), trip: stoneTripArg }, ['serial']),
    annotations: { destructiveHint: true },
  }, async ({ serial, trip }) => run(async () =>
    change(await drive(), (doc, clock) => deleteStone(doc, clock, { stone: serial, trip }))));

  server.registerTool('add_vendor', {
    title: 'Add a vendor',
    description: 'Add a vendor to a trip. The code (2 to 6 English capital letters, e.g. RM) makes the serials RM-01, RM-02... If the vendor had a code on an earlier trip it is reused.',
    inputSchema: obj({ trip: tripArg, name: str('Vendor name'), code: str('2 to 6 English capital letters') }, ['name']),
  }, async ({ trip, name, code }) => run(async () => {
    const vid = newId('v'), rowId = newId('r');
    return change(await drive(), (doc, clock) => addVendor(doc, clock, { trip, name, code, newId: vid, rowId }));
  }));
  return list;
}
