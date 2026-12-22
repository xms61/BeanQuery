/** One roaster as every.coffee/roasters lists it. Names and slugs only, never websites or coffees. */
export interface RoasterListing {
  slug: string;
  name: string;
  /** Other spellings the same page links this slug with, such as "Sey Coffee" in the footer for "Sey". */
  otherNames: string[];
}

// Each part of a match stops early: the tag at the next < or >, the link text at the next link (links don't nest) or
// after 1,000 characters. The tag is matched whole before its href is looked for, so an upload full of tags or links
// that never close is still read in linear time.
const link = /<a\b([^<>]*)>((?:[^<]|<(?!\/a\s*>|a\b)){0,1000}?)<\/a\s*>/gi;
// Relative or full every.coffee links, in either quote and any case, as a browser may save them.
const roasterHref = /\bhref\s*=\s*(["'])(?:https?:\/\/(?:www\.)?every\.coffee)?\/roaster\/([a-z0-9-]+)\1/i;

/**
 * Reads every `/roaster/<slug>` link on a saved or fetched copy of every.coffee/roasters. A slug can be linked
 * twice, from the A to Z list and again from the footer; the A to Z entry comes first and gives the name.
 */
export function parseRoasterList(html: string): RoasterListing[] {
  const namesBySlug = new Map<string, Set<string>>();
  for (const [, attributes, inner] of html.matchAll(link)) {
    const slug = roasterHref.exec(attributes ?? '')?.[2]?.toLowerCase();
    if (slug === undefined) continue;
    const name = textOf(inner ?? '');
    if (name === '') continue;
    const names = namesBySlug.get(slug) ?? new Set();
    namesBySlug.set(slug, names.add(name));
  }

  if (namesBySlug.size === 0) {
    throw new Error(
      'Found no roaster links on the page. every.coffee may have changed its markup, or served a challenge page ' +
        'instead of the list. Open the file in a browser to check, and fix parseRoasterList if the markup changed.',
    );
  }

  return [...namesBySlug].map(([slug, names]) => {
    const [name = '', ...otherNames] = names;
    return { slug, name, otherNames };
  });
}

function textOf(innerHtml: string): string {
  // A tag that never closes runs to the end, so the rest is read once and not again from each <.
  return decodeEntities(innerHtml.replace(/<[^>]*(?:>|$)/g, ''))
    .replace(/\s+/g, ' ')
    .trim();
}

const namedEntities: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };

function decodeEntities(text: string): string {
  return text.replace(/&(#x[0-9a-f]+|#[0-9]+|[a-z]+);/gi, (entity, body: string) => {
    if (!body.startsWith('#')) return namedEntities[body.toLowerCase()] ?? entity;
    const hex = body[1] === 'x' || body[1] === 'X';
    const codePoint = Number.parseInt(body.slice(hex ? 2 : 1), hex ? 16 : 10);
    // An uploaded file is untrusted: an out-of-range number stays as written instead of throwing.
    return codePoint <= 0x10ffff ? String.fromCodePoint(codePoint) : entity;
  });
}
