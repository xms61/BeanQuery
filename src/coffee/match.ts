import type { DatabaseSync } from 'node:sqlite';

export interface CloseCoffee {
  id: number;
  name: string;
  private: boolean;
}

// A name with more words than this is close to none, which bounds the time and memory a comparison takes.
const maxWords = 30;

/** A name key with its words, split once however often it is compared. */
interface KeyWords {
  key: string;
  /** How many words it has, a repeated one counted each time. */
  count: number;
  distinct: string[];
}

function wordsOf(key: string): KeyWords {
  const words = key.split(' ', maxWords + 1).filter(Boolean);
  if (words.length > maxWords) return { key, count: 0, distinct: [] };
  return { key, count: words.length, distinct: [...new Set(words)] };
}

/** Whether two names are close. `words` are the distinct words of `a`, to look those of `b` up in. */
function isClose(a: KeyWords, words: Set<string>, b: KeyWords): boolean {
  const [shorter, longer] = a.key.length <= b.key.length ? [a, b] : [b, a];
  // The same name on both sides ends here too: it has no more distinct words than words.
  if (shorter.count === 0 || shorter.count >= longer.distinct.length) return false;
  let shared = 0;
  for (const word of b.distinct) if (words.has(word)) shared += 1;
  return shared === shorter.distinct.length;
}

/**
 * Whether two coffee name keys are close: one has every word of the other, plus more ("gathaithi aa" and
 * "gathaithi aa lot 2"). Keys that differ in a word, such as two lot numbers, are not close, because that word
 * usually marks a different coffee.
 */
export function isCloseName(a: string, b: string): boolean {
  const entered = wordsOf(a);
  return isClose(entered, new Set(entered.distinct), wordsOf(b));
}

/**
 * Finds the coffees that new beans' names are close to, for one account. Each roaster's coffees are read once, so make
 * one finder per import, and none across a write.
 */
export class CloseCoffeeFinder {
  /** How many coffees all the names so far were compared with. */
  compared = 0;
  private readonly byRoaster = new Map<number, { coffee: CloseCoffee; name: KeyWords }[]>();

  constructor(
    private readonly db: DatabaseSync,
    private readonly accountId: number,
  ) {}

  /**
   * The roaster's pool coffees and the account's own private coffees with a close name, never another account's private
   * ones. With `ownSameName`, also the account's own private coffee with exactly that name. In id order.
   */
  find(roasterId: number, nameKey: string, options: { ownSameName?: boolean } = {}): CloseCoffee[] {
    const coffees = this.coffeesOf(roasterId);
    this.compared += coffees.length;
    const entered = wordsOf(nameKey);
    const words = new Set(entered.distinct);
    return coffees
      .filter(
        ({ coffee, name }) =>
          isClose(entered, words, name) || (options.ownSameName && coffee.private && name.key === nameKey),
      )
      .map(({ coffee }) => coffee);
  }

  private coffeesOf(roasterId: number) {
    let coffees = this.byRoaster.get(roasterId);
    if (coffees === undefined) {
      coffees = this.db
        .prepare(
          `SELECT id, name, name_key, owner_account_id FROM coffee
           WHERE roaster_id = ? AND (owner_account_id IS NULL OR owner_account_id = ?)
           ORDER BY id`,
        )
        .all(roasterId, this.accountId)
        .map((row) => ({
          coffee: { id: Number(row.id), name: String(row.name), private: row.owner_account_id !== null },
          name: wordsOf(String(row.name_key)),
        }));
      this.byRoaster.set(roasterId, coffees);
    }
    return coffees;
  }
}

const maxListed = 50;

/** The close coffees to list in a question: 50 at most, and the account's own first when that leaves some out. */
export function closeCoffeesToList(candidates: CloseCoffee[]): CloseCoffee[] {
  if (candidates.length <= maxListed) return candidates;
  return candidates.toSorted((a, b) => Number(b.private) - Number(a.private)).slice(0, maxListed);
}
