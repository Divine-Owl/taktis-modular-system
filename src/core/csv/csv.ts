export interface CsvError {
  row: number;
  message: string;
}

export interface ParsedCsv {
  header: string[];
  rows: string[][];
  errors: CsvError[];
}

export function parseCsv(input: string): ParsedCsv {
  const text = input.charCodeAt(0) === 0xfeff ? input.slice(1) : input;
  const records: string[][] = [];
  const errors: CsvError[] = [];
  let field = '';
  let record: string[] = [];
  let inQuotes = false;
  let line = 1;
  let recordStartLine = 1;
  let sawAny = false;

  const endField = () => {
    record.push(field);
    field = '';
  };
  const endRecord = () => {
    endField();
    if (record.length === 1 && record[0] === '') {
      record = [];
      return;
    }
    records.push(record);
    record = [];
    recordStartLine = line;
  };

  for (let i = 0; i < text.length; i += 1) {
    const char = text[i];
    sawAny = true;
    if (inQuotes) {
      if (char === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        if (char === '\n') line += 1;
        field += char;
      }
      continue;
    }

    if (char === '"' && field === '') {
      inQuotes = true;
    } else if (char === ',') {
      endField();
    } else if (char === '\r') {
      if (text[i + 1] === '\n') i += 1;
      line += 1;
      endRecord();
    } else if (char === '\n') {
      line += 1;
      endRecord();
    } else {
      field += char;
    }
  }

  if (inQuotes) errors.push({ row: recordStartLine, message: 'unterminated quoted field' });
  if (sawAny && (field !== '' || record.length > 0)) endRecord();

  const header = records.shift() ?? [];
  return { header, rows: records, errors };
}

export function toCsv(header: string[], rows: string[][]): string {
  const escape = (value: string) => {
    if (/[",\r\n]/.test(value)) return `"${value.replace(/"/g, '""')}"`;
    return value;
  };
  return [header, ...rows].map((row) => row.map(escape).join(',')).join('\r\n');
}
