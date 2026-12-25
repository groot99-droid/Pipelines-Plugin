// A data file of the catalogue, as the build script writes it:
//   { columns: [...], rows: [[...], ...], marked?: true }
// A row's place in "rows" is its id.

/** Marker the build script puts inside a made-up path in a teaching example; see the build script. */
export const MARK = '{~}';

/** Take the marker out of every cell of a marked file. */
export function unmark(payload) {
  if (!payload.marked) return payload.rows;
  return payload.rows.map((row) => row.map((cell) => (cell.includes(MARK) ? cell.split(MARK).join('') : cell)));
}

/** Wrap a data file for the search functions. */
export function makeTable(payload) {
  const col = new Map(payload.columns.map((name, i) => [name, i]));
  const rows = unmark(payload);
  return {
    columns: payload.columns,
    rows,
    /** The value of a column in a row; an absent column reads as "" (Python's row.get(col, "")). */
    cell(id, name) {
      const i = col.get(name);
      return i === undefined ? '' : rows[id][i];
    },
    has(name) {
      return col.has(name);
    },
  };
}
