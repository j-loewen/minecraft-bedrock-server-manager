/**
 * server.properties: `key=value` lines, with a comment block below each key in the file Mojang
 * ships. Settings left at their default are often commented out (`# server-ip=`). Edits change
 * only the lines concerned: comments, order and unknown keys stay.
 */
const SETTING = /^\s*([a-z0-9][a-z0-9.-]*)\s*=(.*)$/i;
const COMMENTED = /^\s*#\s*([a-z0-9][a-z0-9.-]*)=(.*)$/i;

export function parseProperties(text: string): Map<string, string> {
  const values = new Map<string, string>();
  for (const line of text.split(/\r?\n/)) {
    const m = SETTING.exec(line);
    if (m) values.set(m[1]!, m[2]!.trim());
  }
  return values;
}

export function updateProperties(text: string, changes: Record<string, string>): string {
  const lines = text.replace(/\r\n/g, '\n').split('\n');
  for (const [key, value] of Object.entries(changes)) {
    if (/[\r\n]/.test(value)) throw new Error(`Line break in the value of ${key}`);
    const find = (re: RegExp) => lines.flatMap((line, i) => (re.exec(line)?.[1] === key ? [i] : []));
    const set = find(SETTING);
    // Minecraft reads the last one of duplicates.
    const at = set.at(-1) ?? find(COMMENTED)[0];
    if (at !== undefined) lines[at] = `${key}=${value}`;
    else {
      while (lines.at(-1) === '') lines.pop();
      lines.push(`${key}=${value}`, '');
    }
  }
  return lines.join('\n');
}
