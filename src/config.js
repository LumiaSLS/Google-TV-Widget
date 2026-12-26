// Settings shared by the website (which writes them) and the build (which reads them).
import { ratingWeight } from './weights.js';

export { ratingWeight };

export const APP_NAME = 'simkl-ai-recs';
export const APP_VERSION = '1.0';

// Repository variable and secrets that hold the configuration.
export const CONFIG_VARIABLE = 'REC_CONFIG';
export const SECRET_SIMKL = 'SIMKL_REFRESH_TOKEN';
export const SECRET_ANTHROPIC = 'ANTHROPIC_API_KEY';
export const WORKFLOW_FILE = 'update.yml';

// `type` is the Stremio/Nuvio content type of the catalogue itself. Anime films inside the
// anime catalogue still carry their own "movie" type.
export const KINDS = {
  tv: { catalogId: 'ai-tv', type: 'series', name: 'AI Recommended TV Shows', endpoint: 'tv', search: 'tv', noun: 'TV shows' },
  movies: { catalogId: 'ai-movies', type: 'movie', name: 'AI Recommended Movies', endpoint: 'movies', search: 'movie', noun: 'movies' },
  anime: { catalogId: 'ai-anime', type: 'series', name: 'AI Recommended Anime', endpoint: 'anime', search: 'anime', noun: 'anime' },
};
export const KIND_ORDER = ['tv', 'movies', 'anime'];
export const MODEL_TIERS = ['opus', 'sonnet', 'haiku'];

export const DEFAULTS = {
  simklClientId: '',
  catalogs: { tv: true, movies: true, anime: true },
  count: 30,
  influence: 2,
  excludePlanned: true,
  refreshDays: 7,
  modelTier: 'opus',
};

const clamp = (value, min, max, fallback) => {
  const n = Number(value);
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback;
};

export function normalizeConfig(input) {
  const raw = input && typeof input === 'object' ? input : {};
  const catalogs = {};
  for (const kind of KIND_ORDER) {
    catalogs[kind] = typeof raw.catalogs?.[kind] === 'boolean' ? raw.catalogs[kind] : DEFAULTS.catalogs[kind];
  }
  return {
    simklClientId: typeof raw.simklClientId === 'string' ? raw.simklClientId.trim() : '',
    catalogs,
    count: Math.round(clamp(raw.count, 10, 60, DEFAULTS.count)),
    influence: clamp(raw.influence, 1, 4, DEFAULTS.influence),
    excludePlanned: typeof raw.excludePlanned === 'boolean' ? raw.excludePlanned : DEFAULTS.excludePlanned,
    refreshDays: Math.round(clamp(raw.refreshDays, 1, 60, DEFAULTS.refreshDays)),
    modelTier: MODEL_TIERS.includes(raw.modelTier) ? raw.modelTier : DEFAULTS.modelTier,
  };
}

export function parseConfig(text) {
  if (!text?.trim()) return normalizeConfig({});
  try {
    return normalizeConfig(JSON.parse(text));
  } catch {
    throw new Error(`The ${CONFIG_VARIABLE} repository variable is not valid JSON. Save the settings again on the website.`);
  }
}
