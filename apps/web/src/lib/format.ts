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
