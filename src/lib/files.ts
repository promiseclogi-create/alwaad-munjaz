import { readSheet } from 'read-excel-file/browser';
import Papa from 'papaparse';
import type { CellValue } from './riderImport';

/** Reads the first sheet of an .xlsx file or a .csv file into a header row and body rows. */
export async function parseFile(file: File): Promise<{ headers: string[]; body: CellValue[][] }> {
  if (/\.csv$/i.test(file.name)) {
    const text = await file.text();
    const res = Papa.parse<string[]>(text, { skipEmptyLines: true });
    const [h = [], ...rest] = res.data;
    return { headers: h.map((x) => String(x ?? '').trim()), body: rest };
  }
  const data = await readSheet(file);
  const [h = [], ...rest] = data;
  return { headers: h.map((x) => String(x ?? '').trim()), body: rest as CellValue[][] };
}

/** Triggers a browser download of a text file. */
export function downloadText(name: string, text: string) {
  const url = URL.createObjectURL(new Blob([text], { type: 'text/csv;charset=utf-8' }));
  const a = Object.assign(document.createElement('a'), { href: url, download: name });
  a.click();
  URL.revokeObjectURL(url);
}

