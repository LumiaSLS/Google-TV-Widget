// The ranking. Everything here is plain arithmetic on ratings and similarities, so what a rating
// of 10 is worth never depends on the mood of a language model.
import { ratingWeight, recencyWeight } from './weights.js';

export const MAX_SEEDS = 60;
const MAX_DISLIKES = 20;

/** Identity keys used to recognise the same title across Simkl's catalogues and seasons. */
export function keysOf({ id, media, ids = {} }) {
  const keys = [`simkl:${id}`];
  if (ids.imdb) keys.push(`imdb:${ids.imdb}`);
  if (ids.tmdb) keys.push(`tmdb:${media}:${ids.tmdb}`);
  if (ids.tvdb) keys.push(`tvdb:${media}:${ids.tvdb}`);
  return keys;
}

export function sameTitle(a, b) {
  const keys = keysOf(b);
  return keysOf(a).some((key) => keys.includes(key));
}

/**
 * What must not be suggested. The settings can let finished and planned titles back in. Titles
 * that are being watched, on hold, dropped or rated 5 or lower stay out whatever the settings.
 */
function isLeftOut({ status, rating }, { excludeWatched, excludePlanned }) {
  if (rating && rating <= 5) return true;
  if (status === 'completed' || (status === 'plantowatch' && rating)) return excludeWatched;
  if (status === 'plantowatch') return excludePlanned;
  return true;
}

export function exclusionSet(library, config) {
  const keys = new Set();
  for (const item of library) {
    if (!isLeftOut(item, config)) continue;
    for (const key of keysOf(item)) keys.add(key);
  }
  return keys;
}

/** The titles recommendations are built from: highest rated first, most recently rated on ties. */
export function pickSeeds(library, kind, influence) {
  const rated = library
    .filter((item) => item.kind === kind && item.rating)
    .map((item) => ({ ...item, weight: ratingWeight(item.rating, influence) }));
  const recent = (a, b) => (b.ratedAt ?? '').localeCompare(a.ratedAt ?? '');
  return {
    liked: rated.filter((s) => s.weight > 0).sort((a, b) => b.weight - a.weight || recent(a, b)).slice(0, MAX_SEEDS),
    disliked: rated.filter((s) => s.weight < 0).sort((a, b) => a.weight - b.weight || recent(a, b)).slice(0, MAX_DISLIKES),
  };
}

const kindOfNeighbour = (type) => ({ movie: 'movies', movies: 'movies', tv: 'tv', show: 'tv', anime: 'anime' })[type];

/** Similarity (0-1) of the titles Simkl lists next to a seed: earlier in a list means closer. */
export function neighbours(details, kind) {
  const found = new Map();
  const add = (list, top, spread) => {
    const items = (list ?? []).filter((n) => n.ids?.simkl && kindOfNeighbour(n.type) === kind);
    items.forEach((item, index) => {
      const similarity = top - spread * (index / Math.max(items.length, 1));
      const earlier = found.get(item.ids.simkl);
      // Listed by both viewers and Simkl's own matching: a little closer than either alone.
      found.set(item.ids.simkl, { item, similarity: earlier ? Math.min(1, Math.max(earlier.similarity, similarity) + 0.1) : similarity });
    });
  };
  add(details.users_recommendations, 0.85, 0.45);
  add(details.similar, 0.75, 0.4);
  return [...found.values()];
}

/** `seeds` are liked and disliked seeds with their `details` attached. */
export function collectCandidates(seeds, kind, excluded) {
  const candidates = new Map();
  for (const seed of seeds) {
    if (!seed.details) continue;
    for (const { item, similarity } of neighbours(seed.details, kind)) {
      const media = kind === 'movies' || item.anime_type === 'movie' ? 'movie' : 'series';
      const candidate = candidates.get(item.ids.simkl) ?? {
        id: Number(item.ids.simkl), kind, media, title: item.en_title || item.title, year: item.year ?? null, ids: item.ids, matches: [],
      };
      if (keysOf(candidate).some((key) => excluded.has(key))) continue;
      candidate.matches.push({ seedId: seed.id, similarity });
      candidates.set(candidate.id, candidate);
    }
  }
  return [...candidates.values()].filter((c) => c.matches.some((m) => seeds.find((s) => s.id === m.seedId).weight > 0));
}

/**
 * Score = rating weight x similarity, best match first and every further match counting half of
 * the one before. One title very close to a 10 therefore beats one vaguely close to many 7s.
 * The community rating and the release year then scale the result.
 */
export function scoreCandidate(candidate, seedsById) {
  const parts = candidate.matches
    .filter((m) => seedsById.has(m.seedId))
    .map((m) => ({ seed: seedsById.get(m.seedId), value: seedsById.get(m.seedId).weight * m.similarity }));
  const halving = (values) => values.reduce((sum, value, index) => sum + value / 2 ** index, 0);
  const liked = parts.filter((p) => p.value > 0).sort((a, b) => b.value - a.value);
  const disliked = parts.filter((p) => p.value < 0).sort((a, b) => a.value - b.value);
  const quality = 0.75 + 0.25 * ((candidate.communityRating ?? 6.5) / 10);
  const score = halving(liked.map((p) => p.value)) + halving(disliked.map((p) => p.value));
  return { score: score * (score > 0 ? quality * recencyWeight(candidate.year) : 1), lead: liked[0]?.seed ?? null };
}

/**
 * Orders candidates by score. Each time one seed leads a pick, its next pick counts a bit less,
 * so a single favourite cannot fill the whole row. Repeated titles are dropped.
 */
export function rank(candidates, seeds, limit) {
  const seedsById = new Map(seeds.map((seed) => [seed.id, seed]));
  const pool = candidates
    .map((candidate) => ({ ...candidate, ...scoreCandidate(candidate, seedsById) }))
    .filter((candidate) => candidate.score > 0 && candidate.lead);
  const used = new Map();
  const taken = new Set();
  const result = [];
  while (pool.length && result.length < limit) {
    let best = 0;
    let bestScore = -Infinity;
    pool.forEach((candidate, index) => {
      const score = candidate.score * 0.88 ** (used.get(candidate.lead.id) ?? 0);
      if (score > bestScore) [best, bestScore] = [index, score];
    });
    const [pick] = pool.splice(best, 1);
    const keys = keysOf(pick);
    if (keys.some((key) => taken.has(key))) continue;
    keys.forEach((key) => taken.add(key));
    used.set(pick.lead.id, (used.get(pick.lead.id) ?? 0) + 1);
    result.push(pick);
  }
  return result;
}
