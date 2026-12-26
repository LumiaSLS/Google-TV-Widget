// How much a title you rated pulls recommendations towards (or away from) itself.
//
// 10 always counts as 1. `influence` sets how fast lower ratings fall away: at 2, a 9 is worth
// 64% of a 10, an 8 36%, a 7 16% and a 6 4%. A 5 is neutral, 1-4 push similar titles down.
export function ratingWeight(rating, influence = 2) {
  if (!Number.isFinite(rating)) return 0;
  if (rating > 5) return ((Math.min(rating, 10) - 5) / 5) ** influence;
  if (rating < 5) return -0.6 * ((5 - Math.max(rating, 1)) / 4);
  return 0;
}
