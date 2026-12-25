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

/** Lines like `# key=value` that stand for a setting; examples inside explanations do not count. */
const isCommentedSetting = (lines: string[], i: number, key?: string) => {
  const found = COMMENTED.exec(lines[i]!)?.[1];
  return found !== undefined && (key === undefined || found === key) && (i === 0 || lines[i - 1]!.trim() === '');
};

export interface ShippedSetting {
  key: string;
  default: string;
  description: string;
}

/** What the file Mojang ships says about each setting: default and explanation. */
export function describeProperties(text: string): ShippedSetting[] {
  const settings: ShippedSetting[] = [];
  const lines = text.split(/\r?\n/);
  lines.forEach((line, i) => {
    const m = SETTING.exec(line) ?? (isCommentedSetting(lines, i) ? COMMENTED.exec(line) : null);
    if (m) settings.push({ key: m[1]!, default: m[2]!.trim(), description: '' });
    else if (line.startsWith('#') && settings.length) {
      const last = settings.at(-1)!;
      last.description += `${last.description && '\n'}${line.replace(/^#\s?/, '')}`;
    }
  });
  return settings;
}

/** Changes settings; null comments a line out, so that the default applies. */
export function updateProperties(text: string, changes: Record<string, string | null>): string {
  const lines = text.replace(/\r\n/g, '\n').split('\n');
  for (const [key, value] of Object.entries(changes)) {
    if (value !== null && /[\r\n]/.test(value)) throw new Error(`Line break in the value of ${key}`);
    const set = lines.flatMap((line, i) => (SETTING.exec(line)?.[1] === key ? [i] : []));
    if (value === null) {
      for (const i of set) lines[i] = `# ${lines[i]!.trim()}`;
      continue;
    }
    // Minecraft reads the last one of duplicates.
    const at = set.at(-1) ?? lines.findIndex((_, i) => isCommentedSetting(lines, i, key));
    if (at >= 0) lines[at] = `${key}=${value}`;
    else {
      while (lines.at(-1) === '') lines.pop();
      lines.push(`${key}=${value}`, '');
    }
  }
  return lines.join('\n');
}
