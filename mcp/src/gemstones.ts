/* ============================================================
   Gemstone Tracker data, as the MCP server sees it.

   The app keeps everything in one gemstones.json in Google Drive, in the
   "stone by stone" format (SYNC_FORMAT 2) described in gemstone-tracker.html:
   a flat `doc` where every trip, vendor and stone is an entity, and every
   field carries a hybrid-clock stamp. Devices merge field by field, the
   later stamp winning.

   This file speaks that same format, so an edit made through the MCP server
   is just one more device as far as the phone and the PC are concerned:
   - it only ever changes the fields it means to, each with a fresh stamp
     that sorts after every stamp already in the file;
   - it never removes anything: a delete is the same _del marker the app uses;
   - it writes the same file body the app writes (state + doc, with the
     far-future savedAt that keeps old app versions from pushing over it).

   Nothing here depends on Cloudflare: it runs in Node for the tests too.
   ============================================================ */

export type Fields = Record<string, any>;
export type Entity = { k: string; f: Fields; t: Record<string, string> };
export type Doc = { e: Record<string, Entity>; o: Record<string, { ids: string[]; t: string }> };

export type Stone = {
  id: string; serial: string; weight: string; stones: string; shape: string;
  cost: string; cert: string; notes: string; [k: string]: any;
};
export type Vendor = { id: string; name: string; code?: string; rows: Stone[]; [k: string]: any };
export type Trip = { id: string; name: string; date?: string; vendors: Vendor[]; activeId?: string | null; [k: string]: any };
export type State = { currency: string; trips: Trip[]; vendorCodes?: Record<string, string>; activeTripId?: string; [k: string]: any };

export const SYNC_FORMAT = 2;
export const OLD_APP_GUARD = '9999-12-31T23:59:59.999Z';
export const DRIVE_FILENAME = 'gemstones.json';
export const SHAPES = ['Round', 'Oval', 'Pear', 'Marquise', 'Emerald', 'Cushion', 'Princess', 'Radiant', 'Asscher', 'Heart', 'Trillion', 'Baguette', 'Rough'];
export const STONE_FIELDS = ['serial', 'weight', 'stones', 'shape', 'cost', 'notes'] as const;
const VENDOR_CODE_RE = /^[A-Z]{2,6}$/;

/** A mistake in what was asked (unknown trip, bad value...). The message is shown to the assistant as is. */
export class UserError extends Error {}

export const clone = <T>(o: T): T => (o == null ? o : JSON.parse(JSON.stringify(o)));
const same = (a: any, b: any) => JSON.stringify(a === undefined ? null : a) === JSON.stringify(b === undefined ? null : b);
const rid = (p: string) => p + Math.random().toString(36).slice(2, 9);

/* ---------------- hybrid clock, the app's stamp format ---------------- */
/* "<ms base36>.<counter>.<device>", sortable as text. The clock starts past
   every stamp already in the file, so what we write always counts as newer. */
export class Clock {
  ms = 0; c = 0; dev: string;
  constructor(doc: Doc | null, dev = 'mcp' + Math.random().toString(36).slice(2, 5), now = () => Date.now()) {
    this.dev = dev; this.now = now;
    if (doc) {
      for (const id in doc.e) for (const k in doc.e[id].t) this.seen(doc.e[id].t[k]);
      for (const id in doc.o) this.seen(doc.o[id].t);
    }
  }
  private now: () => number;
  private seen(st: string) {
    if (!st) return; const p = st.split('.'); const ms = parseInt(p[0], 36), c = parseInt(p[1], 36);
    if (!isFinite(ms)) return;
    if (ms > this.ms || (ms === this.ms && c > this.c)) { this.ms = ms; this.c = c; }
  }
  stamp(): string {
    const now = this.now();
    if (now > this.ms) { this.ms = now; this.c = 0; } else this.c++;
    return this.ms.toString(36).padStart(9, '0') + '.' + this.c.toString(36).padStart(4, '0') + '.' + this.dev;
  }
}

/* ---------------- doc -> the screens' view (same as the app's projectDoc) ---------------- */
function unflat(f: Fields) {
  const o: Fields = {};
  for (const k of Object.keys(f)) {
    if (k[0] === '_') continue; const v = f[k]; if (v === null || v === undefined) continue;
    const dot = k.indexOf('.');
    if (dot > 0) { const a = k.slice(0, dot), b = k.slice(dot + 1); (o[a] = o[a] && typeof o[a] === 'object' ? o[a] : {})[b] = v; }
    else o[k] = v;
  }
  return o;
}
export function kids(doc: Doc, cid: string, kind: string): string[] {
  const live = (id: string) => { const e = doc.e[id]; return !!e && e.f._del !== true; };
  const out: string[] = [], have = new Set<string>(), o = doc.o[cid];
  const ok = (id: string) => { const e = doc.e[id]; return !!e && e.k === kind && e.f._p === cid && live(id) && !have.has(id); };
  if (o) for (const id of o.ids) if (ok(id)) { out.push(id); have.add(id); }
  const rest = Object.keys(doc.e).filter(ok).sort((a, b) => ((doc.e[a].t._p || '') + a).localeCompare((doc.e[b].t._p || '') + b));
  return out.concat(rest);
}
export function projectDoc(doc: Doc, prev?: Partial<State> | null): State {
  const st = unflat(doc.e._root ? doc.e._root.f : {}) as State;
  const pTrips: Record<string, any> = {}; ((prev && prev.trips) || []).forEach((t: any) => (pTrips[t.id] = t));
  st.trips = kids(doc, '_root', 'trip').map((tid) => {
    const t = Object.assign({ id: tid }, unflat(doc.e[tid].f)) as Trip;
    t.vendors = kids(doc, tid, 'vendor').map((vid) => {
      const v = Object.assign({ id: vid }, unflat(doc.e[vid].f)) as Vendor;
      v.rows = kids(doc, vid, 'row').map((r) => Object.assign({ id: r }, unflat(doc.e[r].f)) as Stone);
      return v;
    });
    const was = pTrips[tid];
    t.activeId = was && was.activeId && (was.activeId === '__summary__' || t.vendors.some((v) => v.id === was.activeId))
      ? was.activeId : (t.vendors[0] && t.vendors[0].id) || null;
    return t;
  });
  st.currency = st.currency || '$';
  st.activeTripId = prev && st.trips.some((t) => t.id === prev.activeTripId) ? prev.activeTripId : st.trips[0] && st.trips[0].id;
  return st;
}

/* ---------------- the file in Drive ---------------- */
export type Parsed = { json: any; doc: Doc | null; state: State | null };
export function parseFile(txt: string): Parsed {
  let j: any; try { j = JSON.parse(txt); } catch { throw new Error('gemstones.json in Drive could not be read (damaged file). Open the app once to repair it.'); }
  if (j && j.format >= 2 && j.doc && j.doc.e) return { json: j, doc: j.doc, state: projectDoc(j.doc, j.state) };
  const s = j && j.state ? j.state : j;
  if (s && Array.isArray(s.trips)) return { json: j, doc: null, state: s };
  throw new Error('gemstones.json in Drive is not a Gemstone Tracker file.');
}
/** The file body, exactly the shape the app writes (drivePayload in the app). */
export function fileBody(doc: Doc, prevJson: any, dev: string): string {
  const st = Object.assign({}, projectDoc(doc, prevJson && prevJson.state), { savedAt: OLD_APP_GUARD });
  return JSON.stringify({ app: 'gemstone-tracker', format: SYNC_FORMAT, savedAt: OLD_APP_GUARD, writtenAt: new Date().toISOString(),
    device: dev, state: st, doc });
}

/* ---------------- reading: numbers, totals, finding things ---------------- */
const num = (v: any) => { const n = parseFloat(v); return isFinite(n) ? n : 0; };
const round = (n: number, d = 2) => Math.round(n * 10 ** d) / 10 ** d;
export const hasData = (r: Stone) => !!(r.weight || r.stones || r.shape || r.cost || r.notes || r.cert);
export const vendorCode = (st: State, v: Vendor) => ((v && v.code) || (st.vendorCodes && st.vendorCodes[v.name]) || '').toUpperCase();

export function stoneView(r: Stone) {
  return {
    id: r.id, serial: r.serial || '', weight_ct: r.weight || '', stones: r.stones || '', shape: r.shape || '',
    cost_per_ct: r.cost || '', total_cost: round(num(r.weight) * num(r.cost)), notes: r.notes || '', has_certificate: !!r.cert,
  };
}
export function vendorTotals(v: Vendor) {
  const rows = v.rows.filter(hasData);
  return { stones: rows.length, pieces: rows.reduce((a, r) => a + num(r.stones), 0),
    total_weight_ct: round(rows.reduce((a, r) => a + num(r.weight), 0), 3),
    total_cost: round(rows.reduce((a, r) => a + num(r.weight) * num(r.cost), 0)) };
}
export function tripTotals(t: Trip) {
  const vs = t.vendors.map(vendorTotals);
  return { vendors: t.vendors.length, stones: vs.reduce((a, x) => a + x.stones, 0),
    total_weight_ct: round(vs.reduce((a, x) => a + x.total_weight_ct, 0), 3), total_cost: round(vs.reduce((a, x) => a + x.total_cost, 0)) };
}
const norm = (s: any) => String(s ?? '').trim().toLowerCase();

/** A trip by id, name (whole or part) or date. Without one: the most recent trip. */
export function findTrip(st: State, q?: string): Trip {
  if (!st.trips.length) throw new UserError('There are no trips yet.');
  if (!q || !q.trim()) {
    return st.trips.reduce((best, t) => ((t.date || '') >= (best.date || '') ? t : best), st.trips[0]);
  }
  const n = norm(q);
  const exact = st.trips.filter((t) => t.id === q || norm(t.name) === n || t.date === q.trim());
  if (exact.length === 1) return exact[0];
  const part = exact.length ? exact : st.trips.filter((t) => norm(t.name).includes(n));
  if (part.length === 1) return part[0];
  const list = st.trips.map((t) => `"${t.name}" (${t.date || 'no date'})`).join(', ');
  if (!part.length) throw new UserError(`No trip matches "${q}". Trips: ${list}.`);
  throw new UserError(`More than one trip matches "${q}": ${part.map((t) => `"${t.name}" (${t.date || ''}, id ${t.id})`).join(', ')}. Say which one.`);
}
/** A vendor in a trip by id, name or code. */
export function findVendor(st: State, t: Trip, q: string): Vendor {
  const n = norm(q);
  const hit = t.vendors.filter((v) => v.id === q || norm(v.name) === n || norm(vendorCode(st, v)) === n);
  if (hit.length === 1) return hit[0];
  const part = hit.length ? hit : t.vendors.filter((v) => norm(v.name).includes(n));
  if (part.length === 1) return part[0];
  const list = t.vendors.map((v) => `${v.name}${vendorCode(st, v) ? ' (' + vendorCode(st, v) + ')' : ''}`).join(', ');
  if (!part.length) throw new UserError(`No vendor "${q}" in trip "${t.name}". Vendors there: ${list || 'none'}.`);
  throw new UserError(`More than one vendor matches "${q}" in trip "${t.name}": ${list}. Say which one.`);
}
/** A stone by id or serial. A serial can repeat across trips, so a trip narrows it. */
export function findStone(st: State, serialOrId: string, tripQ?: string) {
  const trips = tripQ ? [findTrip(st, tripQ)] : st.trips;
  const n = norm(serialOrId);
  const hits: { trip: Trip; vendor: Vendor; stone: Stone }[] = [];
  for (const trip of trips) for (const vendor of trip.vendors) for (const stone of vendor.rows) {
    if (stone.id === serialOrId || (n && norm(stone.serial) === n)) hits.push({ trip, vendor, stone });
  }
  if (hits.length === 1) return hits[0];
  if (!hits.length) throw new UserError(`No stone "${serialOrId}"${tripQ ? ` in trip "${trips[0].name}"` : ''}.`);
  throw new UserError(`Stone ${serialOrId} is in more than one trip: ${hits.map((h) => `"${h.trip.name}" (${h.trip.date || ''})`).join(', ')}. Say which trip.`);
}
export function nextSerialNum(st: State, v: Vendor) {
  const code = vendorCode(st, v); if (!code) return 1;
  const re = new RegExp('^' + code + '-0*(\\d+)$', 'i'); let mx = 0;
  v.rows.forEach((r) => { const m = (r.serial || '').trim().match(re); if (m) mx = Math.max(mx, parseInt(m[1], 10)); });
  return mx + 1;
}
const makeSerial = (code: string, n: number) => code + '-' + String(n).padStart(2, '0');

/* ---------------- checking what he typed ---------------- */
export type StoneInput = { serial?: string; weight?: number | string; stones?: number | string; shape?: string; cost?: number | string; notes?: string };
export function cleanStoneInput(inp: StoneInput): Fields {
  const out: Fields = {};
  const numField = (k: 'weight' | 'cost' | 'stones', int = false) => {
    const v = inp[k]; if (v === undefined || v === null) return;
    if (v === '') { out[k] = ''; return; }
    const n = typeof v === 'number' ? v : parseFloat(String(v).replace(',', '.'));
    if (!isFinite(n) || n < 0) throw new UserError(`${k} must be a positive number (got "${v}").`);
    if (int && !Number.isInteger(n)) throw new UserError(`stones is a count of stones, a whole number (got "${v}").`);
    out[k] = String(Number(n.toPrecision(12)));
  };
  numField('weight'); numField('cost'); numField('stones', true);
  if (inp.shape !== undefined && inp.shape !== null) {
    const s = String(inp.shape).trim();
    if (s === '') out.shape = '';
    else {
      const hit = SHAPES.find((x) => x.toLowerCase() === s.toLowerCase());
      if (!hit) throw new UserError(`Unknown shape "${s}". Shapes: ${SHAPES.join(', ')}.`);
      out.shape = hit;
    }
  }
  if (inp.notes !== undefined && inp.notes !== null) out.notes = String(inp.notes);
  if (inp.serial !== undefined && inp.serial !== null) out.serial = String(inp.serial).trim();
  return out;
}

/* ---------------- changing the doc, one stamped field at a time ---------------- */
function setF(ent: Entity, k: string, v: any, clock: Clock) {
  if (k in ent.f && same(ent.f[k], v)) return false;
  ent.f[k] = v; ent.t[k] = clock.stamp(); return true;
}
function newEntity(doc: Doc, id: string, kind: string, parent: string, fields: Fields, clock: Clock) {
  const e: Entity = { k: kind, f: {}, t: {} }; doc.e[id] = e;
  setF(e, '_p', parent, clock); setF(e, '_del', false, clock);
  for (const k of Object.keys(fields)) setF(e, k, fields[k], clock);
  return e;
}
function appendOrder(doc: Doc, cid: string, kind: string, id: string, clock: Clock) {
  const ids = kids(doc, cid, kind).filter((x) => x !== id); ids.push(id);
  doc.o[cid] = { ids, t: clock.stamp() };
}

export function addStone(doc: Doc, clock: Clock, a: { trip?: string; vendor: string; stone: StoneInput; newId?: string }) {
  const st = projectDoc(doc);
  const trip = findTrip(st, a.trip), vendor = findVendor(st, trip, a.vendor);
  const f = cleanStoneInput(a.stone);
  const code = vendorCode(st, vendor);
  if (f.serial && vendor.rows.some((r) => norm(r.serial) === norm(f.serial)))
    throw new UserError(`${vendor.name} already has a stone ${f.serial} in "${trip.name}".`);
  // a new vendor starts with one empty line (CODE-01) waiting to be filled: fill that first, like he would
  const blank = vendor.rows.find((r) => !hasData(r));
  let id: string;
  if (blank) {
    id = blank.id;
    const e = doc.e[id];
    if (!f.serial && !(blank.serial || '').trim() && code) f.serial = makeSerial(code, nextSerialNum(st, vendor));
    for (const k of Object.keys(f)) setF(e, k, f[k], clock);
  } else {
    id = a.newId || rid('r');
    const fields: Fields = { serial: f.serial || (code ? makeSerial(code, nextSerialNum(st, vendor)) : ''),
      weight: '', stones: '', shape: '', cost: '', cert: '', notes: '', ...f };
    fields.serial = fields.serial || '';
    newEntity(doc, id, 'row', vendor.id, fields, clock);
    appendOrder(doc, vendor.id, 'row', id, clock);
  }
  const now = projectDoc(doc);
  const s = findStone(now, id);
  return { trip: trip.name, vendor: vendor.name, stone: stoneView(s.stone) };
}

export function updateStone(doc: Doc, clock: Clock, a: { stone: string; trip?: string; changes: StoneInput }) {
  const st = projectDoc(doc);
  const hit = findStone(st, a.stone, a.trip);
  const f = cleanStoneInput(a.changes);
  if (!Object.keys(f).length) throw new UserError('Nothing to change: give at least one of serial, weight, stones, shape, cost, notes.');
  if (f.serial !== undefined) {
    if (!f.serial) throw new UserError('A serial cannot be empty.');
    if (hit.vendor.rows.some((r) => r.id !== hit.stone.id && norm(r.serial) === norm(f.serial)))
      throw new UserError(`${hit.vendor.name} already has a stone ${f.serial}.`);
  }
  const e = doc.e[hit.stone.id];
  const before = stoneView(hit.stone);
  let n = 0; for (const k of Object.keys(f)) if (setF(e, k, f[k], clock)) n++;
  const after = stoneView(findStone(projectDoc(doc), hit.stone.id).stone);
  return { trip: hit.trip.name, vendor: hit.vendor.name, changed_fields: n, before, after };
}

export function deleteStone(doc: Doc, clock: Clock, a: { stone: string; trip?: string }) {
  const st = projectDoc(doc);
  const hit = findStone(st, a.stone, a.trip);
  setF(doc.e[hit.stone.id], '_del', true, clock);
  return { trip: hit.trip.name, vendor: hit.vendor.name, deleted: stoneView(hit.stone) };
}

export function addVendor(doc: Doc, clock: Clock, a: { trip?: string; name: string; code?: string; newId?: string; rowId?: string }) {
  const st = projectDoc(doc);
  const trip = findTrip(st, a.trip);
  const name = String(a.name || '').trim();
  if (!name) throw new UserError('A vendor needs a name.');
  if (trip.vendors.some((v) => norm(v.name) === norm(name))) throw new UserError(`"${trip.name}" already has a vendor ${name}.`);
  let code = String(a.code || (st.vendorCodes && st.vendorCodes[name]) || '').trim().toUpperCase();
  if (code && !VENDOR_CODE_RE.test(code)) throw new UserError('A vendor code is 2 to 6 English letters, like RM or GEMS.');
  const vid = a.newId || rid('v'), rowId = a.rowId || rid('r');
  newEntity(doc, vid, 'vendor', trip.id, { name, code }, clock);
  appendOrder(doc, trip.id, 'vendor', vid, clock);
  // the same empty first line the app gives a new vendor
  newEntity(doc, rowId, 'row', vid, { serial: code ? makeSerial(code, 1) : '', weight: '', stones: '', shape: '', cost: '', cert: '', notes: '' }, clock);
  appendOrder(doc, vid, 'row', rowId, clock);
  if (code && doc.e._root) setF(doc.e._root, 'vendorCodes.' + name, code, clock);   // remembered for future trips, as the app does
  return { trip: trip.name, vendor: name, code, first_serial: code ? makeSerial(code, 1) : '' };
}

/* ---------------- Google Drive ---------------- */
type FetchFn = (url: string, init?: RequestInit) => Promise<Response>;
const API = 'https://www.googleapis.com/drive/v3';
const UPLOAD = 'https://www.googleapis.com/upload/drive/v3';

export class Drive {
  constructor(private token: string, private fetchFn: FetchFn = (u, i) => fetch(u, i)) {}
  private async call(url: string, init: RequestInit = {}) {
    const r = await this.fetchFn(url, { ...init, headers: { Authorization: 'Bearer ' + this.token, ...(init.headers || {}) } });
    if (r.status === 401 || r.status === 403) {
      const e: any = new Error('Google Drive refused access (' + r.status + '). Sign in to the connector again.'); e.status = r.status; throw e;
    }
    if (!r.ok) { const e: any = new Error('Google Drive error ' + r.status); e.status = r.status; throw e; }
    return r;
  }
  async findFile(): Promise<{ id: string } | null> {
    const q = encodeURIComponent(`name='${DRIVE_FILENAME}' and trashed=false`);
    const j: any = await (await this.call(`${API}/files?spaces=drive&orderBy=modifiedTime desc&fields=files(id,modifiedTime,webViewLink)&q=${q}`)).json();
    return (j.files && j.files[0]) || null;
  }
  async meta(id: string): Promise<{ id: string; version?: string; modifiedTime?: string }> {
    return (await this.call(`${API}/files/${id}?fields=id,version,modifiedTime,trashed`)).json();
  }
  async read(id: string) { return (await this.call(`${API}/files/${id}?alt=media`)).text(); }
  async revisions(id: string): Promise<{ id: string; modifiedTime: string }[]> {
    const j: any = await (await this.call(`${API}/files/${id}/revisions?fields=revisions(id,modifiedTime)&pageSize=200`)).json();
    return j.revisions || [];
  }
  async revision(id: string, rev: string) { return (await this.call(`${API}/files/${id}/revisions/${rev}?alt=media`)).text(); }
  async upload(id: string, body: string): Promise<{ id: string; version?: string; modifiedTime?: string }> {
    return (await this.call(`${UPLOAD}/files/${id}?uploadType=media&fields=id,version,modifiedTime`,
      { method: 'PATCH', headers: { 'Content-Type': 'application/json; charset=UTF-8' }, body })).json();
  }
}

const NO_FILE = 'No gemstones.json found in this Google account\'s Drive. Open the Gemstone Tracker app, connect it to Google Drive (☁️ סנכרן עם Google Drive) with this same Google account, then try again.';

/** Read the current data. */
export async function load(drive: Drive) {
  const f = await drive.findFile(); if (!f) throw new UserError(NO_FILE);
  return parseFile(await drive.read(f.id));
}

/**
 * Change the data: read the file, apply `op` to its doc, write it back.
 * If another device wrote in the meantime, start again from what it wrote,
 * so its edits are never pasted over (the app merges ours in the same way).
 */
export async function change<T>(drive: Drive, op: (doc: Doc, clock: Clock) => T, opts: { dev?: string; now?: () => number } = {}): Promise<T> {
  const f = await drive.findFile(); if (!f) throw new UserError(NO_FILE);
  let from: string | null = null;          // a revision to start from instead of the file (ours landed on top of it)
  for (let attempt = 0; attempt < 4; attempt++) {
    const meta = await drive.meta(f.id);
    const parsed = parseFile(from ?? await drive.read(f.id)); from = null;
    if (!parsed.doc) throw new UserError('The data in Drive was last written by an old version of the app. Open the app once (it upgrades the file), then try again.');
    const doc = clone(parsed.doc);
    const clock = new Clock(doc, opts.dev, opts.now);
    const result = op(doc, clock);
    if (same(doc, parsed.doc)) return result;                     // nothing actually changed
    const check = await drive.meta(f.id);
    if (check.version && meta.version && check.version !== meta.version) continue;   // someone wrote while we worked: redo on theirs
    const r = await drive.upload(f.id, fileBody(doc, parsed.json, clock.dev));
    if (!(meta.version && r.version && Number(r.version) > Number(meta.version) + 1)) return result;
    // another device wrote between our check and our write: ours sits on top of theirs.
    // Their copy is still in Drive's history; start again from it, so both survive.
    const revs = await drive.revisions(f.id);
    const theirs = revs.slice(0, -1).filter((rv) => !meta.modifiedTime || (rv.modifiedTime || '') > meta.modifiedTime).pop();
    if (!theirs) return result;
    from = await drive.revision(f.id, theirs.id);
  }
  throw new UserError('Google Drive kept changing while saving (another device is busy syncing). Try again in a minute.');
}
