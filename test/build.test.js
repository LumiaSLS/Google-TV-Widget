import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createAi } from '../src/ai.js';
import { siteData, update } from '../src/build.js';
import { normalizeConfig } from '../src/config.js';
import { matchSearch } from '../src/generate.js';
import { SimklClient } from '../src/simkl.js';
import { activities, fakeFetch, near, row, series, TOKEN_ROUTE } from './helpers.js';

const DAY = 86_400_000;
const loved = series(1, 'Loved');
const liked = series(2, 'Liked');
const [c10, c11, c12, c13] = [10, 11, 12, 13].map((id) => series(id, `Candidate ${id}`));
const future = series(14, 'Not out yet', { first_aired: '2999-01-01' });
const noImdb = series(15, 'No IMDb', { ids: { simkl: 15, slug: 'x' } });
const extra = series(50, 'Hidden Gem', { year: 2019 });
loved.users_recommendations = [c10, c11, future, noImdb].map((d) => near(d));
liked.users_recommendations = [c12, c13].map((d) => near(d));

const config = normalizeConfig({ simklClientId: 'cid', catalogs: { tv: true, movies: true, anime: false }, count: 10 });
const routes = (shows, stamp = 't1', moved = {}) => ({
  ...TOKEN_ROUTE,
  'GET /sync/activities': activities(stamp, moved),
  'GET /sync/all-items/shows': { shows }, 'GET /sync/all-items/movies': {}, 'GET /sync/all-items/anime': {},
  'GET /sync/all-items': { shows }, 'GET /sync/ratings/shows': { shows },
  ...Object.fromEntries([loved, liked, c10, c11, c12, c13, future, noImdb, extra].map((d) => [`GET /tv/${d.ids.simkl}`, d])),
  'GET /search/tv': [{ title: 'Hidden Gem', year: 2019, ids: { simkl_id: 50 } }],
});
const library = [row(loved, { rating: 10 }), row(liked, { rating: 7 })];
const run = async (options) => {
  const fake = fakeFetch(options.routes ?? routes(library));
  const client = new SimklClient({ clientId: 'cid', refreshToken: 'rt', token: options.state?.token, fetch: fake.fetch, pause: 0 });
  const state = await update({ config, secrets: {}, state: null, client, log() {}, ...options });
  return { state, calls: fake.calls, files: siteData({ config: options.config ?? config, state, configured: true, siteUrl: 'https://o.github.io/r', owner: 'O' }) };
};
const tv = (files) => files['catalog/series/ai-tv.json'].metas;

/** Stands in for the Claude client; answers with fixed picks and keeps the request. */
const fakeClaude = (picks, stop = 'end_turn') => {
  const requests = [];
  return {
    requests,
    models: { async* list() { yield { id: 'claude-haiku-9' }; yield { id: 'claude-opus-9-1' }; yield { id: 'claude-opus-9' }; } },
    beta: { messages: { stream(request) { requests.push(request); return { finalMessage: async () => ({ stop_reason: stop, parsed_output: stop === 'end_turn' ? { picks } : null }) }; } } },
  };
};

test('without Claude: a working add-on, ordered by the rating of the related title', async () => {
  const { files } = await run({});
  assert.deepEqual(tv(files).map((m) => m.id), ['tt10', 'tt11', 'tt12', 'tt13']);
  const [first] = tv(files);
  assert.equal(first.type, 'series');
  assert.match(first.description, /^Because you rated Loved 10\/10/);
  assert.match(first.poster, /^https:\/\/wsrv\.nl\/\?url=https:\/\/simkl\.in\/posters\/p\/10_m\.webp/);
  assert.equal(first.simklUrl, 'https://simkl.com/tv/10/s-10');
  assert.equal(typeof first.imdbRating, 'string');

  const manifest = files['manifest.json'];
  assert.deepEqual(manifest.catalogs.map((c) => c.name), ['AI Recommended TV Shows', 'AI Recommended Movies']);
  for (const catalog of manifest.catalogs) assert.ok(files[`catalog/${catalog.type}/${catalog.id}.json`]);
  assert.match(files['status.json'].catalogs[1].warning, /Nothing rated 6 or higher/);
});

test('with Claude: its similarities are weighted by the ratings, and its own finds are looked up', async () => {
  const claude = fakeClaude([
    { candidate_id: 12, title: 'x', year: null, matches: [{ seed: 1, similarity: 100 }], reason: 'Near the 7' },
    { candidate_id: null, title: 'Hidden Gem', year: 2020, matches: [{ seed: 0, similarity: 80 }], reason: 'Near the 10' },
    { candidate_id: 11, title: 'x', year: null, matches: [{ seed: 77, similarity: 90 }], reason: 'Unknown seed' },
  ]);
  const { files, state } = await run({ secrets: { anthropic: 'k' }, recommend: createAi({ tier: 'opus', client: claude }) });
  assert.deepEqual(tv(files).map((m) => m.id).slice(0, 2), ['tt50', 'tt12']);
  assert.match(tv(files)[0].description, /^Because you rated Loved 10\/10: Near the 10/);
  assert.equal(state.rankings.tv.by, 'ai');
  assert.equal(claude.requests[0].model, 'claude-opus-9-1');
  assert.match(claude.requests[0].messages[0].content, /"rating":10/);
});

test('watched titles leave the list at once, but new picks wait for the refresh interval', async () => {
  const start = Date.now();
  const first = await run({ now: start });
  const after = [...library, row(c10, { rating: 9 })];
  const options = { state: first.state, routes: routes(after, 't2', { 'tv_shows.completed': 't2', 'tv_shows.rated_at': 't2' }) };
  const nextDay = await run({ ...options, now: start + DAY });
  assert.deepEqual(tv(nextDay.files).map((m) => m.id), ['tt11', 'tt12', 'tt13']);
  assert.equal(nextDay.state.rankings.tv.at, start);
  assert.ok(!nextDay.calls.some((c) => c.name.startsWith('GET /tv/')));
  const nextWeek = await run({ ...options, now: start + 7 * DAY });
  assert.equal(nextWeek.state.rankings.tv.at, start + 7 * DAY);
});

test('when Claude fails, the last good list stays; without one, similarity takes over', async () => {
  const good = createAi({ tier: 'opus', client: fakeClaude([{ candidate_id: 12, title: 'x', year: null, matches: [{ seed: 1, similarity: 90 }], reason: 'r' }]) });
  const bad = createAi({ tier: 'opus', client: fakeClaude([], 'refusal') });
  const secrets = { anthropic: 'k' };
  const first = await run({ secrets, recommend: good });
  const kept = await run({ secrets, recommend: bad, state: first.state, force: true });
  assert.equal(kept.state.rankings.tv.by, 'ai');
  assert.deepEqual(tv(kept.files), tv(first.files));
  assert.ok(kept.files['status.json'].catalogs[0].warning);
  const fresh = await run({ secrets, recommend: bad });
  assert.equal(fresh.state.rankings.tv.by, 'similarity');
  assert.equal(tv(fresh.files).length, 4);
});

test('search results must match by title and year', () => {
  const results = [{ title: 'Dark Matter', year: 2015 }, { title: 'Dark', year: 1999 }, { title: 'Dárk!', year: 2017 }];
  assert.equal(matchSearch(results, { title: 'Dark', year: 2018 }), results[2]);
  assert.equal(matchSearch(results, { title: 'Darkest', year: 2018 }), null);
});
