import { describe, expect, test } from 'vitest';
import { addBag } from '../bag/manage.js';
import { searchPool } from '../coffee/search.js';
import { fixture, formValues, redeemed, setup } from './test-support.js';

/** The fixture with only bag `index`, changed, as pasted text. */
function pasteOf(index: number, change: (bag: Record<string, unknown>) => void = () => {}): string {
  const document = structuredClone(fixture);
  document.bags = [document.bags[index]];
  change(document.bags[0]);
  return JSON.stringify(document);
}

/** The hidden fields of a page's form, as the browser would post them. */
const hiddenFields = (html: string): Record<string, string> =>
  Object.fromEntries(
    [...html.matchAll(/<input type="hidden" name="([^"]*)" value="([^"]*)"/g)].map((m) => [m[1] ?? '', m[2] ?? '']),
  );

const bagCount = (db: ReturnType<typeof setup>['db']) => Number(db.prepare('SELECT count(*) AS n FROM bag').get()?.n);

describe('pasting a bag', () => {
  test('checks first, saving nothing, and shows what will be saved', async () => {
    const { db, request } = setup();
    const me = await redeemed(request, db);
    const response = await request('/add/check', { form: { json: pasteOf(0) }, cookie: me.cookie });
    const html = await response.text();
    expect(response.status).toBe(200);
    expect(html).toContain('Valid beanquery.bags/v1 with 1 bag');
    expect(html).toContain('Registered roaster');
    expect(html).toContain('Ethiopia Sasaba is new to the pool.');
    expect(html).toContain('formaction="/add/save"');
    expect(bagCount(db)).toBe(0);
  });

  test('shows an altitude the paste gives only as a range', async () => {
    const { db, request } = setup();
    const me = await redeemed(request, db);
    const bag = structuredClone(fixture.bags[0]);
    bag.coffee.altitude = { printed: null, min_m: 1900, max_m: 2100 };
    const form = { json: JSON.stringify({ ...fixture, bags: [bag] }) };
    const html = await (await request('/add/check', { cookie: me.cookie, form })).text();
    expect(/<th>Altitude<\/th><td[^>]*>([^<]*)/.exec(html)?.[1]).toBe('1900 to 2100 m');
  });

  test('names the fields that break the contract', async () => {
    const { db, request } = setup();
    const me = await redeemed(request, db);
    const response = await request('/add/check', {
      form: { json: pasteOf(0, (bag) => ((bag.plan as { mid_peak: number }).mid_peak = 999)) },
      cookie: me.cookie,
    });
    expect(response.status).toBe(400);
    expect(await response.text()).toContain('bags[0].plan.mid_peak');
    expect((await request('/add/check', { form: { json: 'not json' }, cookie: me.cookie })).status).toBe(400);
  });

  test('saves and opens the new bag; the private tick keeps it out of the pool', async () => {
    const { db, request } = setup();
    const me = await redeemed(request, db);
    const saved = await request('/add/save', { form: { json: pasteOf(0) }, cookie: me.cookie });
    expect(saved.status).toBe(303);
    expect(saved.headers.get('location')).toMatch(/^\/bags\/\d+$/);

    await request('/add/save', {
      form: { json: pasteOf(1), private_was_0: 'no', private_0: 'yes' },
      cookie: me.cookie,
    });
    const owners = db.prepare('SELECT c.name, c.owner_account_id FROM coffee c ORDER BY c.id').all();
    expect(owners).toEqual([
      { name: 'Ethiopia Sasaba', owner_account_id: null },
      { name: 'Peru La Danta', owner_account_id: me.accountId },
    ]);
  });

  test('asks which roaster an unknown name means, keeps the answer, and stores the spelling once saved', async () => {
    const { db, request } = setup();
    const me = await redeemed(request, db);
    const json = pasteOf(0, (bag) => (bag.roaster = { name: 'Nord Kaffee' }));
    const asked = await (await request('/add/check', { form: { json }, cookie: me.cookie })).text();
    expect(asked).toContain('No registered roaster is called “Nord Kaffee”');
    const nord = Number(db.prepare("SELECT id FROM roaster WHERE slug = 'nord-kaffe'").get()?.id);
    expect(asked).toContain(`name="roaster_0" value="${nord}"`);

    const preview = await (
      await request('/add/check', { form: { json, roaster_0: String(nord) }, cookie: me.cookie })
    ).text();
    expect(preview).toContain('Your pick');
    expect(preview).toContain(`name="roaster_0" value="${nord}"`);
    expect(db.prepare('SELECT count(*) AS n FROM roaster_alias').get()).toEqual({ n: 0 });

    await request('/add/save', { form: { json, roaster_0: String(nord) }, cookie: me.cookie });
    expect(db.prepare('SELECT alias_key FROM roaster_alias').all()).toEqual([{ alias_key: 'nord kaffee' }]);
  });

  test('an import that is refused is not sent back, and one over 4 MB is not read', async () => {
    const { db, request } = setup();
    const me = await redeemed(request, db);
    const upload = (content: string) => {
      const multipart = new FormData();
      multipart.set('file', new File([content], 'export.json'));
      return request('/import', { multipart, cookie: me.cookie });
    };
    const refused = await upload('{"marker": "not an export"}');
    expect(refused.status).toBe(400);
    expect(await refused.text()).not.toContain('not an export');
    const large = await upload(' '.repeat(4 * 1024 * 1024 + 1));
    expect([large.status, (await large.text()).includes('At most 4.0 MB')]).toEqual([400, true]);
    const larger = await upload(' '.repeat(6 * 1024 * 1024));
    expect([larger.status, await larger.text()]).toEqual([413, 'That file is larger than an export can be (4 MB).']);
  });

  test('asks again, without failing, when an answer no longer fits the pasted JSON', async () => {
    const { db, request } = setup();
    const me = await redeemed(request, db);
    const json = pasteOf(0, (bag) => (bag.roaster = { name: 'Nord Kaffee' }));
    const response = await request('/add/save', { form: { json, roaster_0: '999' }, cookie: me.cookie });
    expect(response.status).toBe(200);
    expect(await response.text()).toContain('No registered roaster is called');
    expect(bagCount(db)).toBe(0);
  });

  test('shows facts that differ from the pool after saving, and "Use mine" changes the pool', async () => {
    const { db, request } = setup();
    const me = await redeemed(request, db);
    const them = await redeemed(request, db);
    addBag(db, them.accountId, structuredClone(fixture.bags[0]));
    const json = pasteOf(0, (bag) => ((bag.coffee as { region: string }).region = 'Sidama'));

    const saved = await request('/add/save', { form: { json }, cookie: me.cookie });
    const html = await saved.text();
    expect(html).toContain('1 fact differs from the pool coffee');
    expect(html).toContain('Pool: Guji');
    expect(html).toContain('Yours: Sidama');
    const form = hiddenFields(html);
    expect(form).toEqual({ bag_0: '2', field_0: 'region', yours_0: 'Sidama' });

    const used = await request('/use-mine', { form: { ...form, use: '0' }, cookie: me.cookie });
    expect([used.status, used.headers.get('location')]).toEqual([303, '/bags/2']);
    expect(db.prepare("SELECT region FROM coffee WHERE name = 'Ethiopia Sasaba'").get()).toEqual({ region: 'Sidama' });

    const stranger = await redeemed(request, db);
    const stolen = { ...form, yours_0: 'Elsewhere', use: '0' };
    expect((await request('/use-mine', { form: stolen, cookie: stranger.cookie })).status).toBe(404);
    for (const field of ['is_admin', 'constructor']) {
      expect((await request('/use-mine', { form: { ...stolen, field_0: field }, cookie: me.cookie })).status).toBe(404);
    }
    expect((await request('/use-mine', { form: { ...form, use: '7' }, cookie: me.cookie })).status).toBe(404);
    expect(db.prepare("SELECT region FROM coffee WHERE name = 'Ethiopia Sasaba'").get()).toEqual({ region: 'Sidama' });
  });

  test('"Use mine" comes back to the facts that still differ, and changes both altitude bounds at once', async () => {
    const { db, request } = setup();
    const me = await redeemed(request, db);
    const them = await redeemed(request, db);
    for (const index of [0, 1]) addBag(db, them.accountId, structuredClone(fixture.bags[index]));
    db.exec('UPDATE coffee SET altitude_min_m = 1800, altitude_max_m = 2000 WHERE id = 1');
    const document = structuredClone(fixture);
    document.bags = [document.bags[0], document.bags[1]];
    document.bags[0].coffee.region = 'Sidama';
    document.bags[0].coffee.process.printed = 'Natural\nslow-dried';
    document.bags[0].coffee.altitude = { printed: null, min_m: 2100, max_m: 2200 };
    document.bags[1].coffee.region = 'Jaen';

    const press = async (html: string, fact: string) => {
      const use = new RegExp(`<th>${fact}</th>.*?name="use" value="(\\d+)"`, 's').exec(html)?.[1] as string;
      return request('/use-mine', { form: { ...hiddenFields(html), use }, cookie: me.cookie });
    };
    const saved = await request('/add/save', { form: { json: JSON.stringify(document) }, cookie: me.cookie });
    let html = await saved.text();
    expect(html).toContain('4 facts differ from the pool coffee');
    expect(html).toContain('Pool: 1800 to 2000 m');
    expect(html).toContain('Yours: 2100 to 2200 m');

    html = await (await press(html, 'Altitude range')).text();
    expect(html).toContain('3 facts differ from the pool coffee');
    expect(html).not.toContain('Altitude range</th>');
    expect(db.prepare('SELECT altitude_min_m AS min, altitude_max_m AS max FROM coffee WHERE id = 1').get()).toEqual({
      min: 2100,
      max: 2200,
    });

    // A browser posts a line break as CRLF; the pool keeps the line break that was pasted.
    html = html.replaceAll('Natural\nslow-dried', 'Natural\r\nslow-dried');
    html = await (await press(html, 'Process, as printed')).text();
    expect(db.prepare('SELECT process_printed AS p FROM coffee WHERE id = 1').get()).toEqual({
      p: 'Natural\nslow-dried',
    });

    // Someone else changed the region to the same value meanwhile, so only the other bag's fact is left.
    db.exec("UPDATE coffee SET region = 'Sidama' WHERE id = 1");
    html = await (await press(html, 'Region')).text();
    expect(html).toContain('1 fact differs from the pool coffee');
    expect(html).toContain('Yours: Jaen');
    const last = await press(html, 'Region');
    expect([last.status, last.headers.get('location')]).toEqual([303, '/bags/4']);
  });

  test('"Use mine" lists the first 100 facts at most, never half an altitude range, and takes no more back', async () => {
    const { db, request } = setup();
    const me = await redeemed(request, db);
    const them = await redeemed(request, db);
    addBag(db, them.accountId, structuredClone(fixture.bags[0]));
    db.exec("UPDATE coffee SET farm = 'Shakiso', altitude_min_m = 1800, altitude_max_m = 2000 WHERE id = 1");
    const document = structuredClone(fixture);
    // Two facts, then three for each of 39 bags: the 100th and the 101st are the two ends of one range.
    document.bags = Array.from({ length: 40 }, (_, index) => {
      const bag = structuredClone(fixture.bags[0]);
      bag.coffee.region = `Region ${index}`;
      if (index === 0) bag.coffee.farm = 'Elsewhere';
      else bag.coffee.altitude = { printed: null, min_m: 2100, max_m: 2200 };
      return bag;
    });
    const html = await (
      await request('/add/save', { form: { json: JSON.stringify(document) }, cookie: me.cookie })
    ).text();
    expect(html).toContain('80 facts differ from the pool coffee');
    expect(html).toContain('Only the first 67 are listed');
    expect(html.match(/name="field_\d+"/g)).toHaveLength(99);

    const form: Record<string, string> = {};
    for (let n = 0; n < 150; n++)
      Object.assign(form, { [`bag_${n}`]: '2', [`field_${n}`]: 'region', [`yours_${n}`]: `R${n}` });
    const used = await (await request('/use-mine', { form: { ...form, use: '0' }, cookie: me.cookie })).text();
    expect(used.match(/name="field_\d+"/g)).toHaveLength(99);
    expect((await request('/use-mine', { form: { ...form, use: '120' }, cookie: me.cookie })).status).toBe(404);
  });

  test('"Use mine" keeps the list when a value no longer fits the pool’s facts', async () => {
    const { db, request } = setup();
    const me = await redeemed(request, db);
    addBag(db, me.accountId, structuredClone(fixture.bags[0]));
    db.exec('UPDATE coffee SET altitude_min_m = 2300, altitude_max_m = 2400 WHERE id = 1');
    const form = {
      ...{ bag_0: '1', field_0: 'altitude_max_m', yours_0: '2200' },
      ...{ bag_1: '1', field_1: 'region', yours_1: 'Sidama' },
    };
    const refused = await request('/use-mine', { form: { ...form, use: '0' }, cookie: me.cookie });
    expect(refused.status).toBe(409);
    const html = await refused.text();
    expect(html).toContain('no longer fits');
    expect(html).toContain('Yours: Sidama');
    expect(html).toContain('Pool: 2400');
  });
});

describe('keeping a bean private in a paste', () => {
  /** A paste of new beans by Nord Kaffe, each with the given `personal.private`, or without `personal`. */
  const pasteBeans = (...beans: [name: string, isPrivate?: boolean][]) =>
    JSON.stringify({
      ...fixture,
      bags: beans.map(([name, isPrivate]) => ({
        ...fixture.bags[0],
        coffee: { ...fixture.bags[0].coffee, name },
        ...(isPrivate === undefined ? {} : { personal: { private: isPrivate } }),
      })),
    });

  /** Two accounts: `me` pastes, and `pool` is what the other one finds in the pool. */
  async function pasting() {
    const { db, request } = setup();
    const me = await redeemed(request, db);
    const them = await redeemed(request, db);
    const post = async (step: 'check' | 'save', form: Record<string, string>) => {
      const response = await request(`/add/${step}`, { form, cookie: me.cookie });
      return { status: response.status, html: await response.text() };
    };
    const pool = () => searchPool(db, them.accountId).map((coffee) => coffee.name);
    return { db, me, post, pool };
  }

  const box = (index: number, ticked: boolean) =>
    `<input type="checkbox" name="private_${index}" value="yes"${ticked ? ' checked=""' : ''}/>`;
  const lockedBox = (index: number) =>
    `<input type="checkbox" name="private_${index}" value="yes" checked="" disabled=""/>`;

  test('a review of private and public bags has a box per bag, and saving it publishes only the public one', async () => {
    const { post, pool } = await pasting();
    const json = pasteBeans(['Secret Lot', true], ['Kenya Kii']);
    const { html } = await post('check', { json });
    expect(html).toContain('Secret Lot becomes a private coffee that only you see.');
    // The review as the browser posts it, untouched.
    expect((await post('save', formValues(html))).status).toBe(303);
    expect(pool()).toEqual(['Kenya Kii']);

    expect(html).toContain(box(0, true));
    expect(html).toContain('<input type="hidden" name="private_was_0" value="yes"/>');
    expect(html).toContain(box(1, false));
    expect(html).toContain('<input type="hidden" name="private_was_1" value="no"/>');
  });

  test('changing one box changes that bag only', async () => {
    const { post, pool } = await pasting();
    const json = pasteBeans(['Secret Lot', true], ['Kenya Kii'], ['Peru Alto']);
    const swapped = { json, private_was_0: 'yes', private_was_1: 'no', private_1: 'yes', private_was_2: 'no' };

    // Checking again keeps the changes, next to what the JSON says.
    const { html } = await post('check', swapped);
    expect(html).toContain(box(0, false));
    expect(html).toContain('<input type="hidden" name="private_was_0" value="yes"/>');
    expect(html).toContain(box(1, true));
    expect(html).toContain('<input type="hidden" name="private_was_1" value="no"/>');
    expect(html).toContain(box(2, false));

    expect((await post('save', swapped)).status).toBe(303);
    expect(pool()).toEqual(['Peru Alto', 'Secret Lot']);
  });

  test('ticking one of two bags of a bean keeps both private, and the next review says so', async () => {
    const { post, pool } = await pasting();
    const { html } = await post('check', { json: pasteBeans(['Secret Lot'], ['Secret Lot']) });
    const ticked = { ...formValues(html), private_0: 'yes' };

    const again = (await post('check', ticked)).html;
    expect(again).toContain(box(0, true));
    expect(again).toContain(lockedBox(1));
    expect(again).toContain('This bag shares a coffee you keep private, so it stays private too.');

    expect((await post('save', ticked)).status).toBe(303);
    expect(pool()).toEqual([]);
  });

  describe('when the JSON changed after the review', () => {
    const notice = 'The JSON changed since you checked it';

    test('Save shows a new review instead of saving, and a private bag pasted over a public one stays private', async () => {
      const { db, post, pool } = await pasting();
      const reviewed = formValues((await post('check', { json: pasteBeans(['Kenya Kii']) })).html);
      const { status, html } = await post('save', { ...reviewed, json: pasteBeans(['Secret Lot', true]) });
      expect(status).toBe(200);
      expect(html).toContain(notice);
      expect(html).toContain(box(0, true));
      expect(bagCount(db)).toBe(0);

      const saved = await post('save', formValues(html));
      expect(saved.status).toBe(303);
      expect(pool()).toEqual([]);
    });

    test('an untick for the old JSON is dropped, and a tick is kept', async () => {
      const { post } = await pasting();
      const reviewed = formValues((await post('check', { json: pasteBeans(['Kenya Kii', true], ['Peru Alto']) })).html);
      const { private_0: _unticked, ...changed } = { ...reviewed, private_1: 'yes' } as Record<string, string>;
      const { html } = await post('check', { ...changed, json: pasteBeans(['Secret Lot', true], ['Peru Bajo']) });
      expect(html).toContain(box(0, true));
      expect(html).toContain(box(1, true));
    });

    test('a tick survives JSON with an error in it', async () => {
      const { post } = await pasting();
      const reviewed = formValues((await post('check', { json: pasteBeans(['Kenya Kii']) })).html);
      const broken = await post('save', { ...reviewed, private_0: 'yes', json: '{' });
      expect(broken.status).toBe(400);
      const { html } = await post('check', { ...formValues(broken.html), json: pasteBeans(['Kenya Kii']) });
      expect(html).toContain(box(0, true));
    });

    test('"A new coffee" for the old JSON is dropped, so an own private bean still asks', async () => {
      const { db, post, pool } = await pasting();
      await post('save', { json: pasteBeans(['Secret Lot', true], ['Kenya Kii']) });
      const asked = (await post('check', { json: pasteBeans(['Kenya Kii Lot 2']) })).html;
      // On the question's own page, before any review.
      const edited = await post('check', { ...formValues(asked), coffee_0: 'new', json: pasteBeans(['Secret Lot']) });
      expect(edited.html).toContain('Is “Secret Lot” one of these coffees?');
      const review = (await post('check', { ...formValues(asked), coffee_0: 'new' })).html;
      expect(review).toContain('Kenya Kii Lot 2 is new to the pool.');

      for (const step of ['check', 'save'] as const) {
        const { html } = await post(step, { ...formValues(review), json: pasteBeans(['Secret Lot']) });
        expect(html).toContain('Is “Secret Lot” one of these coffees?');
      }
      expect(bagCount(db)).toBe(2);
      expect(pool()).toEqual(['Kenya Kii']);
    });

    test('an error that comes after "A new coffee" does not carry that answer to other JSON', async () => {
      const { post } = await pasting();
      await post('save', { json: pasteBeans(['Secret Lot', true], ['Kenya Kii']) });
      // Roaster notes are checked last, so this document asks about its coffee before it turns out invalid.
      const roaster_notes = [{ roaster: { name: 'Nobody Knows' }, note: 'x' }];
      const json = JSON.stringify({ ...JSON.parse(pasteBeans(['Kenya Kii Lot 2'])), roaster_notes });
      const asked = (await post('check', { json })).html;
      const invalid = await post('check', { ...formValues(asked), coffee_0: 'new' });
      expect(invalid.status).toBe(400);

      const { html } = await post('check', { ...formValues(invalid.html), json: pasteBeans(['Secret Lot']) });
      expect(html).toContain('Is “Secret Lot” one of these coffees?');
    });

    test('the line endings a browser gives a textarea are no change', async () => {
      const { post } = await pasting();
      const json = JSON.stringify(JSON.parse(pasteBeans(['Kenya Kii'])), null, 2);
      const reviewed = formValues((await post('check', { json })).html);
      expect((await post('save', { ...reviewed, json: json.replaceAll('\n', '\r\n') })).status).toBe(303);
    });
  });

  test('buying a private bean again asks, and picking the private coffee keeps the new bag private', async () => {
    const { db, me, post, pool } = await pasting();
    await post('save', { json: pasteBeans(['Secret Lot', true]) });
    const secret = Number(db.prepare("SELECT id FROM coffee WHERE name = 'Secret Lot'").get()?.id);
    const json = pasteBeans(['Secret Lot']);

    const asked = await post('check', { json });
    expect(asked.html).toContain('Is “Secret Lot” one of these coffees?');
    expect(asked.html).toContain(`name="coffee_0" value="${secret}"`);
    expect(asked.html).toContain('in the pool, where every account sees it');

    // The review shows the bag as private, and the pick decides that: its box can't be changed.
    const answered = { json, coffee_0: String(secret) };
    const { html } = await post('check', answered);
    expect(html).toContain('Secret Lot is already one of your private coffees.');
    expect(html).toContain(lockedBox(0));

    expect((await post('save', formValues(html))).status).toBe(303);
    expect(db.prepare('SELECT coffee_id FROM bag WHERE account_id = ?').all(me.accountId)).toEqual([
      { coffee_id: secret },
      { coffee_id: secret },
    ]);
    expect(pool()).toEqual([]);
  });
});

describe('a bag’s actions', () => {
  test('delete goes through a page that names the bag, and needs the confirmation and an own bag', async () => {
    const { db, request } = setup();
    const me = await redeemed(request, db);
    const them = await redeemed(request, db);
    addBag(db, me.accountId, structuredClone(fixture.bags[0]));
    const id = Number(db.prepare('SELECT id FROM bag').get()?.id);

    const bagPage = await (await request(`/bags/${id}`, { cookie: me.cookie })).text();
    expect(bagPage).toContain(`<a class="button danger" href="/bags/${id}/delete">Delete bag…</a>`);
    expect(bagPage).toContain('<button class="button secondary" type="submit">Make this bean private</button>');
    const confirmPage = await request(`/bags/${id}/delete`, { cookie: me.cookie });
    const confirmHtml = await confirmPage.text();
    expect(confirmHtml).toContain('Delete Ethiopia Sasaba from Nord Kaffe?');
    expect(confirmHtml).toContain(`action="/bags/${id}/delete"`);
    expect(confirmHtml).toContain('name="confirm" value="yes"');
    expect(confirmHtml).toContain(`href="/bags/${id}"`);
    expect((await request(`/bags/${id}/delete`, { cookie: them.cookie })).status).toBe(404);
    expect(bagCount(db)).toBe(1);

    expect((await request(`/bags/${id}/delete`, { form: {}, cookie: me.cookie })).status).toBe(400);
    expect((await request(`/bags/${id}/delete`, { form: { confirm: 'yes' }, cookie: them.cookie })).status).toBe(404);
    expect(bagCount(db)).toBe(1);
    const deleted = await request(`/bags/${id}/delete`, { form: { confirm: 'yes' }, cookie: me.cookie });
    expect([deleted.status, deleted.headers.get('location')]).toEqual([303, '/']);
    expect(bagCount(db)).toBe(0);
  });

  test('make private and publish move the bean, for its own account only', async () => {
    const { db, request } = setup();
    const me = await redeemed(request, db);
    const them = await redeemed(request, db);
    addBag(db, me.accountId, structuredClone(fixture.bags[0]));
    const id = Number(db.prepare('SELECT id FROM bag').get()?.id);
    const owner = () =>
      db
        .prepare('SELECT c.owner_account_id AS owner FROM bag b JOIN coffee c ON c.id = b.coffee_id WHERE b.id = ?')
        .get(id)?.owner;

    expect((await request(`/bags/${id}/private`, { form: {}, cookie: them.cookie })).status).toBe(404);
    expect(owner()).toBeNull();
    expect((await request(`/bags/${id}/private`, { form: {}, cookie: me.cookie })).status).toBe(303);
    expect(owner()).toBe(me.accountId);
    expect((await request(`/bags/${id}/publish`, { form: {}, cookie: me.cookie })).status).toBe(303);
    expect(owner()).toBeNull();
  });
});

describe('importing an export', () => {
  test('brings every bag of an export file into a fresh account, private beans still private', async () => {
    const { db, request } = setup();
    const old = await redeemed(request, db);
    for (const bag of fixture.bags) addBag(db, old.accountId, structuredClone(bag));
    const secret = structuredClone(fixture.bags[1]);
    secret.coffee.name = 'Secret Lot';
    secret.personal = { private: true };
    addBag(db, old.accountId, secret);
    const file = await (await request('/account/export.json', { cookie: old.cookie })).text();

    const fresh = await redeemed(request, db);
    const form = new FormData();
    form.set('file', new File([file], 'beanquery-bags.json', { type: 'application/json' }));
    const response = await request('/import', { multipart: form, cookie: fresh.cookie });
    expect(response.status).toBe(200);
    expect(await response.text()).toContain('6 bags were imported.');
    const mine = JSON.parse(await (await request('/account/export.json', { cookie: fresh.cookie })).text());
    expect(mine.bags).toHaveLength(6);
    expect(mine.bags.find((b: { coffee: { name: string } }) => b.coffee.name === 'Secret Lot').personal.private).toBe(
      true,
    );
  });
});

describe('the import’s own body limit', () => {
  test('takes a file over the app’s 1 MB form limit, and refuses one over 5 MB', async () => {
    const { db, request } = setup();
    const me = await redeemed(request, db);
    const upload = (bytes: number) => {
      const form = new FormData();
      form.set('file', new File(['x'.repeat(bytes)], 'big.json', { type: 'application/json' }));
      return request('/import', { multipart: form, cookie: me.cookie });
    };
    // Past the limit but not JSON: the contract check answers, not the size limit.
    expect((await upload(2 * 1024 * 1024)).status).toBe(400);
    expect((await upload(6 * 1024 * 1024)).status).toBe(413);
    // Other forms keep the 1 MB limit.
    const paste = await request('/add/check', { form: { json: 'x'.repeat(1024 * 1024) }, cookie: me.cookie });
    expect(paste.status).toBe(413);
  });

  test.each([
    'application/x-www-form-urlencoded',
    'multipart/form-data; boundary=x, application/x-www-form-urlencoded',
  ])('takes a file upload only, not a body sent as %s', async (type) => {
    const { db, request } = setup();
    const me = await redeemed(request, db);
    const response = await request('/import', {
      form: { json: JSON.stringify(fixture) },
      cookie: me.cookie,
      headers: { 'Content-Type': type },
    });
    expect(response.status).toBe(415);
    expect(Number(db.prepare('SELECT count(*) AS n FROM bag').get()?.n)).toBe(0);
  });

  test('asks about 100 roasters at a time, and keeps the answers already given', async () => {
    const { db, request } = setup();
    const me = await redeemed(request, db);
    const document = structuredClone(fixture);
    document.bags = Array.from({ length: 150 }, (_, index) => {
      const bag = structuredClone(fixture.bags[0]);
      bag.roaster = { name: `Nord ${index}` };
      return bag;
    });
    const roaster = String(db.prepare("SELECT id FROM roaster WHERE slug = 'nord-kaffe'").get()?.id);
    const send = async (answered: number) => {
      const multipart = new FormData();
      multipart.set('json', JSON.stringify(document));
      for (let index = 0; index < answered; index++) multipart.set(`roaster_${index}`, roaster);
      return (await request('/import', { multipart, cookie: me.cookie })).text();
    };
    const first = await send(0);
    expect(first.match(/<fieldset/g)).toHaveLength(100);
    expect(first).toContain('The other 50 come after these.');
    const second = await send(100);
    expect(second.match(/<fieldset/g)).toHaveLength(50);
    expect(second).toContain(`<input type="hidden" name="roaster_99" value="${roaster}"/>`);
    expect(second).not.toContain('come after these');
    expect(await send(150)).toContain('150 bags were imported.');
  });

  test('asks about 100 coffees at a time, and keeps the answers already given', async () => {
    const { db, request } = setup();
    const me = await redeemed(request, db);
    addBag(db, me.accountId, structuredClone(fixture.bags[0]));
    const document = structuredClone(fixture);
    document.bags = Array.from({ length: 150 }, (_, index) => {
      const bag = structuredClone(fixture.bags[0]);
      bag.coffee.name += ` Lot ${index}`;
      return bag;
    });
    const send = async (from: number, to: number) => {
      const multipart = new FormData();
      multipart.set('json', JSON.stringify(document));
      for (let index = from; index < to; index++) multipart.set(`coffee_${index}`, 'new');
      return (await request('/import', { multipart, cookie: me.cookie })).text();
    };
    const first = await send(0, 0);
    expect(first.match(/<fieldset/g)).toHaveLength(100);
    expect(first).toContain('The other 50 come after these.');
    const second = await send(0, 100);
    expect(second.match(/<fieldset/g)).toHaveLength(50);
    expect(second).toContain('<input type="hidden" name="coffee_99" value="new"/>');
    expect(second).not.toContain('come after these');
    expect(await send(0, 150)).toContain('150 bags were imported.');
  });

  test('takes an export back from the page’s form, where the browser made each line break two characters', async () => {
    const { db, request } = setup();
    const me = await redeemed(request, db);
    const form = new FormData();
    form.set('json', JSON.stringify(fixture) + '\r\n'.repeat(2.2 * 1024 * 1024));
    const response = await request('/import', { multipart: form, cookie: me.cookie });
    expect([response.status, (await response.text()).includes('5 bags were imported.')]).toEqual([200, true]);
  });

  test('sends a visitor who isn’t signed in to the sign-in page without reading the body', async () => {
    const { app } = setup();
    let read = false;
    const body = new ReadableStream(
      {
        pull(controller) {
          read = true;
          controller.close();
        },
      },
      // Nothing is pulled ahead, so a pull means the app read the body.
      { highWaterMark: 0 },
    );
    const init = { method: 'POST', body, duplex: 'half', headers: { Origin: 'http://localhost' } };
    const response = await app.request('/import', init as RequestInit);
    expect(response.status).toBe(303);
    expect(response.headers.get('location')).toBe('/sign-in');
    expect(read).toBe(false);
  });
});

describe('answers carried between steps', () => {
  test('a coffee answer goes from the question through the review to the save', async () => {
    const { db, request } = setup();
    const me = await redeemed(request, db);
    const them = await redeemed(request, db);
    addBag(db, them.accountId, structuredClone(fixture.bags[0]));
    const sasaba = Number(db.prepare("SELECT id FROM coffee WHERE name = 'Ethiopia Sasaba'").get()?.id);
    const json = pasteOf(0, (bag) => ((bag.coffee as { name: string }).name = 'Ethiopia Sasaba Lot 2'));

    const asked = await (await request('/add/check', { form: { json }, cookie: me.cookie })).text();
    expect(asked).toContain('Is “Ethiopia Sasaba Lot 2” one of these coffees?');
    expect(asked).toContain(`name="coffee_0" value="${sasaba}"`);

    const review = await (
      await request('/add/check', { form: { json, coffee_0: String(sasaba) }, cookie: me.cookie })
    ).text();
    expect(review).toContain('is already in the pool');
    expect(review).toContain(`<input type="hidden" name="coffee_0" value="${sasaba}"/>`);

    await request('/add/save', { form: { json, coffee_0: String(sasaba) }, cookie: me.cookie });
    expect(db.prepare('SELECT coffee_id FROM bag WHERE account_id = ?').get(me.accountId)).toEqual({
      coffee_id: sasaba,
    });
  });

  test('the private tick survives a round of questions', async () => {
    const { db, request } = setup();
    const me = await redeemed(request, db);
    const json = pasteOf(0, (bag) => (bag.roaster = { name: 'Nord Kaffee' }));
    const html = await (
      await request('/add/save', {
        form: { json, roaster_0: '999', private_was_0: 'no', private_0: 'yes' },
        cookie: me.cookie,
      })
    ).text();
    expect(html).toContain('No registered roaster is called');
    expect(html).toContain('<input type="hidden" name="private_was_0" value="no"/>');
    expect(html).toContain('<input type="hidden" name="private_0" value="yes"/>');

    const nord = Number(db.prepare("SELECT id FROM roaster WHERE slug = 'nord-kaffe'").get()?.id);
    await request('/add/save', {
      form: { json, roaster_0: String(nord), private_was_0: 'no', private_0: 'yes' },
      cookie: me.cookie,
    });
    expect(db.prepare('SELECT owner_account_id FROM coffee').all()).toEqual([{ owner_account_id: me.accountId }]);
  });

  test('publishing asks which close pool coffee the bean is, and moves the bag there', async () => {
    const { db, request } = setup();
    const me = await redeemed(request, db);
    const them = await redeemed(request, db);
    addBag(db, them.accountId, structuredClone(fixture.bags[0]));
    const sasaba = Number(db.prepare("SELECT id FROM coffee WHERE name = 'Ethiopia Sasaba'").get()?.id);
    const mine = structuredClone(fixture.bags[0]);
    mine.coffee.name = 'Ethiopia Sasaba Lot 2';
    mine.personal = { private: true };
    addBag(db, me.accountId, mine);
    const bagId = Number(db.prepare('SELECT id FROM bag WHERE account_id = ?').get(me.accountId)?.id);

    const asked = await (await request(`/bags/${bagId}/publish`, { form: {}, cookie: me.cookie })).text();
    expect(asked).toContain('Is “Ethiopia Sasaba Lot 2” one of these pool coffees?');
    expect(asked).toContain(`name="coffee" value="${sasaba}"`);

    const moved = await request(`/bags/${bagId}/publish`, { form: { coffee: String(sasaba) }, cookie: me.cookie });
    expect(moved.status).toBeLessThan(400);
    expect(db.prepare('SELECT coffee_id FROM bag WHERE id = ?').get(bagId)).toEqual({ coffee_id: sasaba });
  });
});
