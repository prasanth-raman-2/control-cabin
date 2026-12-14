/**
 * Minimal dependency-free INI reader.
 *
 * Supports `[section]` headers, `key = value` pairs, and whole-line comments
 * introduced by `;` or `#`. Keys and values are trimmed, and a value wrapped in
 * matching single or double quotes is unwrapped.
 *
 * Inline comments are deliberately NOT supported: values are URLs and paths that
 * legitimately contain `#` and `;`, so everything after the first `=` belongs to
 * the value.
 *
 * Keys that appear before any section land in the `''` (unnamed) section.
 * Later duplicates of the same key win.
 */
export type IniData = Record<string, Record<string, string>>;

function unquote(value: string): string {
  if (value.length >= 2) {
    const first = value[0];
    const last = value[value.length - 1];
    if ((first === '"' && last === '"') || (first === "'" && last === "'")) return value.slice(1, -1);
  }
  return value;
}

function bucketFor(data: IniData, section: string): Record<string, string> {
  const existing = data[section] as Record<string, string> | undefined;
  if (existing !== undefined) return existing;
  const created: Record<string, string> = {};
  data[section] = created;
  return created;
}

export function parseIni(text: string): IniData {
  const data: IniData = {};
  let section = '';
  bucketFor(data, section);

  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (line === '' || line.startsWith(';') || line.startsWith('#')) continue;

    if (line.startsWith('[')) {
      const end = line.indexOf(']');
      if (end > 0) {
        section = line.slice(1, end).trim();
        bucketFor(data, section);
      }
      continue;
    }

    const eq = line.indexOf('=');
    if (eq <= 0) continue;
    const key = line.slice(0, eq).trim();
    if (key === '') continue;
    bucketFor(data, section)[key] = unquote(line.slice(eq + 1).trim());
  }

  return data;
}

/** Look a key up across ini files, earliest file wins; `''` when absent or blank. */
export function iniValue(files: IniData[], section: string, key: string): string {
  for (const file of files) {
    const bucket = file[section] as Record<string, string> | undefined;
    const value = bucket === undefined ? undefined : (bucket[key] as string | undefined);
    if (value !== undefined && value.trim() !== '') return value.trim();
  }
  return '';
}
