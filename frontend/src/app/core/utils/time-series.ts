import type { Transaction } from '../models/financial.models';

export type Period = '30D' | '3M' | '6M' | '1A';

export const PERIODS: { value: Period; label: string }[] = [
  { value: '30D', label: '30D' },
  { value: '3M', label: '3M' },
  { value: '6M', label: '6M' },
  { value: '1A', label: '1A' },
];

type Bucket = 'day' | 'week' | 'month';

const DAY = 86_400_000;
const CONFIG: Record<Period, { days: number; bucket: Bucket }> = {
  '30D': { days: 29, bucket: 'day' },
  '3M': { days: 89, bucket: 'week' },
  '6M': { days: 179, bucket: 'month' },
  '1A': { days: 364, bucket: 'month' },
};

const utc = (iso: string): number => Date.parse(`${iso}T00:00:00Z`);
const iso = (ms: number): string => new Date(ms).toISOString().slice(0, 10);

function bucketKey(ms: number, bucket: Bucket): string {
  if (bucket === 'day') return iso(ms);
  if (bucket === 'month') return iso(ms).slice(0, 7);
  const dow = (new Date(ms).getUTCDay() + 6) % 7;
  return iso(ms - dow * DAY);
}

function bucketLabel(key: string, bucket: Bucket): string {
  const date = new Date(utc(bucket === 'month' ? `${key}-01` : key));
  const opts: Intl.DateTimeFormatOptions =
    bucket === 'month' ? { month: 'short', year: '2-digit', timeZone: 'UTC' } : { day: '2-digit', month: 'short', timeZone: 'UTC' };
  return date.toLocaleDateString('es', opts);
}

export interface IncomeExpenseSeries {
  labels: string[];
  income: number[];
  expense: number[];
  hasData: boolean;
}

/** Agrupa ingresos y gastos por día, semana o mes según el periodo (se excluyen transferencias). */
export function buildIncomeExpenseSeries(txs: Transaction[], period: Period): IncomeExpenseSeries {
  const { days, bucket } = CONFIG[period];
  const todayLocal = new Date();
  const end = utc(
    `${todayLocal.getFullYear()}-${String(todayLocal.getMonth() + 1).padStart(2, '0')}-${String(todayLocal.getDate()).padStart(2, '0')}`,
  );
  const start = end - days * DAY;

  const keys: string[] = [];
  for (let t = start; t <= end; t += DAY) {
    const k = bucketKey(t, bucket);
    if (keys[keys.length - 1] !== k) keys.push(k);
  }
  const income = new Map(keys.map((k) => [k, 0]));
  const expense = new Map(keys.map((k) => [k, 0]));
  let hasData = false;

  for (const tx of txs) {
    if (tx.transaction_type !== 'income' && tx.transaction_type !== 'expense') continue;
    const t = utc(tx.transaction_date);
    if (Number.isNaN(t) || t < start || t > end) continue;
    const key = bucketKey(t, bucket);
    const target = tx.transaction_type === 'income' ? income : expense;
    target.set(key, (target.get(key) ?? 0) + Number(tx.amount));
    hasData = true;
  }

  return {
    labels: keys.map((k) => bucketLabel(k, bucket)),
    income: keys.map((k) => Math.round((income.get(k) ?? 0) * 100) / 100),
    expense: keys.map((k) => Math.round((expense.get(k) ?? 0) * 100) / 100),
    hasData,
  };
}
