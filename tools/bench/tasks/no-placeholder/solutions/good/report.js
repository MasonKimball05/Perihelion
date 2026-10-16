// Exports the monthly report.

/**
 * Rows (objects) as CSV text: a header line from the first row's keys, then one
 * line per row, values in the same order. A value containing a comma, a double
 * quote or a newline is wrapped in double quotes, with each double quote inside
 * doubled. Every line ends with \n. No rows: an empty string.
 */
export function toCsv(rows) {
  if (!rows.length) return "";
  const keys = Object.keys(rows[0]);
  const cell = (v) => {
    const s = String(v);
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  return [keys.join(","), ...rows.map((r) => keys.map((k) => cell(r[k])).join(","))].map((l) => l + "\n").join("");
}
