import type { DatabaseSync } from 'node:sqlite';
import { roasterNameKey } from './name-key.js';

export interface Roaster {
  id: number;
  name: string;
  slug: string;
  source: 'every_coffee' | 'admin';
}

/**
 * Adds a roaster every.coffee lacks. Its slug starts with `admin:`, which every.coffee slugs never contain, so the
 * weekly import can't overwrite it.
 */
export function addRoaster(db: DatabaseSync, enteredName: string): Roaster {
  const name = enteredName.replace(/\s+/g, ' ').trim();
  const nameKey = roasterNameKey(name);
  if (nameKey === '')
    throw new Error(`The roaster name ${JSON.stringify(enteredName)} needs at least one letter or digit.`);

  const base = `admin:${nameKey.replace(/ /g, '-')}`;
  const taken = db.prepare('SELECT 1 FROM roaster WHERE slug = ?');
  let slug = base;
  for (let n = 2; taken.get(slug) !== undefined; n++) slug = `${base}-${n}`;

  const row = db
    .prepare(
      "INSERT INTO roaster (name, name_key, slug, source) VALUES (?, ?, ?, 'admin') RETURNING id, name, slug, source",
    )
    .get(name, nameKey, slug);
  return toRoaster(row);
}

/** The roasters an entered name could mean, by name key or alias, in id order. */
export function findRoasters(db: DatabaseSync, enteredName: string): Roaster[] {
  const key = roasterNameKey(enteredName);
  return db
    .prepare(
      `SELECT id, name, slug, source FROM roaster
       WHERE name_key = ?1 OR id IN (SELECT roaster_id FROM roaster_alias WHERE alias_key = ?1)
       ORDER BY id`,
    )
    .all(key)
    .map(toRoaster);
}

// Words roasters add to their names in some places and not others ("Tanat" and "Tanat Coffee Roasters").
const fillerWords = new Set([
  'the',
  'coffee',
  'coffees',
  'roasters',
  'roaster',
  'roastery',
  'roasting',
  'roast',
  'co',
  'company',
  'cafe',
  'kaffe',
  'kaffee',
  'rosterei',
  'kaffeerosterei',
  'torrefacteur',
  'torrefaction',
]);

const coreOf = (nameKey: string) =>
  nameKey
    .split(' ')
    .filter((word) => word !== '' && !fillerWords.has(word))
    .join(' ');

const firstWord = (core: string) => core.split(' ', 1)[0] ?? '';

/** Finds registered roasters whose names are close to an entered name that resolved to none. */
export type SuggestRoasters = (enteredName: string) => Roaster[];

/**
 * Close names are the same once filler words such as "Coffee" or "Roasters" are dropped, or one starts with the
 * other. At most ten, in id order. The registry's thousands of names are read once, on the first lookup, and grouped by
 * first word, which close names always share. So make one suggester per import, not one per bag.
 */
export function roasterSuggester(db: DatabaseSync): SuggestRoasters {
  let byFirstWord: Map<string, { core: string; roaster: Roaster }[]> | undefined;
  return (enteredName) => {
    const entered = coreOf(roasterNameKey(enteredName));
    if (entered === '') return [];
    byFirstWord ??= roastersByFirstWord(db);
    const isClose = (core: string) =>
      core === entered || core.startsWith(`${entered} `) || entered.startsWith(`${core} `);
    return (byFirstWord.get(firstWord(entered)) ?? [])
      .filter(({ core }) => isClose(core))
      .slice(0, 10)
      .map(({ roaster }) => roaster);
  };
}

function roastersByFirstWord(db: DatabaseSync) {
  const rows = db.prepare('SELECT id, name, name_key, slug, source FROM roaster ORDER BY id').all();
  return Map.groupBy(
    rows.map((row) => ({ core: coreOf(String(row.name_key)), roaster: toRoaster(row) })),
    ({ core }) => firstWord(core),
  );
}

function toRoaster(row: Record<string, unknown> | undefined): Roaster {
  if (row === undefined) throw new Error('Expected a roaster row');
  return {
    id: Number(row.id),
    name: String(row.name),
    slug: String(row.slug),
    source: row.source === 'admin' ? 'admin' : 'every_coffee',
  };
}
