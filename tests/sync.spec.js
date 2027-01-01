// Two devices, one Google Drive: every edge case of the stone-by-stone sync.
//
// Each "device" is its own browser context (its own localStorage and
// IndexedDB, like a phone and a PC). They share one fake Google Drive that
// lives here in Node, so what one device writes the other really reads.
// The fake keeps a version number and a revision history per file, the way
// Drive does, so races and damaged files can be replayed exactly.
import { test, expect } from '@playwright/test';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { FakeDrive, fetchFor } from './fake-drive.js';
import * as G from '../mcp/src/gemstones.ts';
import { tools as mcpTools } from '../mcp/src/tools.ts';
import { handleMcp } from '../mcp/src/mcp.ts';

const STORAGE_KEY = 'gemstone-tracker-v2';
const PNG_B64 = 'iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAEklEQVR4nGP8z8Dwn4EIwDiqEAB1zwv1V0j5ZgAAAABJRU5ErkJggg==';

let server, origin;
test.beforeAll(async () => {
  server = http.createServer((req, res) => {
    const file = req.url.split('?')[0] === '/' ? '/gemstone-tracker.html' : req.url.split('?')[0];
    try {
      const body = fs.readFileSync(path.resolve('.' + file));
      res.writeHead(200, { 'Content-Type': file.endsWith('.js') ? 'text/javascript' : 'text/html' });
      res.end(body);
    } catch { res.writeHead(404); res.end('no'); }
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  origin = `http://localhost:${server.address().port}`;
});
test.afterAll(() => server && server.close());

/* ---------------- devices ---------------- */
function trip(id, name, vendors) { return { id, name, date: '2026-10-14', activeId: vendors[0].id, vendors }; }
function vendor(id, name, code, rows) { return { id, name, code, rows }; }
function row(serial, extra = {}) { return { serial, weight: '', stones: '', shape: '', cost: '', cert: '', notes: '', ...extra }; }
function oldState(trips) { return { currency: '$', activeTripId: trips[0].id, trips }; }

async function device(browser, drive, name, { local, clockAheadMs = 0, account } = {}) {
  const context = await browser.newContext();
  const dev = { name, context, offline: false, account };
  await context.route('https://www.googleapis.com/**', (route) => drive.handle(route, dev));
  await context.addInitScript(([key, st, ahead]) => {
    if (st && !localStorage.getItem(key)) localStorage.setItem(key, JSON.stringify(st));
    if (ahead) { const real = Date.now.bind(Date); Date.now = () => real() + ahead; }
    window.google = { accounts: { oauth2: { initTokenClient: (cfg) => ({
      callback: cfg.callback,
      requestAccessToken() { const cb = this.callback; setTimeout(() => cb({ access_token: 'tok', expires_in: 3600 }), 0); },
    }) } } };
  }, [STORAGE_KEY, local || null, clockAheadMs]);
  const page = await context.newPage();
  dev.page = page;
  dev.dialogs = [];
  page.on('dialog', (d) => { dev.dialogs.push(d.message()); d.accept(); });
  page.on('pageerror', (e) => { dev.errors = (dev.errors || []).concat(e.message); });
  dev.open = async () => { await page.goto(`${origin}/gemstone-tracker.html`); await page.waitForFunction(() => typeof driveSync === 'function'); };
  dev.connect = () => page.evaluate(() => connectDrive());
  dev.sync = () => page.evaluate(() => driveSync());
  dev.state = () => page.evaluate(() => state);
  dev.do = (fn, arg) => page.evaluate(fn, arg);
  await dev.open();
  return dev;
}
const vendorOf = (st, name) => st.trips.flatMap((t) => t.vendors).find((v) => v.name === name);
const rowOf = (st, vname, serial) => vendorOf(st, vname).rows.find((r) => r.serial === serial);

/* the starting point most tests share: one trip, vendor שפירא (MS) with two stones,
   already in Drive and on both devices */
async function twoDevices(browser, opts = {}) {
  const drive = new FakeDrive();
  const st = oldState([trip('t1', 'october 2026', [
    vendor('v1', 'שפירא', 'MS', [row('MS-01', { weight: '0.92', cost: '6000' }), row('MS-02', { weight: '1.10', cost: '5000' })]),
    vendor('v2', 'מזרחי', 'RM', [row('RM-01', { weight: '2', cost: '100' })]),
  ]), trip('t2', 'אוגוסט 2026', [vendor('v3', 'גולרן', 'RG', [row('RG-01', { weight: '3' })])])]);
  const pc = await device(browser, drive, 'pc', { local: st, ...(opts.pc || {}) });
  await pc.connect();
  const phone = await device(browser, drive, 'phone', opts.phone || {});
  await phone.connect();
  return { drive, pc, phone };
}

test.describe('two devices, one Drive', () => {
  test('different fields of the same stone, edited on each device: both edits stay', async ({ browser }) => {
    const { drive, pc, phone } = await twoDevices(browser);
    await pc.do(() => { state.trips[0].vendors[0].rows[0].weight = '0.95'; save(); });
    await phone.do(() => { state.trips[0].vendors[0].rows[0].cost = '6100'; save(); });
    await pc.sync(); await phone.sync(); await pc.sync();
    for (const d of [pc, phone]) {
      const r = rowOf(await d.state(), 'שפירא', 'MS-01');
      expect([r.weight, r.cost]).toEqual(['0.95', '6100']);
    }
    const r = rowOf(drive.data().state, 'שפירא', 'MS-01');
    expect([r.weight, r.cost]).toEqual(['0.95', '6100']);
  });

  test('the same field edited on both: the later edit wins and he is told', async ({ browser }) => {
    const { pc, phone } = await twoDevices(browser);
    await phone.do(() => { state.trips[0].vendors[0].rows[1].weight = '1.20'; save(); });
    await pc.page.waitForTimeout(20);
    await pc.do(() => { state.trips[0].vendors[0].rows[1].weight = '1.30'; save(); });
    await phone.sync(); await pc.sync(); await phone.sync();
    expect(rowOf(await pc.state(), 'שפירא', 'MS-02').weight).toBe('1.30');
    expect(rowOf(await phone.state(), 'שפירא', 'MS-02').weight).toBe('1.30');
    await expect(pc.page.locator('#syncNote')).toContainText('MS-02');
    await expect(pc.page.locator('#syncNote')).toContainText('1.20');
  });

  test('deleted on one device while edited on the other: the stone stays, with a note', async ({ browser }) => {
    const { pc, phone } = await twoDevices(browser);
    await pc.do(() => { state.trips[0].vendors[0].rows.splice(1, 1); save(); });
    await phone.do(() => { state.trips[0].vendors[0].rows[1].notes = 'GIA'; save(); });
    await pc.sync(); await phone.sync(); await pc.sync();
    for (const d of [pc, phone]) expect(rowOf(await d.state(), 'שפירא', 'MS-02').notes).toBe('GIA');
    await expect(phone.page.locator('#syncNote')).toContainText('MS-02');
  });

  test('a plain delete reaches the other device and does not come back', async ({ browser }) => {
    const { drive, pc, phone } = await twoDevices(browser);
    await pc.do(() => { state.trips[0].vendors[0].rows.splice(1, 1); save(); });
    await pc.sync(); await phone.sync(); await pc.sync();
    for (const d of [pc, phone]) expect(rowOf(await d.state(), 'שפירא', 'MS-02')).toBeUndefined();
    expect(rowOf(drive.data().state, 'שפירא', 'MS-02')).toBeUndefined();
  });

  test('both devices add a stone at once: the second one gets the next serial', async ({ browser }) => {
    const { pc, phone } = await twoDevices(browser);
    const addRow = () => { const v = state.trips[0].vendors[0]; const r = blankRow(); r.serial = makeSerial('MS', nextSerialNum(v)); r.weight = String(Math.random()).slice(0, 4); v.rows.push(r); save(); };
    await pc.do(addRow); await phone.do(addRow);
    await pc.sync(); await phone.sync(); await pc.sync();
    for (const d of [pc, phone]) {
      const serials = vendorOf(await d.state(), 'שפירא').rows.map((r) => r.serial);
      expect(serials.sort()).toEqual(['MS-01', 'MS-02', 'MS-03', 'MS-04']);
    }
    await expect(phone.page.locator('#syncNote')).toContainText('MS-04');
  });

  test('a vendor renamed on one device while stones are added on the other', async ({ browser }) => {
    const { pc, phone } = await twoDevices(browser);
    await pc.do(() => { state.trips[0].vendors[1].name = 'מזרחי רמת גן'; save(); });
    await phone.do(() => { const v = state.trips[0].vendors[1]; v.rows.push(Object.assign(blankRow(), { serial: 'RM-02', weight: '4' })); save(); });
    await pc.sync(); await phone.sync(); await pc.sync();
    for (const d of [pc, phone]) {
      const v = vendorOf(await d.state(), 'מזרחי רמת גן');
      expect(v.rows.map((r) => r.serial)).toEqual(['RM-01', 'RM-02']);
    }
  });

  test('a vendor deleted on one device while the other adds to it is kept', async ({ browser }) => {
    const { pc, phone } = await twoDevices(browser);
    await pc.do(() => { state.trips[0].vendors.splice(1, 1); save(); });
    await phone.do(() => { const v = state.trips[0].vendors[1]; v.rows.push(Object.assign(blankRow(), { serial: 'RM-02', weight: '4' })); save(); });
    await pc.sync(); await phone.sync(); await pc.sync();
    for (const d of [pc, phone]) expect(vendorOf(await d.state(), 'מזרחי').rows.length).toBe(2);
  });

  test('a new vendor on one device and a new trip on the other both arrive', async ({ browser }) => {
    const { pc, phone } = await twoDevices(browser);
    await pc.do(() => { state.trips[0].vendors.push(newVendor('פינק', 'PD')); save(); });
    await phone.do(() => { state.trips.push(newTrip('בנגקוק ינואר')); save(); });
    await pc.sync(); await phone.sync(); await pc.sync();
    for (const d of [pc, phone]) {
      const st = await d.state();
      expect(st.trips.map((t) => t.name)).toContain('בנגקוק ינואר');
      expect(st.trips[0].vendors.map((v) => v.name)).toEqual(['שפירא', 'מזרחי', 'פינק']);
    }
  });

  test('stones reordered on one device while edited on the other: no stone is lost', async ({ browser }) => {
    const { pc, phone } = await twoDevices(browser);
    await pc.do(() => { const r = state.trips[0].vendors[0].rows; r.reverse(); save(); });
    await phone.do(() => { const v = state.trips[0].vendors[0]; v.rows.push(Object.assign(blankRow(), { serial: 'MS-03', weight: '7' })); v.rows[0].notes = 'x'; save(); });
    await pc.sync(); await phone.sync(); await pc.sync();
    for (const d of [pc, phone]) {
      const rows = vendorOf(await d.state(), 'שפירא').rows;
      expect(rows.map((r) => r.serial).sort()).toEqual(['MS-01', 'MS-02', 'MS-03']);
      expect(rows.find((r) => r.serial === 'MS-01').notes).toBe('x');
    }
  });

  test('which trip is open stays per device', async ({ browser }) => {
    const { pc, phone } = await twoDevices(browser);
    await pc.do(() => { openTrip('t2'); });
    await pc.sync(); await phone.sync();
    expect((await pc.state()).activeTripId).toBe('t2');
    expect((await phone.state()).activeTripId).toBe('t1');
  });

  test('invoices opened on both devices at once still get different numbers', async ({ browser }) => {
    const { pc, phone } = await twoDevices(browser);
    phone.offline = true;                                    // the phone opens its invoice without seeing the PC's
    await phone.do(() => { state.activeTripId = 't2'; shipment(activeTrip()); });
    await pc.do(() => { shipment(state.trips[0]); save(); });
    await pc.sync();
    phone.offline = false;
    await phone.sync(); await pc.sync();
    const nums = async (d) => (await d.state()).trips.map((t) => t.shipment && t.shipment.number);
    const a = await nums(pc), b = await nums(phone);
    expect(a).toEqual(b);
    expect(a[0]).not.toBe(a[1]);
    expect(a.every(Boolean)).toBe(true);
  });

  test('opening the invoice screen checks Drive before taking a number', async ({ browser }) => {
    const { drive, pc, phone } = await twoDevices(browser);
    await pc.do(() => { shipment(state.trips[0]); save(); });
    await pc.sync();
    // the phone hasn't polled yet; opening the invoice for the other trip must still see 64911 taken
    await phone.do(() => { state.activeTripId = 't2'; showView('ship'); });
    await expect.poll(async () => (await phone.state()).trips.find((t) => t.id === 't2').shipment?.number).toBe('64912');
    await expect.poll(() => drive.data().state.trips.find((t) => t.id === 't2').shipment?.number).toBe('64912');
  });

  test('hours of offline work are queued, survive closing the app, and merge on reconnect', async ({ browser }) => {
    const { drive, pc, phone } = await twoDevices(browser);
    phone.offline = true;
    await phone.do(() => { state.trips[0].vendors[0].rows[0].notes = 'נכתב בטיסה'; save(); });
    await phone.sync();
    await expect(phone.page.locator('#driveUI .sync-chip')).toContainText('ממתינים');
    await phone.open();                                       // he closes and reopens the app, still offline
    expect(await phone.do(() => pendingCount())).toBeGreaterThan(0);
    await pc.do(() => { state.trips[0].vendors[0].rows[0].weight = '0.93'; save(); });
    await pc.sync();
    phone.offline = false;
    await phone.sync(); await pc.sync();
    const r = rowOf(drive.data().state, 'שפירא', 'MS-01');
    expect([r.notes, r.weight]).toEqual(['נכתב בטיסה', '0.93']);
    expect(await phone.do(() => pendingCount())).toBe(0);
    await expect(phone.page.locator('#driveUI .sync-chip')).toContainText('מסונכרן');
  });

  test("a device whose clock runs an hour ahead can't keep winning", async ({ browser }) => {
    const { pc, phone } = await twoDevices(browser, { phone: { clockAheadMs: 3600e3 } });
    await phone.do(() => { state.trips[0].vendors[0].rows[0].notes = 'מהטלפון'; save(); });
    await phone.sync(); await pc.sync();
    // the PC edits the same cell afterwards: it has seen the phone's edit, so its own comes after
    await pc.do(() => { state.trips[0].vendors[0].rows[0].notes = 'מהמחשב, אחר כך'; save(); });
    await pc.sync(); await phone.sync();
    expect(rowOf(await phone.state(), 'שפירא', 'MS-01').notes).toBe('מהמחשב, אחר כך');
  });

  test('two devices writing in the same second: the overwritten copy is read back from Drive history', async ({ browser }) => {
    const { drive, pc, phone } = await twoDevices(browser);
    await pc.do(() => { state.trips[0].vendors[0].rows[0].notes = 'מחשב'; save(); });
    await phone.do(() => { state.trips[0].vendors[1].rows[0].notes = 'טלפון'; save(); });
    // both read Drive's version first; the phone's write is held until the PC's has landed
    const data = '/upload/drive/v3/files/' + drive.byName('gemstones.json').id;   // the data file, not the daily backup
    const pcUpload = drive.gate((d, m, p) => d.name === 'pc' && m === 'PATCH' && p === data);
    const phoneUpload = drive.gate((d, m, p) => d.name === 'phone' && m === 'PATCH' && p === data);
    const a = pc.sync(), b = phone.sync();
    await pcUpload.hit; await phoneUpload.hit;               // both are past their read, about to write
    pcUpload.release(); await a;
    phoneUpload.release(); await b;                          // lands on top of the PC's write
    await pc.sync(); await phone.sync();
    const st = drive.data().state;
    expect(rowOf(st, 'שפירא', 'MS-01').notes).toBe('מחשב');
    expect(rowOf(st, 'מזרחי', 'RM-01').notes).toBe('טלפון');
    expect(drive.log.some((l) => /phone GET .*revisions/.test(l))).toBe(true);
  });

  test('a damaged file in Drive is skipped for the last good version, then repaired', async ({ browser }) => {
    const { drive, pc } = await twoDevices(browser);
    const f = drive.byName('gemstones.json');
    drive.write(f, f.body.slice(0, 200));                     // cut off half way
    await pc.do(() => { state.trips[0].vendors[0].rows[0].notes = 'אחרי התקלה'; save(); });
    await pc.sync();
    const st = drive.data().state;                             // parses again
    expect(rowOf(st, 'שפירא', 'MS-01').notes).toBe('אחרי התקלה');
    expect(rowOf(st, 'גולרן', 'RG-01').weight).toBe('3');
  });

  test('sign-in expired: edits wait, and go up after reconnecting', async ({ browser }) => {
    const { drive, pc } = await twoDevices(browser);
    await pc.do(() => { driveNeedsAuth = true; renderDriveUI(); state.trips[0].vendors[0].rows[0].notes = 'בזמן שהחיבור פג'; save(); });
    await expect(pc.page.locator('#driveBanner')).toContainText('פג');
    await pc.sync();
    expect(rowOf(drive.data().state, 'שפירא', 'MS-01').notes).toBe('');
    await pc.connect();
    expect(rowOf(drive.data().state, 'שפירא', 'MS-01').notes).toBe('בזמן שהחיבור פג');
  });

  test('a photo taken offline waits on the device, the other shows ⏳, then it arrives', async ({ browser }) => {
    const { drive, pc, phone } = await twoDevices(browser);
    phone.offline = true;
    await phone.page.locator('td.col-cert input[type=file]').first()
      .setInputFiles({ name: 'cert.png', mimeType: 'image/png', buffer: Buffer.from(PNG_B64, 'base64') });
    await expect(phone.page.locator('img.cert-thumb').first()).toBeVisible();
    // the row reaches Drive before the photo does (the phone comes back online for a moment, photo upload fails)
    phone.offline = false;
    const certUpload = drive.gate((d, m, p, u) => d.name === 'phone' && m === 'POST' && p === '/upload/drive/v3/files');
    const s = phone.sync();
    await certUpload.hit;
    await s;
    await pc.sync();
    await expect(pc.page.locator('.cert-missing').first()).toHaveText('⏳');
    certUpload.release();
    await expect.poll(() => Object.values(drive.files).some((f) => /^cert_/.test(f.name))).toBe(true);
    await expect(pc.page.locator('img.cert-thumb').first()).toBeVisible({ timeout: 15000 });
  });

  test('a photo still waiting after the app was closed is sent on the next sync', async ({ browser }) => {
    const { drive, phone } = await twoDevices(browser);
    phone.offline = true;
    await phone.page.locator('td.col-cert input[type=file]').first()
      .setInputFiles({ name: 'cert.png', mimeType: 'image/png', buffer: Buffer.from(PNG_B64, 'base64') });
    await expect(phone.page.locator('img.cert-thumb').first()).toBeVisible();
    await phone.open();
    phone.offline = false;
    await phone.sync();
    await expect.poll(() => Object.values(drive.files).some((f) => /^cert_/.test(f.name))).toBe(true);
    await expect.poll(() => phone.do(async () => (await idbGet('certQueue')).length)).toBe(0);
  });

  test('a removed photo goes to the Drive trash folder, not straight to deletion', async ({ browser }) => {
    const { drive, pc } = await twoDevices(browser);
    await pc.page.locator('td.col-cert input[type=file]').first()
      .setInputFiles({ name: 'cert.png', mimeType: 'image/png', buffer: Buffer.from(PNG_B64, 'base64') });
    await expect.poll(() => Object.values(drive.files).some((f) => /^cert_/.test(f.name))).toBe(true);
    await pc.page.locator('img.cert-thumb').first().click();
    await pc.page.locator('#certRemove').click();
    const trash = () => Object.values(drive.files).find((f) => f.name === 'trash');
    await expect.poll(() => { const t = trash(); const c = Object.values(drive.files).find((f) => /^cert_/.test(f.name)); return !!(t && c && c.parents.includes(t.id)); }).toBe(true);
    const c = Object.values(drive.files).find((f) => /^cert_/.test(f.name));
    expect(c.appProperties.trashedAt).toBeTruthy();
  });

  test('photos sitting in the trash for over 30 days and unused are emptied', async ({ browser }) => {
    const { drive, pc } = await twoDevices(browser);
    const root = Object.values(drive.files).find((f) => f.name === 'מעקב אבני חן');
    const trash = drive.add({ name: 'trash', mimeType: 'application/vnd.google-apps.folder', parents: [root.id] });
    drive.add({ name: 'cert_old.jpg', parents: [trash.id], body: 'x', appProperties: { trashedAt: '2026-01-01T00:00:00Z' } });
    drive.add({ name: 'cert_new.jpg', parents: [trash.id], body: 'x', appProperties: { trashedAt: new Date().toISOString() } });
    await pc.do(async () => { await idbDel('trashPurge'); await driveTrashPurge(); });
    expect(drive.byName('cert_old.jpg')).toBeUndefined();
    expect(drive.byName('cert_new.jpg')).toBeTruthy();
  });
});

test.describe('restore', () => {
  test('the שפירא case: restore brings back the emptied vendor and photo links, keeps newer work, and can be undone', async ({ browser }) => {
    const { drive, pc, phone } = await twoDevices(browser);
    // the backup from the morning: שפירא full, with a certificate on MS-01
    const backup = await pc.do(() => { const b = JSON.parse(JSON.stringify(state)); b.trips[0].vendors[0].rows[0].cert = 'cert_ms01.jpg'; b.backupAt = '2026-10-15T07:56:00.000Z'; return b; });
    // later: שפירא gets emptied, and something new is added elsewhere
    await phone.do(() => { const v = state.trips[0].vendors[0]; v.rows = [Object.assign(blankRow(), { serial: 'MS-01' })]; state.trips[0].vendors[1].rows[0].notes = 'חדש'; save(); });
    await phone.sync(); await pc.sync();
    // restore on the PC
    await pc.page.setInputFiles('input[type=file][accept=".json"]',
      { name: 'gemstones_backup_2026-10-15_0756.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(backup)) });
    const box = pc.page.locator('#rstOverlay');
    await expect(box).toContainText('gemstones_backup_2026-10-15_0756.json');
    await expect(box).toContainText('שפירא: 2');
    await expect(box).toContainText('1 קישורים לתמונות תעודה');
    await pc.page.locator('#rstMerge').click();
    await expect.poll(() => rowOf(drive.data().state, 'שפירא', 'MS-02')?.weight).toBe('1.10');
    let st = drive.data().state;
    expect(rowOf(st, 'שפירא', 'MS-01')).toMatchObject({ weight: '0.92', cert: 'cert_ms01.jpg' });
    expect(rowOf(st, 'מזרחי', 'RM-01').notes).toBe('חדש');                  // newer work untouched
    await phone.sync();
    expect(rowOf(await phone.state(), 'שפירא', 'MS-02').weight).toBe('1.10');
    // one tap undoes it, on every device
    await pc.page.locator('#undoToast button', { hasText: 'בטל' }).click();
    await expect.poll(() => vendorOf(drive.data().state, 'שפירא').rows.length).toBe(1);
    expect(rowOf(drive.data().state, 'מזרחי', 'RM-01').notes).toBe('חדש');
  });

  test('"replace everything" really replaces, on every device', async ({ browser }) => {
    const { drive, pc, phone } = await twoDevices(browser);
    const backup = oldState([trip('tx', 'רק זה', [vendor('vx', 'ספק יחיד', 'AB', [row('AB-01', { weight: '1' })])])]);
    await pc.page.setInputFiles('input[type=file][accept=".json"]',
      { name: 'b.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(backup)) });
    await pc.page.locator('#rstReplace').click();
    await expect.poll(() => drive.data().state.trips.map((t) => t.name)).toEqual(['רק זה']);
    await phone.sync();
    expect((await phone.state()).trips.map((t) => t.name)).toEqual(['רק זה']);
  });

  test('backup files carry the time in their name and inside', async ({ browser }) => {
    const { pc } = await twoDevices(browser);
    const dl = pc.page.waitForEvent('download');
    await pc.do(() => backupJSON());
    const d = await dl;
    expect(d.suggestedFilename()).toMatch(/^gemstones_backup_\d{4}-\d{2}-\d{2}_\d{4}\.json$/);
    const body = JSON.parse(fs.readFileSync(await d.path(), 'utf8'));
    expect(body.backupAt).toBeTruthy();
  });

  test('versions are kept every 4 hours, and a safety copy is listed before each restore', async ({ browser }) => {
    const { pc } = await twoDevices(browser);
    await pc.do(() => saveSnapshot());
    const keys = await pc.do(async () => (await snapAll()).map((r) => r.day));
    expect(keys.some((k) => /^\d{4}-\d{2}-\d{2} \d{2}:00$/.test(k))).toBe(true);
    await pc.page.setInputFiles('input[type=file][accept=".json"]',
      { name: 'b.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(await pc.state())) });
    await pc.page.locator('#rstReplace').click();
    await expect.poll(() => pc.do(async () => (await snapAll()).some((r) => r.label === 'לפני שחזור'))).toBe(true);
  });
});

test.describe('moving over and odd situations', () => {
  test('first switch: two devices with different copies are merged, nothing replaced, each copy kept aside', async ({ browser }) => {
    const drive = new FakeDrive();
    const base = [row('MS-01', { weight: '0.92' })];
    const pcState = oldState([trip('t1', 'october 2026', [vendor('v1', 'שפירא', 'MS', [...base, row('MS-02', { weight: '1.1' })])])]);
    const phoneState = oldState([trip('t1', 'october 2026', [vendor('v1', 'שפירא', 'MS', [row('MS-01', { weight: '0.92', notes: 'בטלפון' })]),
      vendor('v7', 'ניר', 'NR', [row('NR-01', { weight: '5' })])])]);
    // the Drive file an older version left: plain state, no stamps
    const old = { app: 'gemstone-tracker', savedAt: '2026-10-15T10:00:00.000Z', state: { ...phoneState, savedAt: '2026-10-15T10:00:00.000Z' } };
    const folder = drive.add({ name: 'מעקב אבני חן', mimeType: 'application/vnd.google-apps.folder' });
    const f = drive.add({ name: 'gemstones.json', parents: [folder.id], body: JSON.stringify(old) });
    // both devices were connected under the old version
    const pc = await device(browser, drive, 'pc', { local: pcState });
    await pc.do((id) => idbSet('drive', { fileId: id, link: '' }), f.id); await pc.open();
    const phone = await device(browser, drive, 'phone', { local: phoneState });
    await phone.do((id) => idbSet('drive', { fileId: id, link: '' }), f.id); await phone.open();
    await pc.sync(); await phone.sync(); await pc.sync();
    for (const d of [pc, phone]) {
      const st = await d.state();
      expect(vendorOf(st, 'שפירא').rows.map((r) => r.serial)).toEqual(['MS-01', 'MS-02']);
      expect(rowOf(st, 'שפירא', 'MS-01').notes).toBe('בטלפון');
      expect(vendorOf(st, 'ניר').rows[0].weight).toBe('5');
      expect(await d.do(async () => (await snapAll()).some((r) => /לפני מיזוג/.test(r.label || '')))).toBe(true);
    }
    expect(drive.data().format).toBe(2);
  });

  test('an older version of the app left open cannot wipe anything', async ({ browser }) => {
    const { drive, pc } = await twoDevices(browser);
    // an old tab adopts Drive's copy, deletes a vendor and writes the old way
    const d = drive.data();
    expect(d.savedAt > '9000').toBe(true);                    // what makes old tabs back off
    const oldTab = JSON.parse(JSON.stringify(d.state));
    oldTab.trips[0].vendors.splice(1, 1);
    oldTab.trips[0].vendors[0].rows[0].notes = 'מהלשונית הישנה';
    drive.write(drive.byName('gemstones.json'), JSON.stringify({ app: 'gemstone-tracker', savedAt: new Date().toISOString(), state: oldTab }));
    await pc.sync();
    const st = drive.data();
    expect(st.format).toBe(2);
    expect(vendorOf(st.state, 'מזרחי')).toBeTruthy();         // the missing vendor is not taken as deleted
    expect(rowOf(st.state, 'שפירא', 'MS-01').notes).toBe('מהלשונית הישנה');   // its edit is kept
  });

  test('connecting a device that synced before to an empty account asks first', async ({ browser }) => {
    const { drive, pc } = await twoDevices(browser);
    await pc.do(() => disconnectDrive(true));
    const empty = new FakeDrive();
    await pc.context.unroute('https://www.googleapis.com/**');
    const dev = { name: 'pc', account: 'someone.else@example.com' };
    await pc.context.route('https://www.googleapis.com/**', (route) => empty.handle(route, dev));
    pc.page.removeAllListeners('dialog');
    const asked = [];
    pc.page.on('dialog', (dl) => { asked.push(dl.message()); dl.type() === 'confirm' ? dl.dismiss() : dl.accept(); });
    await pc.connect();
    expect(asked.join('\n')).toContain('someone.else@example.com');
    expect(empty.byName('gemstones.json')).toBeUndefined();     // nothing uploaded to the wrong account
    expect(drive.byName('gemstones.json')).toBeTruthy();
  });

  test('the Drive file deleted by hand is rebuilt from the device', async ({ browser }) => {
    const { drive, pc } = await twoDevices(browser);
    delete drive.files[drive.byName('gemstones.json').id];
    await pc.sync();
    expect(vendorOf(drive.data().state, 'שפירא').rows.length).toBe(2);
  });

  test('Google saying "slow down" is waited out, not shown as an error', async ({ browser }) => {
    const { drive, pc } = await twoDevices(browser);
    let n = 0;
    await pc.context.route('https://www.googleapis.com/upload/**', async (route) => {
      if (n++ < 1) return route.fulfill({ status: 429, body: '{"error":{"message":"rateLimitExceeded"}}' });
      return route.fallback();
    });
    await pc.do(() => { state.trips[0].vendors[0].rows[0].notes = 'אחרי המתנה'; save(); });
    await pc.sync();
    expect(rowOf(drive.data().state, 'שפירא', 'MS-01').notes).toBe('אחרי המתנה');
    expect(await pc.do(() => driveStatus)).toBe('synced');
  });
});

test.describe('keeping him aware when Drive is not connected', () => {
  test('a window on start, a banner that stays, and a reminder every 2 minutes', async ({ browser }) => {
    const context = await browser.newContext();
    const page = await context.newPage();
    await page.clock.install();
    await page.goto(`${origin}/gemstone-tracker.html`);
    await expect(page.locator('#driveAsk')).toBeVisible();
    await page.locator('#driveAskLater').click();
    await expect(page.locator('#driveBanner')).toContainText('לא מחוברת');
    await expect(page.locator('#driveNag')).toBeHidden();
    await page.clock.fastForward(121000);
    await expect(page.locator('#driveNag')).toBeVisible();
    await expect(page.locator('#driveNag')).toContainText('רק במכשיר הזה');
    await page.clock.fastForward(21000);
    await expect(page.locator('#driveNag')).toBeHidden();       // it goes away on its own
    await page.clock.fastForward(120000);
    await expect(page.locator('#driveNag')).toBeVisible();      // and comes back
    await context.close();
  });

  test('no internet with nothing waiting does not nag; after 10 minutes of waiting changes it does', async ({ browser }) => {
    const { pc } = await twoDevices(browser);
    await pc.page.clock.install();
    await pc.open();                                          // timers from here on run on the test's clock
    pc.offline = true;
    await pc.page.clock.fastForward(121000);
    await expect(pc.page.locator('#driveNag')).toBeHidden();
    await pc.do(() => { state.trips[0].vendors[0].rows[0].notes = 'offline'; save(); });
    await pc.sync();
    await pc.page.clock.fastForward(5 * 60000);
    await expect(pc.page.locator('#driveNag')).toBeHidden();
    await pc.page.clock.fastForward(7 * 60000);
    await expect(pc.page.locator('#driveNag')).toContainText('ממתינים');
  });
});

test.describe('importing a vendor from an earlier trip', () => {
  const importGolran = (d) => d.do(async () => {
    openImportPreview('t2', 'v3');
    document.getElementById('impGo').click();
    await new Promise((r) => { const w = () => (document.getElementById('impOverlay').style.display === 'none' ? r() : setTimeout(w, 20)); w(); });
  });

  test('both devices import the same vendor at once: one set of stones, not two', async ({ browser }) => {
    const { drive, pc, phone } = await twoDevices(browser);
    await importGolran(pc); await importGolran(phone);
    await pc.sync(); await phone.sync(); await pc.sync();
    for (const st of [await pc.state(), await phone.state(), drive.data().state]) {
      const t1 = st.trips.find((t) => t.id === 't1');
      const g = t1.vendors.filter((v) => v.name === 'גולרן');
      expect(g.length).toBe(1);
      expect(g[0].rows.map((r) => [r.serial, r.weight])).toEqual([['RG-01', '3']]);
      expect(st.trips.find((t) => t.id === 't2').vendors[0].rows.length).toBe(1);   // the source is unchanged
    }
  });

  test('a photo taken on the other device is copied from Drive into the new trip\'s folder', async ({ browser }) => {
    const { drive, pc, phone } = await twoDevices(browser);
    await pc.do(() => { state.activeTripId = 't2'; save(); render(); });
    await pc.page.locator('td.col-cert input[type=file]').first()
      .setInputFiles({ name: 'cert.png', mimeType: 'image/png', buffer: Buffer.from(PNG_B64, 'base64') });
    await expect.poll(() => Object.values(drive.files).some((f) => /^cert_/.test(f.name))).toBe(true);
    await pc.sync(); await phone.sync();
    const orig = Object.values(drive.files).find((f) => /^cert_/.test(f.name));
    await importGolran(phone);
    const g = (await phone.state()).trips[0].vendors.find((v) => v.name === 'גולרן');
    expect(g.rows[0].cert).toMatch(/^cert_i/);
    await expect.poll(() => !!drive.byName(g.rows[0].cert)).toBe(true);
    // filed under trips/october 2026/certificates; the original stays where it was
    const copy = drive.byName(g.rows[0].cert);
    const certs = drive.files[copy.parents[0]], tripDir = drive.files[certs.parents[0]];
    expect([certs.name, tripDir.name]).toEqual(['certificates', 'october 2026']);
    expect(drive.byName(orig.name).parents).toEqual(orig.parents);
    // and the PC sees it after syncing
    await phone.sync(); await pc.sync();
    await pc.do(() => { state.activeTripId = 't1'; state.trips[0].activeId = state.trips[0].vendors.find((v) => v.name === 'גולרן').id; save(); render(); });
    await expect(pc.page.locator('img.cert-thumb').first()).toBeVisible({ timeout: 15000 });
  });
});

/* The MCP server (mcp/) lets an AI assistant read and edit the same data. To
   the app it is just a third device writing to the same gemstones.json. */
test.describe('the assistant (MCP server) as a third device', () => {
  const mcp = (drive) => new G.Drive('tok', fetchFor(drive, 'mcp'));
  /* the tools exactly as an assistant calls them */
  function tools(drive) {
    // through the MCP endpoint itself, as JSON-RPC over HTTP
    const post = async (msg) => (await handleMcp(new Request('https://x/mcp', { method: 'POST', body: JSON.stringify(msg) }),
      () => mcpTools(async () => mcp(drive)), { name: 'Gemstone Tracker', version: 't', instructions: '' })).json();
    return new Proxy({}, { get: (_, name) => async (args = {}) => {
      const r = (await post({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } })).result;
      const text = r.content[0].text;
      if (r.isError) throw new Error(text); return JSON.parse(text);
    } });
  }

  test('reads trips, vendors and stones with their totals', async ({ browser }) => {
    const { drive } = await twoDevices(browser);
    const t = tools(drive);
    const trips = await t.list_trips();
    expect(trips.map((x) => x.name).sort()).toEqual(['october 2026', 'אוגוסט 2026'].sort());
    const oct = trips.find((x) => x.name === 'october 2026');
    expect([oct.stones, oct.total_weight_ct, oct.total_cost]).toEqual([3, 4.02, 0.92 * 6000 + 1.1 * 5000 + 200]);
    const trip = await t.get_trip({ trip: 'october', vendor: 'MS' });
    expect(trip.vendors.map((v) => v.name)).toEqual(['שפירא']);
    expect(trip.vendors[0].stones.map((s) => [s.serial, s.total_cost])).toEqual([['MS-01', 5520], ['MS-02', 5500]]);
    expect((await t.search_stones({ min_weight: 1.5 })).stones.map((s) => s.serial).sort()).toEqual(['RG-01', 'RM-01']);
    expect((await t.get_stone({ serial: 'ms-02' })).vendor).toBe('שפירא');
    await expect(t.get_trip({ trip: 'nowhere' })).rejects.toThrow(/No trip matches/);
  });

  test('a stone added by the assistant shows up on both devices, with the next serial', async ({ browser }) => {
    const { drive, pc, phone } = await twoDevices(browser);
    const t = tools(drive);
    const added = await t.add_stone({ trip: 'october 2026', vendor: 'שפירא', weight: 1.5, stones: 2, shape: 'oval', cost: 4000, notes: 'from the assistant' });
    expect(added.stone).toMatchObject({ serial: 'MS-03', weight_ct: '1.5', shape: 'Oval', total_cost: 6000 });
    await pc.sync(); await phone.sync();
    for (const d of [pc, phone]) {
      expect(rowOf(await d.state(), 'שפירא', 'MS-03')).toMatchObject({ weight: '1.5', stones: '2', shape: 'Oval', cost: '4000', notes: 'from the assistant' });
      expect(vendorOf(await d.state(), 'שפירא').rows.map((r) => r.serial)).toEqual(['MS-01', 'MS-02', 'MS-03']);
    }
    // and the app still writes a file the assistant reads back the same way
    await pc.do(() => { state.trips[0].vendors[0].rows[2].notes = 'seen on the PC'; save(); });
    await pc.sync();
    expect((await t.get_stone({ serial: 'MS-03' })).notes).toBe('seen on the PC');
  });

  test('the assistant edits one field while the PC edits another of the same stone: both stay', async ({ browser }) => {
    const { drive, pc, phone } = await twoDevices(browser);
    await pc.do(() => { state.trips[0].vendors[0].rows[0].weight = '0.95'; save(); });       // not synced yet
    const r = await tools(drive).update_stone({ serial: 'MS-01', cost: 6100 });
    expect([r.before.cost_per_ct, r.after.cost_per_ct, r.changed_fields]).toEqual(['6000', '6100', 1]);
    await pc.sync(); await phone.sync();
    for (const d of [pc, phone]) expect(rowOf(await d.state(), 'שפירא', 'MS-01')).toMatchObject({ weight: '0.95', cost: '6100' });
    expect(rowOf(drive.data().state, 'שפירא', 'MS-01')).toMatchObject({ weight: '0.95', cost: '6100' });
  });

  test('a device writing while the assistant saves: its copy is read back from Drive history, nothing lost', async ({ browser }) => {
    const { drive, pc } = await twoDevices(browser);
    // hold the assistant's upload until the PC has written its own edit
    const g = drive.gate((dev, method, p) => dev.name === 'mcp' && method === 'PATCH' && p.startsWith('/upload/'));
    const saving = tools(drive).update_stone({ serial: 'MS-02', notes: 'GIA from the assistant' });
    await g.hit;
    await pc.do(() => { state.trips[0].vendors[1].rows[0].weight = '2.5'; save(); });
    await pc.sync();
    g.release();
    await saving;
    const st = drive.data().state;
    expect(rowOf(st, 'שפירא', 'MS-02').notes).toBe('GIA from the assistant');
    expect(rowOf(st, 'מזרחי', 'RM-01').weight).toBe('2.5');
    expect(drive.log.some((l) => /^mcp GET .*revisions/.test(l))).toBe(true);    // it really took the recovery path
    await pc.sync();
    expect(rowOf(await pc.state(), 'שפירא', 'MS-02').notes).toBe('GIA from the assistant');
    expect(rowOf(await pc.state(), 'מזרחי', 'RM-01').weight).toBe('2.5');
  });

  test('a new vendor and a delete from the assistant reach the app', async ({ browser }) => {
    const { drive, pc } = await twoDevices(browser);
    const t = tools(drive);
    await t.add_vendor({ trip: 'october 2026', name: 'ניר', code: 'nbd' });
    await t.add_stone({ trip: 'october 2026', vendor: 'NBD', weight: '0.5', cost: '900' });
    await t.delete_stone({ serial: 'MS-02' });
    await pc.sync();
    const st = await pc.state();
    expect(vendorOf(st, 'ניר')).toMatchObject({ code: 'NBD' });
    expect(vendorOf(st, 'ניר').rows.map((r) => [r.serial, r.weight])).toEqual([['NBD-01', '0.5']]);   // filled the empty first line
    expect(st.vendorCodes['ניר']).toBe('NBD');
    expect(rowOf(st, 'שפירא', 'MS-02')).toBeUndefined();
    await pc.page.reload(); await pc.page.waitForFunction(() => typeof driveSync === 'function');
    await pc.sync();
    expect(rowOf(await pc.state(), 'שפירא', 'MS-02')).toBeUndefined();   // the delete does not come back
  });

  test('mistakes come back as plain messages, and nothing is written', async ({ browser }) => {
    const { drive } = await twoDevices(browser);
    const t = tools(drive);
    const before = drive.byName('gemstones.json').version;
    await expect(t.add_stone({ trip: 'october 2026', vendor: 'nobody', weight: 1 })).rejects.toThrow(/No vendor "nobody"/);
    await expect(t.add_stone({ trip: 'october 2026', vendor: 'MS', shape: 'triangle' })).rejects.toThrow(/Unknown shape/);
    await expect(t.update_stone({ serial: 'MS-01', weight: -1 })).rejects.toThrow(/positive number/);
    await expect(t.update_stone({ serial: 'MS-01', new_serial: 'MS-02' })).rejects.toThrow(/already has a stone MS-02/);
    expect(drive.byName('gemstones.json').version).toBe(before);
  });

  test('speaks MCP: initialize, the tool list, notifications, bad arguments', async () => {
    const info = { name: 'Gemstone Tracker', version: '1', instructions: 'hi' };
    const call = (msg) => handleMcp(new Request('https://x/mcp', { method: 'POST', body: JSON.stringify(msg) }), () => mcpTools(async () => mcp(new FakeDrive())), info);
    const init = await (await call({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '1' } } })).json();
    expect(init.result).toMatchObject({ protocolVersion: '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'Gemstone Tracker' }, instructions: 'hi' });
    expect((await call({ jsonrpc: '2.0', method: 'notifications/initialized' })).status).toBe(202);
    const list = (await (await call({ jsonrpc: '2.0', id: 2, method: 'tools/list' })).json()).result.tools;
    expect(list.map((t) => t.name)).toEqual(['list_trips', 'get_trip', 'search_stones', 'get_stone', 'add_stone', 'update_stone', 'delete_stone', 'add_vendor']);
    expect(list.find((t) => t.name === 'add_stone').inputSchema).toMatchObject({ type: 'object', required: ['vendor'] });
    const bad = (await (await call({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'get_stone', arguments: { serial: 5 } } })).json()).result;
    expect(bad).toMatchObject({ isError: true }); expect(bad.content[0].text).toMatch(/"serial" must be string/);
    expect((await (await call({ jsonrpc: '2.0', id: 4, method: 'nope' })).json()).error.code).toBe(-32601);
    expect((await handleMcp(new Request('https://x/mcp'), () => [], info)).status).toBe(405);
  });

  test('no gemstones.json yet: the assistant says how to connect the app first', async () => {
    await expect(tools(new FakeDrive()).list_trips()).rejects.toThrow(/connect it to Google Drive/);
  });
});
