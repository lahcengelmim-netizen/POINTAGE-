/**
 * Utilitaires centralisés de dates calendaires locales (YYYY-MM-DD)
 * Évite tout décalage UTC dû à `new Date().toISOString().split('T')[0]`.
 */

export function getLocalIsoDate(date: Date = new Date()): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

export function getTodayIsoDate(): string {
  return getLocalIsoDate(new Date());
}

export function parseLocalIsoDate(isoDate: string): Date | null {
  const match = String(isoDate || '').trim().match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const d = new Date(year, month - 1, day);
  if (
    d.getFullYear() !== year ||
    d.getMonth() !== month - 1 ||
    d.getDate() !== day
  ) {
    return null;
  }
  return d;
}

export function shiftLocalIsoDate(isoDate: string, deltaDays: number): string {
  const base = parseLocalIsoDate(isoDate) || new Date();
  const next = new Date(base.getFullYear(), base.getMonth(), base.getDate() + deltaDays);
  return getLocalIsoDate(next);
}

export function getLocalDatesInRange(startIso: string, endIso: string): string[] {
  const start = parseLocalIsoDate(startIso);
  const end = parseLocalIsoDate(endIso);
  if (!start || !end || start > end) return [];

  const dates: string[] = [];
  const cursor = new Date(start.getFullYear(), start.getMonth(), start.getDate());
  while (cursor <= end) {
    dates.push(getLocalIsoDate(cursor));
    cursor.setDate(cursor.getDate() + 1);
  }
  return dates;
}
