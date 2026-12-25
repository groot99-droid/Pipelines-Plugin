// A clock the tests can move. Starts at a fixed moment so nothing depends on the day the tests run.
export function fakeClock(start = Date.UTC(2027, 0, 15, 12, 0, 0)) {
  let t = start;
  const clock = () => t;
  clock.advance = ms => { t += ms; return t; };
  return clock;
}
