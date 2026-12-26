// The AI part: a small open-source language model that runs right here in the workflow. It turns
// each title's genres and story into a vector; titles with alike stories get alike vectors.
// No account, no key, no costs, and nothing about the library is sent anywhere.
import { env, pipeline } from '@huggingface/transformers';
import { sameTitle } from './recommend.js';

const MODEL = 'Xenova/all-mpnet-base-v2';
const REVISION = 'e086c5e0b3a57b0ce46dd6d9c0662948860b35f3'; // Pinned, so results stay the same.
const BATCH = 16;

/** What the model reads. The title is left out on purpose: alike names do not mean alike stories. */
export function textOf({ genres = [], overview = '' }) {
  return `${genres.join(', ')}. ${overview.slice(0, 1500)}`;
}

export function createEmbedder({ cacheDir }) {
  let model;
  return async function embed(texts) {
    env.cacheDir = cacheDir;
    model ??= pipeline('feature-extraction', MODEL, { dtype: 'q8', revision: REVISION });
    const extract = await model;
    const vectors = [];
    for (let i = 0; i < texts.length; i += BATCH) {
      const output = await extract(texts.slice(i, i + BATCH), { pooling: 'mean', normalize: true });
      vectors.push(...output.tolist());
    }
    return vectors;
  };
}

const dot = (a, b) => a.reduce((sum, value, index) => sum + value * b[index], 0);
const clamp = (value) => Math.min(1, Math.max(0, value));

function genreOverlap(a = [], b = []) {
  const all = new Set([...a, ...b]);
  return all.size ? a.filter((genre) => b.includes(genre)).length / all.size : 0;
}

/**
 * How alike two titles are, 0-1. The model's raw values run from about 0.15 (unrelated) to 0.7
 * (nearly the same show). Genres keep it honest when two stories merely share a word.
 */
export function likeness(a, b) {
  return 0.7 * clamp((dot(a.vector, b.vector) - 0.15) / 0.55) + 0.3 * genreOverlap(a.genres, b.genres);
}

/**
 * Compares every candidate with every rated title. Where Simkl's viewers also pair the two, that
 * counts for 40%; a pairing only the model sees has to stand out to be used at all.
 */
export async function judge(candidates, seeds, embed) {
  const known = seeds.filter((seed) => seed.details?.overview);
  const described = [
    ...known.map((seed) => ({ genres: seed.details.genres, overview: seed.details.overview })),
    ...candidates,
  ];
  const vectors = await embed(described.map(textOf));
  const seedTexts = known.map((seed, i) => ({ ...seed, genres: seed.details.genres, vector: vectors[i] }));
  return candidates.map((candidate, index) => {
    if (!candidate.overview) return candidate;
    const self = { genres: candidate.genres, vector: vectors[known.length + index] };
    const listed = new Map(candidate.matches.map((m) => [m.seedId, m.similarity]));
    const matches = [];
    for (const seed of seedTexts) {
      if (sameTitle(candidate, seed)) continue;
      const alike = likeness(self, seed);
      const byViewers = listed.get(seed.id);
      if (byViewers !== undefined) matches.push({ seedId: seed.id, similarity: 0.6 * alike + 0.4 * byViewers });
      else if (alike >= 0.5) matches.push({ seedId: seed.id, similarity: 0.8 * alike });
    }
    return { ...candidate, matches };
  });
}
