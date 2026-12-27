import assert from 'node:assert/strict';
import { test } from 'node:test';
import { collectCandidates, exclusionSet, pickSeeds, rank, scoreCandidate } from '../src/recommend.js';
import { ratingWeight, recencyWeight } from '../src/weights.js';
import { near, series } from './helpers.js';

const seed = (id, rating, influence = 2) => ({ id, title: `Seed ${id}`, rating, weight: ratingWeight(rating, influence) });
const candidate = (id, matches, extra = {}) => ({
  id, media: 'series', title: `C${id}`, ids: { imdb: `tt${id}` }, matches: matches.map(([seedId, similarity]) => ({ seedId, similarity })), ...extra,
});

test('higher ratings always weigh more, 5 is neutral, low ratings count against', () => {
  for (const influence of [1, 2, 4]) {
    const weights = Array.from({ length: 10 }, (_, i) => ratingWeight(i + 1, influence));
    for (let i = 1; i < 10; i += 1) assert.ok(weights[i] > weights[i - 1], `rating ${i + 1} at influence ${influence}`);
    assert.equal(weights[9], 1);
    assert.equal(weights[4], 0);
    assert.ok(weights[0] < 0);
  }
  assert.equal(ratingWeight(null), 0);
});

test('at the same similarity, the pick near the higher rated title wins', () => {
  const seeds = [seed(1, 10), seed(2, 8), seed(3, 6)];
  const picks = rank([candidate(30, [[3, 0.8]]), candidate(20, [[2, 0.8]]), candidate(10, [[1, 0.8]])], seeds, 10);
  assert.deepEqual(picks.map((p) => p.id), [10, 20, 30]);
});

test('around one highly rated title, more similar picks come first', () => {
  const picks = rank([candidate(1, [[1, 0.5]]), candidate(2, [[1, 0.95]]), candidate(3, [[1, 0.7]])], [seed(1, 10)], 10);
  assert.deepEqual(picks.map((p) => p.id), [2, 3, 1]);
});

test('a close match to a 10 beats loose matches to many 7s', () => {
  const sevens = [2, 3, 4, 5, 6].map((id) => seed(id, 7));
  const byId = new Map([seed(1, 10), ...sevens].map((s) => [s.id, s]));
  const close = scoreCandidate(candidate(1, [[1, 0.9]]), byId).score;
  const loose = scoreCandidate(candidate(2, sevens.map((s) => [s.id, 0.5])), byId).score;
  assert.ok(close > loose * 3);
});

test('resembling something disliked pushes a title down or out', () => {
  const seeds = [seed(1, 9), seed(2, 1)];
  const picks = rank([candidate(1, [[1, 0.7], [2, 0.6]]), candidate(2, [[1, 0.7]]), candidate(3, [[1, 0.1], [2, 0.9]])], seeds, 10);
  assert.deepEqual(picks.map((p) => p.id), [2, 1]);
});

test('one favourite does not take every place', () => {
  const fromFirst = Array.from({ length: 10 }, (_, i) => candidate(100 + i, [[1, 0.8]]));
  const picks = rank([...fromFirst, candidate(200, [[2, 0.7]])], [seed(1, 10), seed(2, 10)], 5);
  assert.ok(picks.some((p) => p.id === 200));
});

test('seasons that share an IMDb id appear once', () => {
  const twin = candidate(2, [[1, 0.8]], { ids: { imdb: 'tt1' } });
  assert.equal(rank([candidate(1, [[1, 0.9]]), twin], [seed(1, 10)], 10).length, 1);
});

test('nothing from the library is suggested, whichever id gives it away', () => {
  const other = { ...series(99, 'Seen elsewhere'), ids: { simkl: 5000, imdb: 'tt99' } };
  const details = series(1, 'Seed', { users_recommendations: [near(series(2, 'Planned')), near(other), near(series(3, 'New'))] });
  const library = [
    { id: 1, kind: 'tv', media: 'series', status: 'completed', rating: 10, ids: details.ids },
    { id: 2, kind: 'tv', media: 'series', status: 'plantowatch', rating: null, ids: { imdb: 'tt2' } },
    { id: 99, kind: 'tv', media: 'series', status: 'dropped', rating: null, ids: { imdb: 'tt99' } },
  ];
  const { liked } = pickSeeds(library, 'tv', 2);
  liked[0].details = details;
  const ids = (excludePlanned) => collectCandidates(liked, 'tv', exclusionSet(library, { excludeWatched: true, excludePlanned })).map((c) => c.id);
  assert.deepEqual(ids(true), [3]);
  assert.deepEqual(ids(false), [2, 3]);
});

test('which library titles are left out follows the settings', () => {
  const item = (id, status, rating = null) => ({ id, status, rating, media: 'series', ids: {} });
  const library = [
    item(1, 'completed'), item(2, 'completed', 9), item(3, 'completed', 5), item(4, 'watching', 8), item(5, 'hold'),
    item(6, 'dropped'), item(7, 'plantowatch'), item(8, 'plantowatch', 8),
  ];
  const left = (excludeWatched, excludePlanned) =>
    [...exclusionSet(library, { excludeWatched, excludePlanned })].map((key) => Number(key.split(':')[1]));
  assert.deepEqual(left(true, true), [1, 2, 3, 4, 5, 6, 7, 8]);
  assert.deepEqual(left(true, false), [1, 2, 3, 4, 5, 6, 8]);
  assert.deepEqual(left(false, true), [3, 4, 5, 6, 7]);
  assert.deepEqual(left(false, false), [3, 4, 5, 6]);
});

test('newer titles weigh more: barely from 2011 on, clearly before that', () => {
  const weight = (year) => recencyWeight(year, 2026);
  for (let year = 1950; year < 2026; year += 1) assert.ok(weight(year + 1) >= weight(year), `${year}`);
  assert.equal(weight(2026), 1);
  assert.equal(weight(2027), 1);
  const rounded = [2011, 2010, 2000, 1995, 1960].map((year) => Math.round(weight(year) * 100));
  assert.deepEqual(rounded, [90, 70, 50, 40, 40]);
});

test('at the same match the newer title wins, but a much closer old one still beats it', () => {
  const pick = (id, year, similarity) => candidate(id, [[1, similarity]], { year });
  const order = (...picks) => rank(picks, [seed(1, 10)], 10).map((p) => p.id);
  assert.deepEqual(order(pick(1, 1999, 0.8), pick(2, 2012, 0.8), pick(3, 2025, 0.8)), [3, 2, 1]);
  assert.deepEqual(order(pick(1, 2025, 0.7), pick(2, 2012, 0.8)), [2, 1]); // From 2011 on, the match decides.
  assert.deepEqual(order(pick(1, 2025, 0.4), pick(2, 2008, 0.9)), [2, 1]);
});
