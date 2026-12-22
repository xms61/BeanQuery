import type { DatabaseSync } from 'node:sqlite';

export interface CloseCoffee {
  id: number;
  name: string;
  private: boolean;
}

/** A name key with its words, split once however often it is compared. */
interface KeyWords {
  key: string;
  words: string[];
  distinct: Set<string>;
}

function wordsOf(key: string): KeyWords {
  const words = key.split(' ').filter(Boolean);
  return { key, words, distinct: new Set(words) };
}

function isClose(a: KeyWords, b: KeyWords): boolean {
  if (a.key === b.key) return false;
  const [shorter, longer] = a.key.length <= b.key.length ? [a, b] : [b, a];
  return (
    shorter.words.length > 0 &&
    shorter.words.length < longer.distinct.size &&
    shorter.words.every((word) => longer.distinct.has(word))
  );
}

/**
 * Whether two coffee name keys are close: one has every word of the other, plus more ("gathaithi aa" and
 * "gathaithi aa lot 2"). Keys that differ in a word, such as two lot numbers, are not close, because that word
 * usually marks a different coffee.
 */
export const isCloseName = (a: string, b: string): boolean => isClose(wordsOf(a), wordsOf(b));

/** Finds the coffees of a roaster that a new bean's name is close to. */
export type FindCloseCoffees = (
  roasterId: number,
  nameKey: string,
  options?: { ownSameName?: boolean },
) => CloseCoffee[];

/**
 * The coffees a new bean's name is close to: the roaster's pool coffees and the account's own private coffees, never
 * another account's private ones. With `ownSameName`, also the account's own private coffee with exactly that name. In
 * id order. Each roaster's coffees are read once, so make one finder per import, and none across a write.
 */
export function closeCoffeeFinder(db: DatabaseSync, accountId: number): FindCloseCoffees {
  const byRoaster = new Map<number, { coffee: CloseCoffee; name: KeyWords }[]>();
  const coffeesOf = (roasterId: number) => {
    let coffees = byRoaster.get(roasterId);
    if (coffees === undefined) {
      coffees = db
        .prepare(
          `SELECT id, name, name_key, owner_account_id FROM coffee
           WHERE roaster_id = ? AND (owner_account_id IS NULL OR owner_account_id = ?)
           ORDER BY id`,
        )
        .all(roasterId, accountId)
        .map((row) => ({
          coffee: { id: Number(row.id), name: String(row.name), private: row.owner_account_id !== null },
          name: wordsOf(String(row.name_key)),
        }));
      byRoaster.set(roasterId, coffees);
    }
    return coffees;
  };
  return (roasterId, nameKey, options = {}) => {
    const entered = wordsOf(nameKey);
    return coffeesOf(roasterId)
      .filter(
        ({ coffee, name }) => isClose(entered, name) || (options.ownSameName && coffee.private && name.key === nameKey),
      )
      .map(({ coffee }) => coffee);
  };
}
