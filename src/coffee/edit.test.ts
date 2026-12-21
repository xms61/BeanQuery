import { readFileSync } from 'node:fs';
import type { DatabaseSync } from 'node:sqlite';
import { describe, expect, test } from 'vitest';
import { exportBags } from '../bag/export.js';
import { importBags } from '../bag/import.js';
import { addBag } from '../bag/manage.js';
import { pasteLimits } from '../contract/bag-json.js';
import { migrate } from '../db/migrate.js';
import { openDatabase } from '../db.js';
import { importRoasters } from '../roaster/import.js';
import { editCoffee, moveBag, stillDiffering, useMine } from './edit.js';

const fixture = JSON.parse(
  readFileSync(new URL('../contract/fixtures/owner-bags-2026-10-12.json', import.meta.url), 'utf8'),
);

/** Account 1 has the five real bags (pool coffees 1 to 5). Account 2 has none yet. */
function seeded(): DatabaseSync {
  const db = openDatabase(':memory:');
  migrate(db);
  importRoasters(db, [
    { slug: 'nord-kaffe', name: 'Nord Kaffe', otherNames: [] },
    { slug: 'tanat-coffee', name: 'Tanat', otherNames: [] },
  ]);
  db.exec(`INSERT INTO account (id, key_hash, created_on, last_seen_on) VALUES
    (1, randomblob(32), '2026-10-12', '2026-10-12'), (2, randomblob(32), '2026-10-12', '2026-10-12')`);
  importBags(db, 1, JSON.stringify(fixture), { limits: pasteLimits });
  return db;
}

const sasaba = () => structuredClone(fixture.bags[0].coffee);

describe('editCoffee', () => {
  test('changes a pool coffee for every account, logging one row per changed field', () => {
    const db = seeded();
    addBag(db, 2, structuredClone(fixture.bags[0]));
    const facts = { ...sasaba(), region: 'Guji, Uraga', altitude: { printed: '2100m', min_m: 2100, max_m: 2100 } };

    expect(editCoffee(db, 2, 1, facts)).toEqual({
      status: 'saved',
      changed: ['region', 'altitude_printed', 'altitude_min_m', 'altitude_max_m'],
    });
    expect(exportBags(db, 1).bags[0]?.coffee).toMatchObject({ region: 'Guji, Uraga', altitude: facts.altitude });
    expect(db.prepare('SELECT account_id, field, old_value, new_value FROM coffee_edit ORDER BY id').all()).toEqual([
      { account_id: 2, field: 'region', old_value: 'Guji', new_value: 'Guji, Uraga' },
      { account_id: 2, field: 'altitude_printed', old_value: null, new_value: '2100m' },
      { account_id: 2, field: 'altitude_min_m', old_value: null, new_value: '2100' },
      { account_id: 2, field: 'altitude_max_m', old_value: null, new_value: '2100' },
    ]);
    db.close();
  });

  test('moves an altitude range wholly past the old one, up or down', () => {
    const db = seeded();
    const edit = (min_m: number, max_m: number) =>
      editCoffee(db, 1, 1, { ...sasaba(), altitude: { printed: null, min_m, max_m } });
    for (const [min, max] of [
      [1800, 2000],
      [2100, 2200],
      [1500, 1600],
    ] as const) {
      expect(edit(min, max)).toEqual({ status: 'saved', changed: ['altitude_min_m', 'altitude_max_m'] });
      expect(db.prepare('SELECT altitude_min_m AS min, altitude_max_m AS max FROM coffee WHERE id = 1').get()).toEqual({
        min,
        max,
      });
    }
    db.close();
  });

  test('logs list changes as JSON, and a rename with its new name key', () => {
    const db = seeded();
    const facts = { ...sasaba(), name: 'Ethiopia Sasaba Washed Lot', tasting_notes: ['Peach', 'Jasmine'] };

    expect(editCoffee(db, 1, 1, facts)).toMatchObject({ status: 'saved', changed: ['name', 'tasting_notes'] });
    expect(db.prepare('SELECT name, name_key FROM coffee WHERE id = 1').get()).toEqual({
      name: 'Ethiopia Sasaba Washed Lot',
      name_key: 'ethiopia sasaba washed lot',
    });
    expect(db.prepare("SELECT old_value, new_value FROM coffee_edit WHERE field = 'tasting_notes'").get()).toEqual({
      old_value: '["Pineapple","Bergamot","Peach"]',
      new_value: '["Peach","Jasmine"]',
    });
    db.close();
  });

  test('an account with no bag on a pool coffee cannot edit it', () => {
    const db = seeded();
    expect(editCoffee(db, 2, 1, { ...sasaba(), region: 'Vandal' })).toEqual({ status: 'not_allowed' });
    expect(db.prepare('SELECT region FROM coffee WHERE id = 1').get()).toEqual({ region: 'Guji' });
    db.close();
  });

  test("another account's private coffee answers as if it didn't exist", () => {
    const db = seeded();
    const secret = structuredClone(fixture.bags[0]);
    secret.personal = { private: true };
    addBag(db, 2, secret);

    expect(editCoffee(db, 1, 6, { ...sasaba(), region: 'Peek' })).toEqual({ status: 'not_found' });
    expect(editCoffee(db, 1, 999, sasaba())).toEqual({ status: 'not_found' });
    db.close();
  });

  test('edits an own private coffee in place, without the pool edit log', () => {
    const db = seeded();
    const secret = structuredClone(fixture.bags[0]);
    secret.personal = { private: true };
    addBag(db, 2, secret);

    expect(editCoffee(db, 2, 6, { ...sasaba(), farm: 'Secret Farm' })).toMatchObject({ status: 'saved' });
    expect(db.prepare('SELECT farm FROM coffee WHERE id = 6').get()).toEqual({ farm: 'Secret Farm' });
    expect(db.prepare('SELECT count(*) AS n FROM coffee_edit').get()).toEqual({ n: 0 });
    db.close();
  });

  test('refuses a rename onto another pool coffee of the same roaster, and offers to move the bag there', () => {
    const db = seeded();
    const facts = { ...sasaba(), name: 'PERU LA DANTA' };

    expect(editCoffee(db, 1, 1, facts)).toEqual({ status: 'name_taken', coffeeId: 2 });
    expect(db.prepare('SELECT name FROM coffee WHERE id = 1').get()).toEqual({ name: 'Ethiopia Sasaba' });

    expect(moveBag(db, 1, 1, 2)).toBe(true);
    expect(db.prepare('SELECT coffee_id FROM bag WHERE id = 1').get()).toEqual({ coffee_id: 2 });
    expect(db.prepare('SELECT count(*) AS n FROM coffee WHERE id = 1').get()).toEqual({ n: 1 });
    db.close();
  });

  test('checks the facts by the contract, naming the field', () => {
    const db = seeded();
    expect(editCoffee(db, 1, 1, { ...sasaba(), varieties: Array(21).fill('SL28') })).toEqual({
      status: 'invalid',
      errors: [{ path: 'varieties', message: expect.stringMatching(/20/) }],
    });
    db.close();
  });
});

describe('moveBag', () => {
  test("can't move a bag onto another account's private coffee or another account's bag at all", () => {
    const db = seeded();
    const secret = structuredClone(fixture.bags[1]);
    secret.personal = { private: true };
    addBag(db, 2, secret);

    expect(moveBag(db, 1, 1, 6)).toBe(false);
    expect(moveBag(db, 2, 1, 2)).toBe(false);
    expect(db.prepare('SELECT coffee_id FROM bag WHERE id = 1').get()).toEqual({ coffee_id: 1 });
    db.close();
  });
});

describe('moveBag, and privacy', () => {
  test('never moves a private bag onto a pool coffee, or a published bag onto a private coffee', () => {
    const db = seeded();
    const secret = structuredClone(fixture.bags[0]);
    secret.coffee.name = 'Secret Lot';
    secret.harvest = '2026/27';
    secret.personal = { private: true };
    addBag(db, 1, secret);

    expect(moveBag(db, 1, 6, 1)).toBe(false);
    expect(moveBag(db, 1, 1, 6)).toBe(false);
    expect(db.prepare('SELECT id, coffee_id FROM bag WHERE id IN (1, 6) ORDER BY id').all()).toEqual([
      { id: 1, coffee_id: 1 },
      { id: 6, coffee_id: 6 },
    ]);
    expect(db.prepare('SELECT count(*) AS n FROM coffee_harvest').get()).toEqual({ n: 0 });
    db.close();
  });

  test("never moves a bag onto another roaster's coffee", () => {
    const db = seeded();
    expect(moveBag(db, 1, 1, 3)).toBe(false);
    db.close();
  });
});

describe('useMine', () => {
  test('applies one differing value from a paste as a logged edit', () => {
    const db = seeded();
    addBag(db, 2, structuredClone(fixture.bags[0]));

    expect(useMine(db, 2, 1, [{ field: 'region', yours: 'Sidama' }])).toMatchObject({
      status: 'saved',
      changed: ['region'],
    });
    expect(useMine(db, 2, 1, [{ field: 'altitude_min_m', yours: '1900' }])).toMatchObject({ status: 'invalid' });
    expect(useMine(db, 2, 1, [{ field: 'tasting_notes', yours: '["Peach"]' }])).toMatchObject({ status: 'saved' });
    expect(useMine(db, 2, 1, [{ field: 'decaf', yours: 'true' }])).toMatchObject({
      status: 'saved',
      changed: ['decaf'],
    });
    expect(db.prepare('SELECT region, decaf FROM coffee WHERE id = 1').get()).toEqual({ region: 'Sidama', decaf: 1 });
    db.close();
  });

  test('applies both altitude bounds together, where either one alone would cross the other', () => {
    const db = seeded();
    addBag(db, 2, structuredClone(fixture.bags[0]));
    const altitude = () =>
      db.prepare('SELECT altitude_min_m AS min, altitude_max_m AS max FROM coffee WHERE id = 1').get();
    db.exec('UPDATE coffee SET altitude_min_m = 1800, altitude_max_m = 2000 WHERE id = 1');
    const min = { field: 'altitude_min_m', yours: '2100' };
    const max = { field: 'altitude_max_m', yours: '2200' };

    expect(useMine(db, 2, 1, [min])).toMatchObject({ status: 'invalid' });
    expect(altitude()).toEqual({ min: 1800, max: 2000 });
    expect(useMine(db, 2, 1, [min, max])).toEqual({ status: 'saved', changed: ['altitude_min_m', 'altitude_max_m'] });
    expect(altitude()).toEqual({ min: 2100, max: 2200 });
    db.close();
  });

  test("answers not_found for another account's private coffee before checking anything, so its facts can't be probed", () => {
    const db = seeded();
    const secret = structuredClone(fixture.bags[2]);
    secret.personal = { private: true };
    addBag(db, 2, secret);

    for (const value of ['1650', '99999', 'Valid region']) {
      expect(useMine(db, 1, 6, [{ field: 'altitude_min_m', yours: value }])).toEqual({ status: 'not_found' });
      expect(useMine(db, 1, 999, [{ field: 'altitude_min_m', yours: value }])).toEqual({ status: 'not_found' });
    }
    expect(useMine(db, 2, 1, [{ field: 'altitude_min_m', yours: '99999' }])).toEqual({ status: 'not_allowed' });
    db.close();
  });

  test('refuses a field that is not a coffee fact', () => {
    const db = seeded();
    expect(() => useMine(db, 1, 1, [{ field: 'owner_account_id', yours: '2' }])).toThrow(/not a coffee fact/);
    db.close();
  });
});

describe('stillDiffering', () => {
  test('gives the pasted values that differ from the coffee as it is now, with its values', () => {
    const db = seeded();
    addBag(db, 2, structuredClone(fixture.bags[0]));
    const pasted = [
      { bagId: 6, field: 'region', yours: 'Sidama' },
      { bagId: 6, field: 'decaf', yours: 'true' },
      { bagId: 6, field: 'tasting_notes', yours: '["Peach"]' },
      { bagId: 6, field: 'country', yours: 'Ethiopia' },
    ];
    useMine(db, 2, 1, [{ field: 'region', yours: 'Sidama' }]);

    expect(stillDiffering(db, 2, pasted)).toEqual([
      { bagId: 6, field: 'decaf', pool: 'false', yours: 'true' },
      { bagId: 6, field: 'tasting_notes', pool: '["Pineapple","Bergamot","Peach"]', yours: '["Peach"]' },
    ]);
    db.close();
  });

  test("says nothing about another account's bag", () => {
    const db = seeded();
    const secret = structuredClone(fixture.bags[0]);
    secret.personal = { private: true };
    addBag(db, 2, secret);
    expect(stillDiffering(db, 1, [{ bagId: 6, field: 'region', yours: 'Guess' }])).toEqual([]);
    db.close();
  });
});
