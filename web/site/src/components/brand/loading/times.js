// The loading screen's numbers, all of them, in milliseconds. Everything that shows the loading mark reads this file.

/** The cover over a page: the first one opened in a visit (Cover.astro). */
export const COVER = {
  /** It stays at least this long after it is first drawn, so that one whole change is seen. Not with reduced motion. */
  least: 1800,
  /** It is gone by then, whatever happens. Counted from the click that led to the page. */
  most: 6000,
  /** The fade it leaves with, inside "most". None with reduced motion. */
  fade: 300,
};

/** The mark itself, on the cover and over a set that loads: a short rest, then a change. */
export const BEAT = { hold: 350, duration: 1100 };

/** Kept in sessionStorage once the visit has begun. While it is there, no page shows the cover by itself. */
export const SEEN = 'rosw-loading-seen';
