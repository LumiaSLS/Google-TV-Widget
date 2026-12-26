// One ranking run for one catalogue: seeds -> candidates -> (Claude) -> scored list.
import { collectCandidates, exclusionSet, keysOf, pickSeeds, rank } from './recommend.js';

const POOL_FOR_AI = 80;
const MAX_LOOKUPS = 25;

async function mapParallel(items, worker, size = 6) {
  const results = new Array(items.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(size, items.length) }, async () => {
      while (next < items.length) {
        const index = next++;
        results[index] = await worker(items[index]);
      }
    }),
  );
  return results;
}

/** One missing page must not sink a run, but Simkl being down should. */
function tolerantDetails(client) {
  const cache = new Map();
  return (kind, id) => {
    if (!cache.has(id)) {
      cache.set(id, client.details(kind, id).catch((error) => {
        if (error.status === 404 || error.status === 400) return null;
        throw error;
      }));
    }
    return cache.get(id);
  };
}

export function isReleased(details, now = new Date()) {
  const date = details.released || details.first_aired;
  if (date) return new Date(date) <= now;
  return Boolean(details.year) && details.year <= now.getFullYear();
}

export function describe(kind, details) {
  const movie = kind === 'movies' || (kind === 'anime' && details.anime_type === 'movie');
  const { ratings = {}, ids } = details;
  return {
    id: Number(ids.simkl),
    kind,
    media: movie ? 'movie' : 'series',
    title: details.en_title || details.title,
    year: details.year ?? null,
    slug: ids.slug,
    ids: { imdb: ids.imdb, tmdb: ids.tmdb, tvdb: ids.tvdb },
    genres: details.genres ?? [],
    overview: details.overview ?? '',
    poster: details.poster,
    fanart: details.fanart,
    imdbRating: ratings?.imdb?.rating ?? null,
    communityRating: ratings?.simkl?.rating ?? ratings?.imdb?.rating ?? ratings?.mal?.rating ?? null,
    related: (details.relations ?? []).map((r) => Number(r.ids?.simkl)).filter(Boolean),
    isSequel: (details.relations ?? []).some((r) => r.is_direct && r.relation_type === 'prequel'),
  };
}

const plain = (text) => text.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');

export function matchSearch(results, { title, year }) {
  const wanted = plain(title);
  const near = (r) => !year || !r.year || Math.abs(r.year - year) <= 1;
  const names = (r) => [r.title, r.title_en, r.title_romaji].filter(Boolean).map(plain);
  return results.find((r) => near(r) && names(r).includes(wanted)) ?? null;
}

/**
 * Returns `{ items, by, seeds, warning }`. `items` holds more than one row needs, so titles
 * watched before the next run can be dropped without leaving gaps.
 */
export async function generate({ client, library, kind, config, recommend, explain = (e) => e.message }) {
  const excluded = exclusionSet(library, config);
  const { liked, disliked } = pickSeeds(library, kind, config.influence);
  if (!liked.length) {
    return { items: [], by: 'none', seeds: 0, warning: 'Nothing rated 6 or higher yet. Rate a few titles on Simkl and this row fills up.' };
  }

  const details = tolerantDetails(client);
  const seeds = [...liked, ...disliked];
  await mapParallel(seeds, async (seed) => { seed.details = await details(kind, seed.id); });

  const libraryIds = new Set(library.map((item) => item.id));
  const enrich = async (candidate) => {
    const data = await details(kind, candidate.id);
    if (!data?.ids?.imdb) return null; // Nuvio needs an IMDb id to open a title.
    if (!isReleased(data)) return null;
    const full = { ...describe(kind, data), matches: candidate.matches, reason: candidate.reason };
    if (keysOf(full).some((key) => excluded.has(key))) return null;
    if (kind === 'anime' && full.related.some((id) => libraryIds.has(id))) return null;
    if (full.isSequel) full.communityRating = (full.communityRating ?? 6.5) - 4;
    return full;
  };

  const target = Math.ceil(config.count * 1.5);
  const roughly = rank(collectCandidates(seeds, kind, excluded), seeds, Math.max(POOL_FOR_AI, target) + 20);
  const pool = (await mapParallel(roughly, enrich)).filter(Boolean);
  const listed = rank(pool, seeds, Math.max(POOL_FOR_AI, target));

  let items = listed;
  let by = 'similarity';
  let warning = null;
  if (recommend) {
    try {
      // Capped to keep the request small; anything it misses is still filtered out afterwards.
      const seen = library
        .filter((item) => item.kind === kind && (config.excludePlanned || item.status !== 'plantowatch'))
        .slice(-1000)
        .map((item) => item.title);
      const picks = await recommend({ kind, liked, disliked, candidates: listed.slice(0, POOL_FOR_AI), seen, count: target });
      const known = new Map(listed.map((item) => [item.id, item]));
      let lookups = 0;
      const resolved = [];
      for (const pick of picks) {
        const own = known.get(pick.id);
        if (own) {
          resolved.push({ ...own, matches: pick.matches, reason: pick.reason });
        } else if (lookups < MAX_LOOKUPS) {
          lookups += 1;
          const hit = matchSearch(await client.search(kind, pick.title), pick);
          const full = hit && (await enrich({ id: Number(hit.ids.simkl_id ?? hit.ids.simkl), matches: pick.matches, reason: pick.reason }));
          if (full) resolved.push(full);
        }
      }
      const chosen = rank(resolved, seeds, target);
      if (!chosen.length) throw new Error('Claude suggested nothing that could be matched on Simkl.');
      const taken = new Set(chosen.flatMap(keysOf));
      items = [...chosen, ...listed.filter((item) => !keysOf(item).some((key) => taken.has(key)))];
      by = 'ai';
    } catch (error) {
      warning = explain(error);
    }
  }

  return {
    by,
    seeds: liked.length + disliked.length,
    warning,
    items: items.slice(0, target + 15).map(({ matches, score, lead, related, isSequel, communityRating, ...item }) => ({
      ...item,
      because: { title: lead.title, rating: lead.rating },
    })),
  };
}
