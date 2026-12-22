import { createHash } from 'node:crypto';
import { type Context, Hono, type Next } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import type { BagPreview, CoffeeChoice, CoffeeQuestion, Difference, RoasterQuestion } from '../../bag/import.js';
import { importBags, maxListed } from '../../bag/import.js';
import { coffeeOfBag, type PastedFact, stillDiffering, useMine } from '../../coffee/edit.js';
import {
  type ContractBag,
  type ContractError,
  exportLimits,
  parseBagsJson,
  pasteLimits,
} from '../../contract/bag-json.js';
import { AddTabs } from '../components.js';
import { type Env, requireAccount } from '../context.js';
import { altitudeText, origin, processLabel } from '../format.js';
import { AppPage } from '../layout.js';

/** Adding bags by pasting JSON (check, answer questions, save), "Use mine", and importing an export file. */
export const addRoutes = new Hono<Env>();

/**
 * The answers a form carries, by bag index: roaster and coffee picks, and the "Keep this bean private" boxes the user
 * changed. A box left as it was is not here, so the pasted JSON's own `personal.private` stands.
 */
export interface Answers {
  roasters: Record<number, number>;
  coffees: Record<number, CoffeeChoice>;
  private: Record<number, boolean>;
}

addRoutes.get('/add', (c) => {
  const accountId = requireAccount(c);
  if (accountId instanceof Response) return accountId;
  return c.html(<AddPage admin={c.var.admin} json="" answers={{ roasters: {}, coffees: {}, private: {} }} />);
});

for (const step of ['check', 'save'] as const) {
  addRoutes.post(`/add/${step}`, async (c) => {
    const accountId = requireAccount(c);
    if (accountId instanceof Response) return accountId;
    const body = await c.req.parseBody();
    const json = typeof body.json === 'string' ? body.json : '';
    // The JSON stays editable next to the answers. Other JSON than they were given for gets a new review, never a save.
    const changed = typeof body.checked === 'string' && body.checked !== digest(json);
    const answers = changed ? ticksOnly(readAnswers(body)) : readAnswers(body);
    const result = importBags(c.var.config.db, accountId, withPrivate(json, answers.private), {
      limits: pasteLimits,
      roasterChoices: answers.roasters,
      coffeeChoices: answers.coffees,
      preview: step === 'check' || changed,
    });
    if (result.status === 'saved') {
      if (result.differences.length === 0) {
        return c.redirect(result.bagIds.length === 1 ? `/bags/${result.bagIds[0]}` : '/', 303);
      }
      return c.html(<SavedPage admin={c.var.admin} bagIds={result.bagIds} differences={result.differences} />);
    }
    return c.html(
      <AddPage admin={c.var.admin} json={json} answers={answers} result={result} changed={changed} />,
      result.status === 'invalid' ? 400 : 200,
    );
  });
}

addRoutes.post('/use-mine', async (c) => {
  const accountId = requireAccount(c);
  if (accountId instanceof Response) return accountId;
  const { db } = c.var.config;
  const body = await c.req.parseBody();
  const listed = readDifferences(body);
  const picked = typeof body.use === 'string' && /^\d{1,6}$/.test(body.use) ? listed[Number(body.use)] : undefined;
  if (picked === undefined || !listed.every(({ field }) => Object.hasOwn(fieldLabels, field))) return c.notFound();
  const coffeeId = coffeeOfBag(db, accountId, picked.bagId);
  if (coffeeId === undefined) return c.notFound();

  const together = altitudeBounds.includes(picked.field)
    ? listed.filter(({ bagId, field }) => bagId === picked.bagId && altitudeBounds.includes(field))
    : [picked];
  const result = useMine(db, accountId, coffeeId, together);
  if (result.status === 'not_found' || result.status === 'not_allowed') return c.notFound();

  const left = stillDiffering(db, accountId, listed);
  const listedBags = new Set(listed.map(({ bagId }) => bagId));
  const next = listedBags.size === 1 ? `/bags/${picked.bagId}` : '/';
  if (result.status === 'saved' && left.length === 0) return c.redirect(next, 303);
  const bagIds = [...new Set(left.map(({ bagId }) => bagId))];
  const indexOf = new Map(bagIds.map((bagId, index) => [bagId, index]));
  return c.html(
    <AppPage title="Facts that differ" section="add" admin={c.var.admin}>
      <h1>Facts that differ</h1>
      {result.status === 'saved' ? (
        <p class="ok" role="status">
          Your value is used now.
        </p>
      ) : (
        <p class="error" role="alert">
          That value no longer fits the coffee's other facts, so nothing changed.
        </p>
      )}
      <Differences
        bagIds={bagIds}
        differences={left.map((difference) => ({ ...difference, index: indexOf.get(difference.bagId) ?? 0 }))}
      />
      <a class="button" href={next}>
        {listedBags.size === 1 ? 'Open the bag' : 'To the library'}
      </a>
    </AppPage>,
    result.status === 'saved' ? 200 : 409,
  );
});

// An export can be up to 4 MB, more than the app's 1 MB for other forms, so the sign-in is checked before the body.
addRoutes.post(
  '/import',
  signedInOnly,
  multipartOnly,
  bodyLimit({
    maxSize: 5 * 1024 * 1024,
    onError: (c) => c.text('That file is larger than an export can be (4 MB).', 413),
  }),
  async (c) => {
    const accountId = requireAccount(c);
    if (accountId instanceof Response) return accountId;
    const body = await c.req.parseBody();
    // From the page's own form, each line break comes back as CRLF, which could take the export past its limit.
    const sentBack = typeof body.json === 'string' ? body.json.replaceAll('\r\n', '\n') : '';
    const json = body.file instanceof File ? await body.file.text() : sentBack;
    const answers = readAnswers(body);
    const result = importBags(c.var.config.db, accountId, json, {
      limits: exportLimits,
      roasterChoices: answers.roasters,
      coffeeChoices: answers.coffees,
    });
    if (result.status === 'saved') {
      return c.html(
        <AppPage title="Imported" section="account" admin={c.var.admin}>
          <h1>Imported</h1>
          <p>{result.bagIds.length === 1 ? '1 bag was imported.' : `${result.bagIds.length} bags were imported.`}</p>
          {result.differences.length > 0 && <Differences bagIds={result.bagIds} differences={result.differences} />}
          <a class="button" href="/">
            To the library
          </a>
        </AppPage>,
      );
    }
    return c.html(
      <AppPage title="Import" section="account" admin={c.var.admin}>
        <h1>Import an export</h1>
        {/* Multipart, so the export goes back at its own size; URL-encoding could triple it past the limit. */}
        <form method="post" action="/import" enctype="multipart/form-data" class="card">
          {result.status !== 'invalid' && (
            <textarea name="json" hidden>
              {json}
            </textarea>
          )}
          <Outcome result={result} answers={answers} />
          {result.status !== 'invalid' && (
            <button class="button" type="submit">
              Import
            </button>
          )}
        </form>
      </AppPage>,
      result.status === 'invalid' ? 400 : 200,
    );
  },
);

async function signedInOnly(c: Context<Env>, next: Next) {
  const accountId = requireAccount(c);
  if (accountId instanceof Response) return accountId;
  await next();
}

/** Takes file uploads only, since the import forms send nothing else. The app has checked the rest of the header. */
async function multipartOnly(c: Context<Env>, next: Next) {
  if (!/^multipart\/form-data/i.test(c.req.header('content-type') ?? '')) {
    return c.text('Send the export as a file upload.', 415);
  }
  await next();
}

/**
 * Reads `roaster_<index>`, `coffee_<index>` and `private_<index>` from a posted form. `private_was_<index>` says how the
 * JSON has that bag, because a browser doesn't post an unticked box: only a box that differs from it is an answer.
 */
export function readAnswers(body: Record<string, unknown>): Answers {
  const answers: Answers = { roasters: {}, coffees: {}, private: {} };
  for (const [key, value] of Object.entries(body)) {
    if (typeof value !== 'string') continue;
    const match = /^(roaster|coffee|private_was)_(\d{1,4})$/.exec(key);
    if (match === null) continue;
    const index = Number(match[2]);
    if (match[1] === 'roaster' && /^[1-9]\d{0,15}$/.test(value)) answers.roasters[index] = Number(value);
    if (match[1] === 'coffee' && (value === 'new' || /^[1-9]\d{0,15}$/.test(value))) {
      answers.coffees[index] = value === 'new' ? 'new' : Number(value);
    }
    if (match[1] === 'private_was') {
      const isPrivate = body[`private_${match[2]}`] === 'yes';
      if (isPrivate !== (value === 'yes')) answers.private[index] = isPrivate;
    }
  }
  return answers;
}

/**
 * The facts the "Use mine" page listed, from `bag_<n>`, `field_<n>` and `yours_<n>`, in order. A page has no other place
 * to keep them, so its form carries them all. A browser posts each line break as CRLF, which the paste didn't have.
 */
function readDifferences(body: Record<string, unknown>): (PastedFact & { bagId: number })[] {
  const text = (name: string) => (typeof body[name] === 'string' ? body[name].replace(/\r\n?/g, '\n') : undefined);
  const listed: (PastedFact & { bagId: number })[] = [];
  for (let n = 0; n < maxListed; n++) {
    const field = text(`field_${n}`);
    if (field === undefined) break;
    listed.push({ bagId: positive(text(`bag_${n}`)), field, yours: text(`yours_${n}`) ?? null });
  }
  return listed;
}

/** What identifies the pasted document: its content, not its spacing or line endings, which a browser changes. */
function digest(json: string): string {
  const parsed = parseBagsJson(json, pasteLimits);
  return createHash('sha256')
    .update(parsed.ok ? JSON.stringify(parsed.value) : json)
    .digest('base64url');
}

/**
 * The answers that outlive a change of the JSON: only the boxes ticked to keep a bean private, which the next review
 * shows. Picks and unticked boxes were about other bags, and could publish a bean without asking.
 */
function ticksOnly(answers: Answers): Answers {
  const ticked = Object.entries(answers.private).filter(([, isPrivate]) => isPrivate);
  return { roasters: {}, coffees: {}, private: Object.fromEntries(ticked) };
}

/** The pasted document with the private flag of each bag whose box the user changed; the other bags keep their own. */
function withPrivate(json: string, changed: Answers['private']): string {
  const parsed = parseBagsJson(json, pasteLimits);
  // Not valid: the save checks it again and reports it.
  if (!parsed.ok) return json;
  parsed.value.bags.forEach((bag, index) => {
    const isPrivate = changed[index];
    if (isPrivate !== undefined) bag.personal = { ...bag.personal, private: isPrivate };
  });
  return JSON.stringify(parsed.value);
}

const positive = (value: string | undefined) => (/^[1-9]\d{0,15}$/.test(value ?? '') ? Number(value) : 0);

type Outcome =
  | { status: 'preview'; bags: BagPreview[]; differences: Difference[] }
  | { status: 'needs_roaster'; bags: RoasterQuestion[]; left?: number }
  | { status: 'needs_coffee'; bags: CoffeeQuestion[]; left?: number }
  | { status: 'invalid'; errors: ContractError[] };

function AddPage(props: { admin: boolean; json: string; answers: Answers; result?: Outcome; changed?: boolean }) {
  const { result } = props;
  const parsed = result?.status === 'preview' ? parseBagsJson(props.json, pasteLimits) : undefined;
  const bags = parsed?.ok ? parsed.value.bags : [];
  return (
    <AppPage title="Add bag" section="add" admin={props.admin}>
      <div class="page-head">
        <h1>Add bag</h1>
      </div>
      <AddTabs current="paste" />
      <form method="post" action="/add/check" class="add-grid">
        <section class="card">
          <label class="field">
            Paste the JSON block your LLM wrote after the plan.
            <textarea name="json" class="code" rows={28} spellcheck={false} required>
              {props.json}
            </textarea>
          </label>
          {result?.status === 'preview' && (
            <p class="ok small">
              Valid beanquery.bags/v1 with {result.bags.length === 1 ? '1 bag' : `${result.bags.length} bags`}
            </p>
          )}
          <button class="button secondary" type="submit">
            Check
          </button>
        </section>
        {result !== undefined && (
          <section class="card">
            {props.changed && (
              <p class="callout" role="status">
                The JSON changed since you checked it, so nothing is saved yet.
              </p>
            )}
            {result.status !== 'invalid' && <input type="hidden" name="checked" value={digest(props.json)} />}
            <Outcome result={result} answers={props.answers} />
            {result.status === 'preview' && (
              <>
                {bags.map((bag, index) => (
                  <BagSummary
                    index={index}
                    bag={bag}
                    isPrivate={props.answers.private[index] ?? bag.personal?.private === true}
                    preview={result.bags[index]}
                  />
                ))}
                {result.differences.length > 0 && <DifferencesNote differences={result.differences} />}
                <p class="muted small">
                  Leave a bag's “Keep this bean private” unticked to add its bean facts to the pool. Your roast date,
                  plan, water, grind, notes and rating are never shared; only your rating counts, without your account,
                  toward the collective rating.
                </p>
                <div class="actions">
                  <button class="button" type="submit" formaction="/add/save">
                    {bags.length === 1 ? 'Save bag' : `Save ${bags.length} bags`}
                  </button>
                  <a class="button quiet" href="/add">
                    Cancel
                  </a>
                </div>
              </>
            )}
          </section>
        )}
      </form>
    </AppPage>
  );
}

/** The errors, the questions with the earlier answers kept, or nothing for a preview (shown by the caller). */
export function Outcome(props: { result: Outcome; answers: Answers }) {
  const { result } = props;
  // JSON with an error gets changed before the next check, so its picks go, as for any changed JSON.
  const answers = result.status === 'invalid' ? ticksOnly(props.answers) : props.answers;
  const kept = (
    <>
      {Object.entries(answers.roasters).map(([index, id]) =>
        result.status === 'needs_roaster' && result.bags.some((q) => q.index === Number(index)) ? null : (
          <input type="hidden" name={`roaster_${index}`} value={String(id)} />
        ),
      )}
      {Object.entries(answers.coffees).map(([index, choice]) =>
        result.status === 'needs_coffee' && result.bags.some((q) => q.index === Number(index)) ? null : (
          <input type="hidden" name={`coffee_${index}`} value={String(choice)} />
        ),
      )}
      {result.status !== 'preview' &&
        Object.entries(answers.private).map(([index, isPrivate]) => (
          <>
            <input type="hidden" name={`private_was_${index}`} value={isPrivate ? 'no' : 'yes'} />
            {isPrivate && <input type="hidden" name={`private_${index}`} value="yes" />}
          </>
        ))}
    </>
  );
  if (result.status === 'invalid') {
    return (
      <div class="problem">
        {kept}
        <h2>The JSON doesn't fit the contract</h2>
        <ul class="small">
          {result.errors.map((error) => (
            <li>
              {error.path !== '' && <code>{error.path}</code>} {error.message}
            </li>
          ))}
        </ul>
      </div>
    );
  }
  if (result.status === 'needs_roaster') {
    return (
      <>
        {kept}
        {result.bags.map((question) => (
          <fieldset class="question">
            <legend>
              {question.reason === 'unknown'
                ? `No registered roaster is called “${question.entered}”`
                : `Several roasters are called “${question.entered}”`}
            </legend>
            <p class="muted small">
              Pick the right one so the bean joins its roaster. Nothing is saved until the roaster is set.
            </p>
            {question.candidates.map((roaster) => (
              <label class="choice">
                <input type="radio" name={`roaster_${question.index}`} value={String(roaster.id)} required />
                <span>
                  <strong>{roaster.name}</strong>
                  <span class="muted small">
                    {roaster.source === 'every_coffee'
                      ? ` every.coffee/roaster/${roaster.slug}`
                      : ' added by the admin'}
                  </span>
                </span>
              </label>
            ))}
            {question.candidates.length === 0 && (
              <p class="muted">No roaster has a similar name. Not on every.coffee? Ask the admin to add it.</p>
            )}
          </fieldset>
        ))}
        <QuestionsLeft result={result} />
        <button class="button" type="submit">
          Use these roasters
        </button>
      </>
    );
  }
  if (result.status === 'needs_coffee') {
    return (
      <>
        {kept}
        {result.bags.map((question) => (
          <fieldset class="question">
            <legend>Is “{question.entered}” one of these coffees?</legend>
            <p class="muted small">
              A coffee with this name or a close one is already there. Pick it, or keep yours as a new coffee.
            </p>
            {question.candidates.map((coffee) => (
              <label class="choice">
                <input type="radio" name={`coffee_${question.index}`} value={String(coffee.id)} required />
                <span>
                  <strong>{coffee.name}</strong>
                  <span class="muted small">{coffee.private ? ' your private coffee' : ' in the pool'}</span>
                </span>
              </label>
            ))}
            <label class="choice">
              <input type="radio" name={`coffee_${question.index}`} value="new" required />
              <span>
                <strong>A new coffee</strong>
                <span class="muted small"> in the pool, where every account sees it</span>
              </span>
            </label>
          </fieldset>
        ))}
        <QuestionsLeft result={result} />
        <button class="button" type="submit">
          Use these coffees
        </button>
      </>
    );
  }
  return kept;
}

function QuestionsLeft({ result }: { result: { bags: unknown[]; left?: number } }) {
  if (result.left === undefined) return null;
  return (
    <p class="muted small">
      These are the first {result.bags.length} questions. The other {result.left} come after these.
    </p>
  );
}

const coffeeOutcome: Record<BagPreview['coffee'], (name: string) => string> = {
  joins_pool: (name) =>
    `${name} is already in the pool. Your bag links to it, and facts the pool is missing are filled from yours.`,
  new_pool: (name) => `${name} is new to the pool. Its bean facts become visible to every account.`,
  joins_private: (name) => `${name} is already one of your private coffees. Your bag joins it.`,
  new_private: (name) => `${name} becomes a private coffee that only you see.`,
};

function BagSummary(props: { index: number; bag: ContractBag; isPrivate: boolean; preview: BagPreview | undefined }) {
  const { index, bag, isPrivate, preview } = props;
  // Private without its own flag: the user picked their private coffee for it, or another bag here keeps this bean
  // private. That decides it, not the box.
  const followsPrivate = !isPrivate && (preview?.coffee === 'joins_private' || preview?.coffee === 'new_private');
  const water = bag.brew.water;
  return (
    <div class="bag-summary">
      {preview && (
        <div class="callout">
          <strong>{preview.roaster}</strong>{' '}
          <span class="pill quiet">
            {preview.roasterMatch === 'name'
              ? 'Registered roaster'
              : preview.roasterMatch === 'alias'
                ? 'Matched by a known spelling'
                : 'Your pick'}
          </span>
          <p class="muted small">{coffeeOutcome[preview.coffee](bag.coffee.name)}</p>
          <input type="hidden" name={`private_was_${index}`} value={bag.personal?.private ? 'yes' : 'no'} />
          <label class="check">
            <input
              type="checkbox"
              name={`private_${index}`}
              value="yes"
              checked={isPrivate || followsPrivate}
              disabled={followsPrivate}
            />{' '}
            Keep this bean private<span class="visually-hidden">: {bag.coffee.name}</span>
          </label>
          {followsPrivate && (
            <p class="muted small">This bag shares a coffee you keep private, so it stays private too.</p>
          )}
        </div>
      )}
      <h2>Bean facts</h2>
      <table class="rows">
        <tbody>
          <Row label="Coffee" value={bag.coffee.name} />
          <Row label="Country and region" value={origin(bag.coffee.country, bag.coffee.region)} />
          <Row label="Producer" value={[bag.coffee.producer, bag.coffee.farm].filter(Boolean).join(', ')} />
          <Row label="Varieties" value={bag.coffee.varieties.join(', ')} />
          <Row
            label="Process"
            value={
              bag.coffee.process.printed ?? (bag.coffee.process.category && processLabel(bag.coffee.process.category))
            }
          />
          <Row label="Altitude" value={altitudeText(bag.coffee.altitude)} />
          <Row label="Roaster's notes" value={bag.coffee.tasting_notes.join(', ')} />
          <Row label="Harvest" value={bag.harvest} />
        </tbody>
      </table>
      <h2>Your bag</h2>
      <table class="rows">
        <tbody>
          <Row
            label="Roast date"
            value={
              bag.roast_date.date === null
                ? `${bag.roast_date.status}${bag.roast_date.printed ? ` (printed ${bag.roast_date.printed})` : ''}`
                : `${bag.roast_date.date}${bag.roast_date.printed ? ` (printed ${bag.roast_date.printed})` : ''}`
            }
          />
          <Row
            label="Roast degree"
            value={bag.roast.degree && `${processLabel(bag.roast.degree)}${bag.roast.assumed ? ', assumed' : ''}`}
          />
          <Row
            label="Weight"
            value={bag.weight.grams === null ? null : `${bag.weight.grams} g${bag.weight.assumed ? ', assumed' : ''}`}
          />
          <Row
            label="Plan"
            value={
              bag.plan &&
              `Rest +${bag.plan.rest.from} to +${bag.plan.rest.to}, peak +${bag.plan.peak.from} to +${bag.plan.peak.to}`
            }
          />
          <Row label="Water, GH and KH" value={water && `${water.gh} and ${water.kh} ppm as CaCO3`} />
          <Row
            label="Alternative water"
            value={bag.brew.water_alt && `${bag.brew.water_alt.gh} and ${bag.brew.water_alt.kh} ppm as CaCO3`}
          />
          <Row label="Kettle" value={bag.brew.kettle_c === null ? null : `${bag.brew.kettle_c} °C`} />
          <Row label="Grinder" value={bag.brew.grinder} />
          <Row label="Grind" value={bag.brew.grind} />
        </tbody>
      </table>
    </div>
  );
}

function Row(props: { label: string; value: string | null | undefined | false }) {
  return (
    <tr>
      <th>{props.label}</th>
      <td class={props.value ? undefined : 'muted'}>{props.value || 'Not stated'}</td>
    </tr>
  );
}

export const fieldLabels: Record<string, string> = {
  name: 'Coffee',
  country: 'Country',
  region: 'Region',
  farm: 'Farm',
  producer: 'Producer',
  process_printed: 'Process, as printed',
  process_category: 'Process',
  altitude_printed: 'Altitude, as printed',
  altitude_min_m: 'Altitude from',
  altitude_max_m: 'Altitude to',
  decaf: 'Decaf',
  varieties: 'Varieties',
  tasting_notes: "Roaster's notes",
};

/** A difference's value for people: lists as comma-separated text, nothing as "Not stated". */
function shown(value: string | null): string {
  if (value === null) return 'Not stated';
  if (value.startsWith('[')) {
    try {
      const list: unknown = JSON.parse(value);
      if (Array.isArray(list)) return list.join(', ') || 'None';
    } catch {
      // Shown as it is.
    }
  }
  return value;
}

const altitudeBounds = ['altitude_min_m', 'altitude_max_m'];

/** Whether two differences side by side are the two altitude bounds of one bag. */
const isPair = (min: Difference | undefined, max: Difference | undefined) =>
  min?.index === max?.index && min?.field === 'altitude_min_m' && max?.field === 'altitude_max_m';

/** How many rows `rowsOf` makes, without making them. */
const countRows = (differences: Difference[]) =>
  differences.filter((difference, at) => !isPair(differences[at - 1], difference)).length;

/** The differences as the rows to show, a bag's two altitude bounds as one: `at` is a row's place in the whole list. */
function rowsOf(differences: Difference[]): { at: number; label: string; pool: string; yours: string }[] {
  return differences.flatMap((difference, at) => {
    const { field, pool, yours } = difference;
    // The bounds are compared one after the other, so a pair is always side by side.
    if (isPair(differences[at - 1], difference)) return [];
    const max = differences[at + 1];
    if (max !== undefined && isPair(difference, max)) {
      const range = (from: string | null, to: string | null) => `${shown(from)} to ${shown(to)} m`;
      return [{ at, label: 'Altitude range', pool: range(pool, max.pool), yours: range(yours, max.yours) }];
    }
    return [{ at, label: fieldLabels[field] ?? field, pool: shown(pool), yours: shown(yours) }];
  });
}

const factsDiffer = (rows: number) => `${rows === 1 ? '1 fact differs' : `${rows} facts differ`} from the pool coffee`;

function DifferencesNote(props: { differences: Difference[] }) {
  return (
    <div class="callout">
      <strong>{factsDiffer(countRows(props.differences))}</strong>
      <p class="muted small">
        The pool keeps its values. After saving, you can use yours instead, which changes it for every account.
      </p>
    </div>
  );
}

/** The facts that differ, each with a "Use mine" button. The one form carries all it lists, so using one can list the rest. */
export function Differences(props: { bagIds: number[]; differences: Difference[] }) {
  const { differences } = props;
  const splitsPair = isPair(differences[maxListed - 1], differences[maxListed]);
  const listed = differences.slice(0, splitsPair ? maxListed - 1 : maxListed);
  const rows = rowsOf(listed);
  return (
    <form method="post" action="/use-mine" class="card">
      <h2>{factsDiffer(countRows(differences))}</h2>
      <p class="muted small">
        The pool keeps its values. Use yours to change it for every account; the change is logged. Gaps in the pool were
        filled from your paste.
      </p>
      {listed.length < differences.length && (
        <p class="muted small">Only the first {rows.length} are listed. Change the others on each bag's edit page.</p>
      )}
      {listed.map(({ index, field, yours }, n) => (
        <>
          <input type="hidden" name={`bag_${n}`} value={String(props.bagIds[index] ?? 0)} />
          <input type="hidden" name={`field_${n}`} value={field} />
          {yours !== null && <input type="hidden" name={`yours_${n}`} value={yours} />}
        </>
      ))}
      <table class="rows">
        <tbody>
          {rows.map((row) => (
            <tr>
              <th>{row.label}</th>
              <td>
                <strong>Pool: {row.pool}</strong>
                <div class="muted small">Yours: {row.yours}</div>
              </td>
              <td>
                <button class="button secondary" type="submit" name="use" value={String(row.at)}>
                  Use mine
                </button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </form>
  );
}

export function SavedPage(props: { admin: boolean; bagIds: number[]; differences: Difference[] }) {
  return (
    <AppPage title="Saved" section="add" admin={props.admin}>
      <h1>Saved</h1>
      <p>{props.bagIds.length === 1 ? 'Your bag is saved.' : `${props.bagIds.length} bags are saved.`}</p>
      <Differences bagIds={props.bagIds} differences={props.differences} />
      <div class="actions">
        <a class="button" href={props.bagIds.length === 1 ? `/bags/${props.bagIds[0]}` : '/'}>
          {props.bagIds.length === 1 ? 'Open the bag' : 'To the library'}
        </a>
      </div>
    </AppPage>
  );
}
