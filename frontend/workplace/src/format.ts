export const seconds = (value: string) => Date.parse(value) / 1000;
export const price = (value: number | null | undefined) =>
  value == null
    ? '—'
    : value.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
export const percent = (value: number | null | undefined) =>
  value == null ? '—' : (value >= 0 ? '+' : '') + value.toFixed(2) + '%';
export const nyTime = (value: number | null, locale = 'en-US') =>
  value === null
    ? '—'
    : new Intl.DateTimeFormat(locale, {
        timeZone: 'America/New_York',
        weekday: 'short',
        month: 'short',
        day: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
        hour12: false,
        timeZoneName: 'short',
      }).format(value * 1000);
export const volume = (value: number | null) =>
  value === null
    ? '—'
    : new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 1 }).format(
        value,
      );

/** Reading view includes year, seconds and actual EST/EDT; never substitutes revision time. */
export const newsTime = (value: number | null, zh = false, precise = false) =>
  value === null || !Number.isFinite(value)
    ? '—'
    : new Intl.DateTimeFormat(zh ? 'zh-CN' : 'en-US', {
        timeZone: 'America/New_York',
        weekday: 'short',
        year: precise ? 'numeric' : undefined,
        month: 'short',
        day: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
        second: precise ? '2-digit' : undefined,
        hourCycle: 'h23',
        timeZoneName: 'short',
      }).format(value * 1000);
