import assert from 'node:assert/strict';
import { test } from 'node:test';
import { SimklClient, syncLibrary } from '../src/simkl.js';
import { decryptState, encryptState } from '../src/state.js';
import { activities, fakeFetch, row, series, TOKEN_ROUTE } from './helpers.js';

const make = (routes, token = null) => {
  const fake = fakeFetch({ ...TOKEN_ROUTE, ...routes });
  return { ...fake, client: new SimklClient({ clientId: 'cid', refreshToken: 'rt', token, fetch: fake.fetch, pause: 0 }) };
};
const valid = { access: 'at', expiresAt: Date.now() + 5 * 86_400_000 };
const A = series(1, 'A');
const B = series(2, 'B');

async function baseline() {
  const { client } = make({
    'GET /sync/activities': activities('t1'),
    'GET /sync/all-items/shows': { shows: [row(A, { rating: 7 }), row(B)] },
    'GET /sync/all-items/movies': {}, 'GET /sync/all-items/anime': {},
  });
  return syncLibrary(client, null);
}

test('the first sync reads everything once, identified the way Simkl requires', async () => {
  const { client, calls } = make({
    'GET /sync/activities': activities('t1'),
    'GET /sync/all-items/shows': { shows: [row(A, { rating: 9 })] },
    'GET /sync/all-items/movies': { movies: [row(B, { key: 'movie' })] },
    'GET /sync/all-items/anime': { anime: [{ ...row(series(3, 'C')), anime_type: 'movie' }] },
  });
  const result = await syncLibrary(client, null);
  assert.deepEqual(result.library.map((i) => [i.id, i.kind, i.media, i.rating]), [[1, 'tv', 'series', 9], [2, 'movies', 'movie', null], [3, 'anime', 'movie', null]]);
  const call = calls.find((c) => c.name === 'GET /sync/all-items/shows');
  assert.equal(call.headers.Authorization, 'Bearer at');
  assert.ok(call.headers['User-Agent']);
  for (const name of ['client_id', 'app-name', 'app-version']) assert.ok(call.url.searchParams.get(name), name);
});

test('an unchanged account costs a single request', async () => {
  const { client, calls } = make({ 'GET /sync/activities': activities('t1') }, valid);
  assert.equal((await syncLibrary(client, await baseline())).changed, false);
  assert.deepEqual(calls.map((c) => c.name), ['GET /sync/activities']);
});

test('later syncs only fetch what moved: changes, ratings and removals', async () => {
  const { client, calls } = make({
    'GET /sync/activities': activities('t2', { 'tv_shows.rated_at': 't2', 'tv_shows.removed_from_list': 't2' }),
    'GET /sync/ratings/shows': { shows: [row(A, { rating: 10 })] },
    'GET /sync/all-items': { shows: [{ show: { ids: { simkl: 1 } } }] },
  }, valid);
  const result = await syncLibrary(client, await baseline());
  assert.deepEqual(result.library.map((i) => [i.id, i.rating]), [[1, 10]]);
  assert.equal(calls[1].url.searchParams.get('date_from'), 't1');
  assert.equal(calls[2].url.searchParams.get('extended'), 'simkl_ids_only');
  assert.equal(calls.length, 3);
});

test('a rejected access token is refreshed once; a dead connection says so', async () => {
  let first = true;
  const { client, calls } = make({
    'GET /sync/activities': () => {
      if (!first) return activities('t1');
      first = false;
      return Response.json({ error: 'user_token_failed' }, { status: 401 });
    },
  }, valid);
  await client.user('/sync/activities');
  assert.equal(calls.filter((c) => c.name === 'POST /oauth2/token').length, 1);

  const dead = make({ 'POST /oauth2/token': () => Response.json({ error: 'invalid_grant' }, { status: 400 }) });
  await assert.rejects(dead.client.user('/sync/activities'), /Connect Simkl again/);
});

test('title details are fetched without the user token', async () => {
  const { client, calls } = make({ 'GET /tv/1': A });
  await client.details('tv', 1);
  assert.equal(calls[0].headers.Authorization, undefined);
});

test('stored state is unreadable without the same Simkl connection', () => {
  const sealed = encryptState({ secretTitle: 'Dark' }, 'token-a');
  assert.ok(!sealed.toString('latin1').includes('Dark'));
  assert.equal(decryptState(sealed, 'token-a').secretTitle, 'Dark');
  assert.equal(decryptState(sealed, 'token-b'), null);
  assert.equal(decryptState(Buffer.from('junk'), 'token-a'), null);
});
