import assert from 'node:assert/strict';
import { test } from 'node:test';
import { likeness } from '../src/ai.js';
import { siteData, update } from '../src/build.js';
import { normalizeConfig } from '../src/config.js';
import { SimklClient } from '../src/simkl.js';
import { activities, fakeFetch, near, row, series, TOKEN_ROUTE } from './helpers.js';

const DAY = 86_400_000;
const loved = series(1, 'Loved');
const liked = series(2, 'Liked');
const [c10, c11, c12, c13] = [10, 11, 12, 13].map((id) => series(id, `Candidate ${id}`));
const future = series(14, 'Not out yet', { first_aired: '2999-01-01' });
const noImdb = series(15, 'No IMDb', { ids: { simkl: 15, slug: 'x' } });
loved.users_recommendations = [c10, c11, future, noImdb].map((d) => near(d));
liked.users_recommendations = [c12, c13].map((d) => near(d));

const config = normalizeConfig({ simklClientId: 'cid', catalogs: { tv: true, movies: true, anime: false }, count: 10 });
const routes = (shows, stamp = 't1', moved = {}) => ({
  ...TOKEN_ROUTE,
  'GET /sync/activities': activities(stamp, moved),
  'GET /sync/all-items/shows': { shows }, 'GET /sync/all-items/movies': {}, 'GET /sync/all-items/anime': {},
  'GET /sync/all-items': { shows }, 'GET /sync/ratings/shows': { shows },
  ...Object.fromEntries([loved, liked, c10, c11, c12, c13, future, noImdb].map((d) => [`GET /tv/${d.ids.simkl}`, d])),
});
const library = [row(loved, { rating: 10 }), row(liked, { rating: 7 })];
const run = async (options) => {
  const fake = fakeFetch(options.routes ?? routes(library));
  const client = new SimklClient({ clientId: 'cid', refreshToken: 'rt', token: options.state?.token, fetch: fake.fetch, pause: 0 });
  const state = await update({ config, embed: broken, state: null, client, log() {}, ...options });
  return { state, calls: fake.calls, files: siteData({ config: options.config ?? config, state, configured: true, siteUrl: 'https://o.github.io/r', owner: 'O' }) };
};
const tv = (files) => files['catalog/series/ai-tv.json'].metas;

const broken = async () => { throw new Error('offline'); };
/** A model that knows which stories are alike: titles in the same group get the same vector. */
const embedder = (groups) => async (texts) => texts.map((text) => {
  const group = groups.findIndex((titles) => titles.some((title) => text.endsWith(`About ${title}`)));
  return Array.from({ length: 8 }, (_, i) => (i === (group < 0 ? 7 : group) ? 1 : 0));
});

test('a working add-on, ordered by the rating of the related title', async () => {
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

test('the AI model reorders by story, still weighted by the ratings', async () => {
  const { files, state } = await run({ embed: embedder([['Loved', 'Candidate 11', 'Candidate 13'], ['Liked', 'Candidate 12']]) });
  // 11 tells the story of the 10. 13 was only listed next to the 7, but the model links it to the 10.
  assert.deepEqual(tv(files).map((m) => m.id), ['tt11', 'tt13', 'tt10', 'tt12']);
  assert.deepEqual(tv(files)[1].because, { title: 'Loved', rating: 10 });
  assert.equal(state.rankings.tv.by, 'ai');
  assert.equal(state.rankings.tv.warning, null);
});

test('likeness: same story beats same genre beats neither', () => {
  const [a, b] = [[1, 0], [0, 1]];
  const title = (vector, genres) => ({ vector, genres });
  const same = likeness(title(a, ['Drama']), title(a, ['Drama']));
  const story = likeness(title(a, ['Drama']), title(a, ['Comedy']));
  const genre = likeness(title(a, ['Drama']), title(b, ['Drama']));
  assert.ok(same === 1 && same > story && story > genre && genre > 0);
  assert.equal(likeness(title(a, ['Drama']), title(b, ['Comedy'])), 0);
});

test('watched titles leave the list at once, but new picks wait for the refresh interval', async () => {
  const start = Date.now();
  const embed = embedder([]);
  const weekly = { ...config, refreshDays: 7 };
  const first = await run({ now: start, embed, config: weekly });
  const after = [...library, row(c10, { rating: 9 })];
  const options = { embed, config: weekly, state: first.state, routes: routes(after, 't2', { 'tv_shows.completed': 't2', 'tv_shows.rated_at': 't2' }) };
  const nextDay = await run({ ...options, now: start + DAY });
  assert.deepEqual(tv(nextDay.files).map((m) => m.id), ['tt11', 'tt12', 'tt13']);
  assert.equal(nextDay.state.rankings.tv.at, start);
  assert.ok(!nextDay.calls.some((c) => c.name.startsWith('GET /tv/')));
  const nextWeek = await run({ ...options, now: start + 7 * DAY });
  assert.equal(nextWeek.state.rankings.tv.at, start + 7 * DAY);
});

test('when the model fails, the last good list stays; without one, viewer lists take over', async () => {
  const first = await run({ embed: embedder([['Liked', 'Candidate 13']]) });
  const kept = await run({ state: first.state, force: true });
  assert.equal(kept.state.rankings.tv.by, 'ai');
  assert.deepEqual(tv(kept.files), tv(first.files));
  assert.ok(kept.files['status.json'].catalogs[0].warning);
  const retried = await run({ state: kept.state, embed: embedder([]) });
  assert.equal(retried.state.rankings.tv.warning, null);
  const fresh = await run({});
  assert.equal(fresh.state.rankings.tv.by, 'similarity');
  assert.equal(tv(fresh.files).length, 4);
});

test('the watched switch: on by default, and a watched title never recommends itself', async () => {
  const embed = embedder([['Loved', 'Liked', 'Candidate 10']]);
  const seen = routes([...library, row(c10)]); // Watched, not rated.
  // Loved and Liked list each other, so both can come back once watched titles are allowed.
  seen['GET /tv/1'] = { ...loved, users_recommendations: [...loved.users_recommendations, near(liked), near(loved)] };
  seen['GET /tv/2'] = { ...liked, users_recommendations: [...liked.users_recommendations, near(loved)] };
  const on = await run({ embed, routes: seen });
  assert.equal(config.excludeWatched, true);
  assert.deepEqual(tv(on.files).map((m) => m.id).sort(), ['tt11', 'tt12', 'tt13']);

  const allowed = { ...config, excludeWatched: false };
  for (const model of [embed, broken]) {
    const off = await run({ embed: model, routes: seen, config: allowed });
    const metas = tv(off.files);
    assert.deepEqual(metas.map((m) => m.id).sort(), ['tt1', 'tt10', 'tt11', 'tt12', 'tt13', 'tt2']);
    for (const meta of metas) assert.notEqual(meta.because.title, meta.name);
  }
  // Switching it takes effect on the next run, without waiting for a new rating.
  const switched = await run({ embed, routes: seen, state: on.state, config: allowed });
  assert.ok(tv(switched.files).some((m) => m.id === 'tt10'));
});

test('lists made by an older version of the ranking are made again on the next run', async () => {
  const embed = embedder([]);
  const first = await run({ embed });
  const same = await run({ embed, state: first.state });
  assert.equal(same.calls.filter((c) => c.name.startsWith('GET /tv/')).length, 0);
  const old = structuredClone(first.state);
  old.rankings.tv.settings = 'made before the version was part of this';
  const again = await run({ embed, state: old });
  assert.equal(again.state.rankings.tv.settings, first.state.rankings.tv.settings);
  assert.ok(again.calls.some((c) => c.name.startsWith('GET /tv/')));
});
