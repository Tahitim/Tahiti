export interface VoterCsvRow {
  nationalId: string;
  fullName: string;
  dateOfBirth: string;
  stationCode: string;
}

export interface VoterCsvParse {
  rows: VoterCsvRow[];
  invalid: { line: number; reason: string }[];
}

const REQUIRED_COLUMNS = ["national_id", "full_name", "date_of_birth", "station_code"] as const;

function splitLine(line: string): string[] {
  return line.split(",").map((cell) => cell.trim());
}

/**
 * Parses the voter register upload format:
 * `national_id,full_name,date_of_birth,station_code` with an ISO date of birth.
 * Malformed rows are collected rather than aborting the import, so an operator can fix
 * the rejected lines and re-upload without losing the valid ones.
 */
export function parseVoterCsv(text: string): VoterCsvParse {
  const lines = text.split(/\r?\n/).filter((line) => line.trim().length > 0);
  const header = lines.shift();
  if (!header) {
    return { rows: [], invalid: [{ line: 0, reason: "empty_file" }] };
  }
  const columns = splitLine(header).map((cell) => cell.toLowerCase());
  const missing = REQUIRED_COLUMNS.filter((column) => !columns.includes(column));
  if (missing.length > 0) {
    return { rows: [], invalid: [{ line: 1, reason: `missing_columns:${missing.join("|")}` }] };
  }

  const index = Object.fromEntries(REQUIRED_COLUMNS.map((c) => [c, columns.indexOf(c)]));
  const rows: VoterCsvRow[] = [];
  const invalid: { line: number; reason: string }[] = [];

  lines.forEach((line, offset) => {
    const lineNumber = offset + 2;
    const cells = splitLine(line);
    const row = {
      nationalId: cells[index.national_id!] ?? "",
      fullName: cells[index.full_name!] ?? "",
      dateOfBirth: cells[index.date_of_birth!] ?? "",
      stationCode: cells[index.station_code!] ?? "",
    };
    const empty = Object.entries(row).find(([, value]) => value.length === 0);
    if (empty) {
      invalid.push({ line: lineNumber, reason: `missing_value:${empty[0]}` });
      return;
    }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(row.dateOfBirth) || Number.isNaN(Date.parse(row.dateOfBirth))) {
      invalid.push({ line: lineNumber, reason: "invalid_date_of_birth" });
      return;
    }
    rows.push(row);
  });

  return { rows, invalid };
}
