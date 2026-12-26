// Turns rankings into the static files Nuvio (or any Stremio-compatible app) reads.
import { KINDS, KIND_ORDER } from './config.js';

const IMAGES = 'https://wsrv.nl/?url=https://simkl.in';
const image = (folder, path, size) => (path ? `${IMAGES}/${folder}/${path}${size}.webp&q=90` : undefined);

export function simklUrl({ kind, id, slug }) {
  return `https://simkl.com/${KINDS[kind].endpoint}/${id}/${slug ?? ''}`;
}

export function toMeta(item) {
  const because = item.because ? `Because you rated ${item.because.title} ${item.because.rating}/10` : null;
  const intro = [because, item.reason].filter(Boolean).join(': ');
  return {
    id: item.ids.imdb,
    type: item.media,
    name: item.title,
    poster: image('posters', item.poster, '_m'),
    posterShape: 'poster',
    background: image('fanart', item.fanart, '_medium'),
    description: [intro, item.overview].filter(Boolean).join('\n\n'),
    releaseInfo: item.year ? String(item.year) : undefined,
    imdbRating: item.imdbRating ? item.imdbRating.toFixed(1) : undefined,
    genres: item.genres ?? [],
    // Extra fields for the website's preview; add-on clients ignore them.
    because: item.because,
    reason: item.reason,
    simklUrl: simklUrl(item),
  };
}

export function buildManifest({ config, siteUrl, owner }) {
  return {
    id: `community.simkl-ai-recs.${owner.toLowerCase()}`,
    version: '1.0.0',
    name: 'AI Recommendations for Simkl',
    description: 'TV shows, movies and anime picked from your own Simkl ratings. Movie, TV and anime data from Simkl.',
    logo: `${siteUrl}/icon.png`,
    resources: ['catalog'],
    types: ['series', 'movie'],
    idPrefixes: ['tt'],
    catalogs: KIND_ORDER.filter((kind) => config.catalogs[kind]).map((kind) => ({
      type: KINDS[kind].type,
      id: KINDS[kind].catalogId,
      name: KINDS[kind].name,
    })),
    behaviorHints: { configurable: true, configurationRequired: false },
  };
}

export const catalogPath = (kind) => `catalog/${KINDS[kind].type}/${KINDS[kind].catalogId}.json`;
