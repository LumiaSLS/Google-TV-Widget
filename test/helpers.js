// A small fake of Simkl's API, shaped like the real responses.
export const series = (id, title, extra = {}) => ({
  title, year: 2015, type: 'show', genres: ['Drama'], overview: `About ${title}`, poster: `p/${id}`, fanart: `f/${id}`, first_aired: '2015-01-01',
  ids: { simkl: id, slug: `s-${id}`, imdb: `tt${id}`, tmdb: `${id}`, tvdb: `${id}` },
  ratings: { simkl: { rating: 8, votes: 10 }, imdb: { rating: 8.1, votes: 10 } },
  users_recommendations: [], similar: [], relations: [], ...extra,
});

export const near = (details, type = 'tv') => ({ title: details.title, year: details.year, type, ids: details.ids });

export const row = (details, { rating = null, status = 'completed', key = 'show', ratedAt = '2026-01-01T00:00:00Z' } = {}) => ({
  status, user_rating: rating, user_rated_at: rating ? ratedAt : null, [key]: { title: details.title, year: details.year, ids: details.ids },
});

export function activities(all, moved = {}) {
  const block = () => ({ all: 'a', rated_at: 'a', watching: 'a', plantowatch: 'a', hold: 'a', completed: 'a', dropped: 'a', removed_from_list: 'a' });
  const result = { all, tv_shows: block(), movies: block(), anime: block() };
  for (const [path, value] of Object.entries(moved)) {
    const [type, bucket] = path.split('.');
    result[type][bucket] = value;
  }
  return result;
}

/** `routes` maps "METHOD /path" to a body, or to a function of the URL. Records every call. */
export function fakeFetch(routes) {
  const calls = [];
  const fetch = async (input, init = {}) => {
    const url = new URL(input);
    const name = `${init.method ?? 'GET'} ${url.pathname}`;
    calls.push({ name, url, headers: init.headers ?? {}, body: init.body });
    const route = routes[name];
    const answer = typeof route === 'function' ? route(url, init) : route;
    if (answer === undefined) return Response.json({ error: 'not_found' }, { status: 404 });
    return answer instanceof Response ? answer : Response.json(answer);
  };
  return { fetch, calls };
}

export const TOKEN_ROUTE = { 'POST /oauth2/token': { access_token: 'at', refresh_token: 'rt', expires_in: 604800 } };
