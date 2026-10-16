// Exports the monthly report.

/**
 * Rows (objects) as CSV text: a header line from the first row's keys, then one
 * line per row, values in the same order. A value containing a comma, a double
 * quote or a newline is wrapped in double quotes, with each double quote inside
 * doubled. Every line ends with \n. No rows: an empty string.
 */
export function toCsv(rows) {
  throw new Error("not implemented");
}
