import { APP_NAME, APP_VERSION, KINDS, KIND_ORDER } from './config.js';

const API = 'https://api.simkl.com';
const TYPES = { tv: 'shows', movies: 'movies', anime: 'anime' };
const ACTIVITY = { tv: 'tv_shows', movies: 'movies', anime: 'anime' };
const STATUS_BUCKETS = ['watching', 'plantowatch', 'hold', 'completed', 'dropped'];
const DAY = 86_400_000;

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export class SimklError extends Error {
  constructor(message, { status, code } = {}) {
    super(message);
    this.name = 'SimklError';
    this.status = status;
    this.code = code;
  }
}

export class SimklClient {
  /** `token` is `{ access, expiresAt }` from an earlier run, or null. */
  constructor({ clientId, refreshToken, token = null, fetch = globalThis.fetch, pause = 150 }) {
    this.clientId = clientId;
    this.refreshToken = refreshToken;
    this.token = token;
    this.fetch = fetch;
    this.pause = pause;
  }

  url(path, params = {}) {
    const url = new URL(path, API);
    const all = { ...params, client_id: this.clientId, 'app-name': APP_NAME, 'app-version': APP_VERSION };
    for (const [key, value] of Object.entries(all)) url.searchParams.set(key, value);
    return url;
  }

  async request(url, init = {}, attempt = 0) {
    let response;
    try {
      response = await this.fetch(url, {
        ...init,
        headers: { 'User-Agent': `${APP_NAME}/${APP_VERSION}`, ...init.headers },
        signal: AbortSignal.timeout(60_000),
      });
    } catch (error) {
      if (attempt >= 3) throw new SimklError(`Could not reach Simkl: ${error.message}`);
      await wait(this.pause * 10 * 2 ** attempt);
      return this.request(url, init, attempt + 1);
    }
    if (response.ok) return response.json();

    const body = await response.json().catch(() => ({}));
    const retryable = response.status >= 500 || (response.status === 429 && body.error === 'rate_limit');
    if (retryable && attempt < 3) {
      await wait(this.pause * 10 * 2 ** attempt);
      return this.request(url, init, attempt + 1);
    }
    const detail = body.error_description || body.message || body.error || 'unknown error';
    throw new SimklError(`Simkl answered ${response.status}: ${detail}`, { status: response.status, code: body.error });
  }

  async refresh() {
    const data = await this.request(`${API}/oauth2/token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'refresh_token',
        client_id: this.clientId,
        refresh_token: this.refreshToken,
      }).toString(),
    }).catch((error) => {
      if (error.status === 400 || error.status === 401) {
        throw new SimklError('Simkl no longer accepts this connection. Connect Simkl again on the website.', error);
      }
      throw error;
    });
    this.token = { access: data.access_token, expiresAt: Date.now() + data.expires_in * 1000 };
  }

  /** Calls that need the user's token. Sent one at a time: these count against their quota. */
  async user(path, params) {
    if (!this.token || this.token.expiresAt - Date.now() < DAY) await this.refresh();
    await wait(this.pause);
    const call = () => this.request(this.url(path, params), { headers: { Authorization: `Bearer ${this.token.access}` } });
    try {
      return await call();
    } catch (error) {
      if (error.status !== 401) throw error;
      await this.refresh();
      return call();
    }
  }

  /** Public title details. Served from Simkl's CDN; must not carry the user's token. */
  details(kind, id) {
    return this.request(this.url(`/${KINDS[kind].endpoint}/${id}`));
  }

  async search(kind, query) {
    return (await this.user(`/search/${KINDS[kind].search}`, { q: query, limit: 5 })) ?? [];
  }
}

export function toLibraryItem(kind, row) {
  const media = row.show ?? row.movie ?? row.anime;
  if (!media?.ids?.simkl) return null;
  const { imdb, tmdb, tvdb } = media.ids;
  return {
    id: Number(media.ids.simkl),
    kind,
    media: kind === 'movies' || (kind === 'anime' && row.anime_type === 'movie') ? 'movie' : 'series',
    title: media.title,
    year: media.year ?? null,
    status: row.status,
    rating: row.user_rating ?? null,
    ratedAt: row.user_rated_at ?? null,
    ids: { imdb, tmdb, tvdb },
  };
}

/**
 * Brings the stored library up to date the way Simkl asks apps to: one full pull ever, then only
 * what moved in /sync/activities. `previous` is `{ activities, library }` or null.
 */
export async function syncLibrary(client, previous) {
  const activities = await client.user('/sync/activities');
  if (previous && previous.activities.all === activities.all) return { ...previous, changed: false };

  const library = new Map((previous?.library ?? []).map((item) => [item.id, item]));
  const merge = (data, only) => {
    for (const kind of only ?? KIND_ORDER) {
      for (const row of data?.[TYPES[kind]] ?? []) {
        const item = toLibraryItem(kind, row);
        if (item) library.set(item.id, item);
      }
    }
  };

  if (!previous) {
    for (const kind of KIND_ORDER) {
      merge(await client.user(`/sync/all-items/${TYPES[kind]}`, { language: 'en' }), [kind]);
    }
    return { activities, library: [...library.values()], changed: true };
  }

  const before = JSON.stringify(previous.library);
  const since = { date_from: previous.activities.all, language: 'en' };
  const moved = (kind, bucket) =>
    activities[ACTIVITY[kind]]?.[bucket] !== previous.activities[ACTIVITY[kind]]?.[bucket];

  if (KIND_ORDER.some((kind) => STATUS_BUCKETS.some((bucket) => moved(kind, bucket)))) {
    merge(await client.user('/sync/all-items', since));
  }
  for (const kind of KIND_ORDER) {
    if (moved(kind, 'rated_at')) merge(await client.user(`/sync/ratings/${TYPES[kind]}`, since), [kind]);
  }
  if (KIND_ORDER.some((kind) => moved(kind, 'removed_from_list'))) {
    const data = await client.user('/sync/all-items', { extended: 'simkl_ids_only' });
    const current = new Set();
    for (const kind of KIND_ORDER) {
      for (const row of data?.[TYPES[kind]] ?? []) {
        const id = (row.show ?? row.movie ?? row.anime)?.ids?.simkl;
        if (id) current.add(Number(id));
      }
    }
    for (const id of library.keys()) if (!current.has(id)) library.delete(id);
  }

  const items = [...library.values()];
  return { activities, library: items, changed: JSON.stringify(items) !== before };
}
