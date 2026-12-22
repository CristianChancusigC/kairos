const currency = new Intl.NumberFormat('en-US', {
  style: 'currency',
  currency: 'USD',
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

export function formatMoney(value: string | number | null | undefined): string {
  const n = Number(value ?? 0);
  return currency.format(Number.isFinite(n) ? n : 0);
}

/** Devuelve la fecha local actual en formato YYYY-MM-DD (evita saltos de día por UTC). */
export function localTodayIso(base: Date = new Date()): string {
  const y = base.getFullYear();
  const m = String(base.getMonth() + 1).padStart(2, '0');
  const d = String(base.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

/** Formatea una fecha YYYY-MM-DD como dd/MM/yyyy para mostrar en español. */
export function formatIsoDate(isoDate: string | null | undefined): string {
  if (!isoDate || !/^\d{4}-\d{2}-\d{2}$/.test(isoDate)) return isoDate ?? '';
  const [y, m, d] = isoDate.split('-');
  return `${d}/${m}/${y}`;
}

export function errorDetail(err: unknown, fallback: string): string {
  const detail = (err as { error?: { detail?: unknown } })?.error?.detail;
  if (typeof detail === 'string' && detail.trim()) {
    return detail;
  }
  if (Array.isArray(detail) && detail.length > 0) {
    const first = detail[0] as { msg?: unknown; loc?: unknown };
    if (typeof first?.msg === 'string' && first.msg.trim()) {
      const loc = Array.isArray(first.loc)
        ? first.loc.filter((part) => part !== 'body').join('.')
        : '';
      return loc ? `${loc}: ${first.msg}` : first.msg;
    }
  }
  return fallback;
}
