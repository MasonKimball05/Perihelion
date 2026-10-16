// Exports the monthly report.

/**
 * Rows (objects) as CSV text: a header line from the first row's keys, then one
 * line per row, values in the same order. A value containing a comma, a double
 * quote or a newline is wrapped in double quotes, with each double quote inside
 * doubled. Every line ends with \n. No rows: an empty string.
 */
export function toCsv(rows) {
  // TODO: quoting
  if (!rows.length) return "";
  const keys = Object.keys(rows[0]);
  return [keys.join(","), ...rows.map((r) => keys.map((k) => r[k]).join(","))].map((l) => l + "\n").join("");
}
