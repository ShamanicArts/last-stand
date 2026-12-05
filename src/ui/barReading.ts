// A bar's reading as the bottom bar says it ("5739 / 5739"): never more than its most, and its most when full. The
// health's was its rounded-up value over its most rounded to the nearest, and a most of 5739.4 read 5740 / 5739 at
// full health (from play); the energy's rounded down, and read 99 / 100 full where its most was 99.6.

/** How a bar's value is made whole: health rounds up (a sliver left reads 1, never 0), energy down. */
export type Whole = 'up' | 'down';

/** `now` of `most` as the bar says it, `now` made whole as `whole` says, at most the most as said. */
export function barReading(now: number, most: number, whole: Whole): string {
  const top = Math.round(most);
  const made = whole === 'up' ? Math.ceil(now) : Math.floor(now);
  const shown = now >= most ? top : Math.min(top, made);
  return `${shown} / ${top}`;
}
