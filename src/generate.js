// One ranking run for one catalogue: rated titles -> candidates -> AI similarity -> scored list.
import { judge } from './ai.js';
import { collectCandidates, exclusionSet, keysOf, pickSeeds, rank, sameTitle } from './recommend.js';

const POOL = 200;
const SEQUEL_PENALTY = 4; // Off the community rating: a row should offer starting points.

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
async function detailsOf(client, kind, id) {
  try {
    return await client.details(kind, id);
  } catch (error) {
    if (error.status === 404 || error.status === 400) return null;
    throw error;
  }
}

export function isReleased(details, now = new Date()) {
  const date = details.released || details.first_aired;
  if (date) return new Date(date) <= now;
  return Boolean(details.year) && details.year <= now.getFullYear();
}

export function describe(kind, details) {
  const movie = kind === 'movies' || (kind === 'anime' && details.anime_type === 'movie');
  const { ids, relations } = details;
  const ratings = details.ratings ?? {};
  const isSequel = (relations ?? []).some((r) => r.is_direct && r.relation_type === 'prequel');
  const community = ratings.simkl?.rating ?? ratings.imdb?.rating ?? ratings.mal?.rating ?? null;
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
    imdbRating: ratings.imdb?.rating ?? null,
    communityRating: isSequel ? (community ?? 6.5) - SEQUEL_PENALTY : community,
    related: (relations ?? []).map((r) => Number(r.ids?.simkl)).filter(Boolean),
  };
}

/**
 * Returns `{ items, by, seeds, warning }`. `items` holds more than one row needs, so titles
 * watched before the next run can be dropped without leaving gaps.
 */
export async function generate({ client, library, kind, config, embed }) {
  const excluded = exclusionSet(library, config);
  const { liked, disliked } = pickSeeds(library, kind, config.influence);
  if (!liked.length) {
    return { items: [], by: 'none', seeds: 0, warning: 'Nothing rated 6 or higher yet. Rate a few titles on Simkl and this row fills up.' };
  }

  const seeds = [...liked, ...disliked];
  await mapParallel(seeds, async (seed) => { seed.details = await detailsOf(client, kind, seed.id); });

  const seedsById = new Map(seeds.map((seed) => [seed.id, seed]));
  const libraryIds = new Set(library.map((item) => item.id));
  const complete = async (candidate) => {
    const details = await detailsOf(client, kind, candidate.id);
    if (!details?.ids?.imdb || !isReleased(details)) return null; // Nuvio opens titles by IMDb id.
    const full = describe(kind, details);
    // With watched titles allowed, a title must not be suggested for resembling itself.
    full.matches = candidate.matches.filter((match) => !sameTitle(full, seedsById.get(match.seedId)));
    if (keysOf(full).some((key) => excluded.has(key))) return null;
    // A new season of something in the library is not a discovery.
    if (kind === 'anime' && !libraryIds.has(full.id) && full.related.some((id) => libraryIds.has(id))) return null;
    return full;
  };
  let pool = (await mapParallel(rank(collectCandidates(seeds, kind, excluded), seeds, POOL), complete)).filter(Boolean);

  let by = 'ai';
  let warning = null;
  try {
    pool = await judge(pool, seeds, embed);
  } catch (error) {
    by = 'similarity';
    warning = `The AI model could not run (${error.message.split('\n')[0]}). The next daily run tries again.`;
  }

  return {
    by,
    seeds: seeds.length,
    warning,
    items: rank(pool, seeds, config.count * 2).map(({ matches, score, lead, related, communityRating, ...item }) => ({
      ...item,
      because: { title: lead.title, rating: lead.rating },
    })),
  };
}
