import i18n from '../i18n';

const locale = () => i18n.language;

/** Date without the time. */
export const shortDate = (iso: string) => new Date(iso).toLocaleDateString(locale());

export const dateTime = (iso: string) => new Date(iso).toLocaleString(locale(), { dateStyle: 'medium', timeStyle: 'short' });

export const clockTime = (iso: string) => new Date(iso).toLocaleTimeString(locale());

/** "3 d 4 h", "12 min": how long something has been going on. */
export function duration(ms: number): string {
  const minutes = Math.max(0, Math.floor(ms / 60_000));
  const [d, h, m] = [Math.floor(minutes / 1440), Math.floor(minutes / 60) % 24, minutes % 60];
  if (d) return i18n.t('format.days', { d, h });
  if (h) return i18n.t('format.hours', { h, m });
  return i18n.t('format.minutes', { m });
}

/** "12.3 MB" */
export function fileSize(bytes: number): string {
  const units = ['byte', 'kilobyte', 'megabyte', 'gigabyte', 'terabyte'] as const;
  let i = 0;
  for (; bytes >= 1000 && i < units.length - 1; i++) bytes /= 1000;
  return new Intl.NumberFormat(locale(), { style: 'unit', unit: units[i], unitDisplay: 'short', maximumFractionDigits: i > 1 && bytes < 100 ? 1 : 0 }).format(bytes);
}
