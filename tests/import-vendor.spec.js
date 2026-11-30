// 📥 bring a vendor, with all its stones and certificate photos, over from an earlier trip.
import { test, expect } from '@playwright/test';
import { APP_URL, STORAGE_KEY, PNG_B64 } from './helpers.js';

const row = (serial, extra = {}) => ({ id: 'r_' + serial, serial, weight: '', stones: '', shape: '', cost: '', cert: '', notes: '', ...extra });

// January: שפירא (3 stones, one with a certificate photo) and גולרן.
// March: שפירא again (1 stone). November (open): the default vendors, שפירא only a blank MS-01.
function threeTrips() {
  return {
    currency: '$', activeTripId: 'tNov',
    trips: [
      { id: 'tJan', name: 'בנגקוק ינואר', date: '2026-01-12', activeId: 'vJanMS', vendors: [
        { id: 'vJanMS', name: 'שפירא', code: 'MS', rows: [
          row('MS-01', { id: 'j1', weight: '0.92', stones: '1', shape: 'Oval', cost: '6000', cert: 'cert_jan01.jpg', notes: 'GIA' }),
          row('MS-02', { id: 'j2', weight: '1.10', stones: '1', shape: 'Round', cost: '5000' }),
          row('MS-03', { id: 'j3', weight: '2.5', stones: '3', shape: 'Pear', cost: '800' }),
          row('MS-04', { id: 'j4' }),                                     // empty – not a stone
        ] },
        { id: 'vJanRG', name: 'גולרן', code: 'RG', rows: [row('RG-01', { id: 'g1', weight: '3', cost: '100' })] },
      ] },
      { id: 'tMar', name: 'מומבאי מרץ', date: '2026-03-20', activeId: 'vMarMS', vendors: [
        { id: 'vMarMS', name: 'שפירא', code: 'MS', rows: [row('MS-01', { id: 'm1', weight: '4', cost: '50' })] },
      ] },
      { id: 'tNov', name: 'בנגקוק נובמבר', date: '2026-11-20', activeId: 'vNovGD', vendors: [
        { id: 'vNovGD', name: 'גדי', code: 'GD', rows: [row('GD-01', { id: 'n1', weight: '1', cost: '10' })] },
        { id: 'vNovMS', name: 'שפירא', code: 'MS', rows: [row('MS-01', { id: 'n2' })] },
      ] },
    ],
  };
}

async function open(page, st = threeTrips()) {
  await page.addInitScript(([key, s]) => {
    if (!localStorage.getItem(key)) localStorage.setItem(key, JSON.stringify(s));
  }, [STORAGE_KEY, st]);
  page.on('dialog', (d) => d.accept());
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(APP_URL);
  // the January certificate photo is on this device
  await page.evaluate(async (b64) => {
    const bin = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
    await certImgPut('cert_jan01.jpg', new Blob([bin], { type: 'image/png' }));
  }, PNG_B64);
  return errors;
}
const trip = (st, id) => st.trips.find((t) => t.id === id);
const vendor = (st, tid, name) => trip(st, tid).vendors.find((v) => v.name === name);
const stateOf = (page) => page.evaluate(() => JSON.parse(JSON.stringify(state)));

test('a vendor is brought over with every stone and its certificate, and the old trip is untouched', async ({ page }) => {
  const errors = await open(page);
  const before = trip(await stateOf(page), 'tJan');
  await page.locator('.tab-import').click();
  const box = page.locator('#impOverlay');
  // both earlier trips are offered for שפירא, newest first, with date and counts
  const items = box.locator('.imp-group', { hasText: 'שפירא' }).locator('.imp-item');
  await expect(items).toHaveCount(2);
  await expect(items.nth(0)).toContainText('מומבאי מרץ');
  await expect(items.nth(0)).toContainText('20-03-2026');
  await expect(items.nth(1)).toContainText('3 אבנים');
  await expect(items.nth(1)).toContainText('1 תעודות');
  await items.nth(1).click();
  await expect(box).toContainText('יועתקו 3 אבנים');
  await expect(box).toContainText('1 תמונות תעודה');
  await box.locator('#impGo').click();
  await expect(box).toBeHidden();

  const st = await stateOf(page);
  const ms = vendor(st, 'tNov', 'שפירא');
  expect(ms.id).toBe('vNovMS');                                       // went into the vendor already there
  expect(ms.rows.map((r) => r.serial)).toEqual(['MS-01', 'MS-02', 'MS-03']);   // the blank placeholder made way
  expect(ms.rows[0]).toMatchObject({ weight: '0.92', shape: 'Oval', cost: '6000', notes: 'GIA' });
  // fresh ids and a copied photo of its own
  expect(ms.rows.map((r) => r.id)).not.toContain('j1');
  expect(ms.rows[0].cert).toMatch(/^cert_i/);
  expect(ms.rows[0].cert).not.toBe('cert_jan01.jpg');
  expect(await page.evaluate((n) => certImgGet(n).then((b) => !!b), ms.rows[0].cert)).toBe(true);
  // the tab opens on the imported vendor, with its photo
  await expect(page.locator('.tab.active')).toHaveText('שפירא');
  await expect(page.locator('img.cert-thumb').first()).toBeVisible();

  // editing or deleting in November never reaches January
  await page.evaluate(() => { const v = activeTrip().vendors.find((x) => x.name === 'שפירא'); v.rows[0].weight = '9'; v.rows.splice(1, 1); save(); });
  expect(trip(await stateOf(page), 'tJan')).toEqual(before);
  expect(await page.evaluate(() => certImgGet('cert_jan01.jpg').then((b) => !!b))).toBe(true);
  expect(errors).toEqual([]);
});

test('stones already in the vendor stay as they are; taken serials get the next number; a second import adds nothing', async ({ page }) => {
  const st0 = threeTrips();
  trip(st0, 'tNov').vendors[1].rows = [row('MS-01', { id: 'n2', weight: '7', cost: '70', notes: 'שלי' })];
  await open(page, st0);
  await page.evaluate(() => openImportPreview('tJan', 'vJanMS'));
  const box = page.locator('#impOverlay');
  await expect(box).toContainText('כבר יש 1 אבנים');
  await expect(box).toContainText('MS-01 → MS-04');
  await box.locator('#impGo').click();
  await expect(box).toBeHidden();
  let ms = vendor(await stateOf(page), 'tNov', 'שפירא');
  expect(ms.rows.map((r) => r.serial)).toEqual(['MS-01', 'MS-04', 'MS-02', 'MS-03']);
  expect(ms.rows[0]).toMatchObject({ id: 'n2', weight: '7', notes: 'שלי' });   // never overwritten
  expect(ms.rows[1]).toMatchObject({ weight: '0.92', notes: 'GIA' });

  // tapping it again: nothing to bring, nothing doubled
  await page.evaluate(() => openImportPreview('tJan', 'vJanMS'));
  await expect(box).toContainText('3 אבנים כבר נמצאות כאן');
  await expect(box.locator('#impGo')).toBeDisabled();
  await box.locator('#impCancel').click();
  ms = vendor(await stateOf(page), 'tNov', 'שפירא');
  expect(ms.rows.length).toBe(4);
});

test('a vendor not in this trip gets its own tab, with its code', async ({ page }) => {
  await open(page);
  await page.locator('.tab-import').click();
  await page.locator('#impOverlay .imp-group', { hasText: 'גולרן' }).locator('.imp-item').click();
  await expect(page.locator('#impOverlay')).toContainText('יתווסף לנסיעה הזו כלשונית חדשה');
  await page.locator('#impGo').click();
  await expect(page.locator('.tab.active')).toHaveText('גולרן');
  const v = vendor(await stateOf(page), 'tNov', 'גולרן');
  expect(v.code).toBe('RG');
  expect(v.id).not.toBe('vJanRG');
  expect(v.rows.map((r) => [r.serial, r.weight])).toEqual([['RG-01', '3']]);
  await expect(page.locator('.vcode-badge').first()).toHaveText('RG');
});

test('undo takes back exactly the import, and keeps what he typed elsewhere', async ({ page }) => {
  await open(page);
  await page.evaluate(() => openImportPreview('tJan', 'vJanMS'));
  await page.locator('#impGo').click();
  await expect(page.locator('#undoToast')).toContainText('יובאו 3 אבנים');
  // meanwhile, a change to another vendor
  await page.evaluate(() => { activeTrip().vendors[0].rows[0].notes = 'נשאר'; save(); });
  await page.locator('#undoToast button', { hasText: 'בטל ייבוא' }).click();
  const st = await stateOf(page);
  const ms = vendor(st, 'tNov', 'שפירא');
  expect(ms.rows).toEqual([row('MS-01', { id: 'n2' })]);               // the blank placeholder is back
  expect(vendor(st, 'tNov', 'גדי').rows[0].notes).toBe('נשאר');
  expect(trip(st, 'tJan').vendors[0].rows.length).toBe(4);
  // the copied photo went, the original stays
  expect(await page.evaluate(() => certImgGet('cert_jan01.jpg').then((b) => !!b))).toBe(true);
  const copies = await page.evaluate(() => new Promise((res) => { indexedDB.open('gem-sync', 3).onsuccess = (e) => {
    const rq = e.target.result.transaction('certs').objectStore('certs').getAllKeys(); rq.onsuccess = () => res(rq.result); }; }));
  expect(copies.filter((k) => /^cert_i/.test(k))).toEqual([]);
  // undoing an imported new vendor removes its tab
  await page.evaluate(() => openImportPreview('tJan', 'vJanRG'));
  await page.locator('#impGo').click();
  await page.locator('#undoToast button', { hasText: 'בטל ייבוא' }).click();
  expect(vendor(await stateOf(page), 'tNov', 'גולרן')).toBeUndefined();
});

test('a photo that is not on this device and cannot be fetched is linked, not lost', async ({ page }) => {
  await open(page);
  await page.evaluate(() => certImgDel('cert_jan01.jpg'));
  await page.evaluate(() => openImportPreview('tJan', 'vJanMS'));
  await page.locator('#impGo').click();
  await expect(page.locator('#undoToast')).toContainText('מקושרות לתמונה המקורית');
  const ms = vendor(await stateOf(page), 'tNov', 'שפירא');
  expect(ms.rows[0].cert).toBe('cert_jan01.jpg');
});

test('the button only shows when there is an earlier trip to import from', async ({ page }) => {
  const st = threeTrips(); st.trips = [trip(st, 'tNov')];
  await open(page, st);
  await expect(page.locator('.tab-add', { hasText: 'ספק חדש' })).toBeVisible();
  await expect(page.locator('.tab-import')).toHaveCount(0);
});
