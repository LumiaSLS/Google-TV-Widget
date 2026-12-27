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

// How much the release year counts. From 2011 on the difference is small: 100% for this year,
// falling evenly to 90% for 2011. Older titles start at 70% and lose 2 points a year, down to 40%.
// They can still make a list, but only by resembling a favourite much more closely.
const MODERN = 2011;
export function recencyWeight(year, thisYear = new Date().getFullYear()) {
  if (!year) return 0.9; // Unknown: neither favoured nor treated as old.
  if (year < MODERN) return Math.max(0.4, 0.7 - 0.02 * (MODERN - 1 - year));
  return 0.9 + 0.1 * Math.min(1, (year - MODERN) / Math.max(1, thisYear - MODERN));
}
