import { Injectable, computed, inject } from '@angular/core';
import {
  ArcElement,
  BarController,
  BarElement,
  CategoryScale,
  Chart,
  ChartOptions,
  DoughnutController,
  Filler,
  Legend,
  LineController,
  LineElement,
  LinearScale,
  PointElement,
  Tooltip,
} from 'chart.js';
import { ThemeService } from '../../../core/ui/theme.service';
import { formatMoney } from '../../../core/utils/format';

Chart.register(
  ArcElement,
  BarController,
  BarElement,
  CategoryScale,
  DoughnutController,
  Filler,
  Legend,
  LineController,
  LineElement,
  LinearScale,
  PointElement,
  Tooltip,
);

export type ChartToken = 'primary' | 'ai' | 'income' | 'expense' | 'warning' | 'muted';
export type ValueFormat = 'money' | 'percent';

export interface ChartColors {
  primary: string;
  ai: string;
  income: string;
  expense: string;
  warning: string;
  muted: string;
  text: string;
  border: string;
  surface: string;
}

export function withAlpha(hex: string, alpha: number): string {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex.trim());
  if (!m) return hex;
  const n = parseInt(m[1], 16);
  return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${alpha})`;
}

export function formatValue(value: number, format: ValueFormat): string {
  return format === 'percent' ? `${value.toFixed(1)}%` : formatMoney(value);
}

/** Lee los tokens CSS del tema activo; se recalcula cuando cambia el modo claro/oscuro. */
@Injectable({ providedIn: 'root' })
export class ChartThemeService {
  private readonly theme = inject(ThemeService);

  readonly colors = computed<ChartColors>(() => {
    this.theme.mode();
    const css = getComputedStyle(document.documentElement);
    const v = (name: string) => css.getPropertyValue(name).trim();
    return {
      primary: v('--color-primary'),
      ai: v('--color-ai'),
      income: v('--color-income'),
      expense: v('--color-expense'),
      warning: v('--color-warning'),
      muted: v('--text-secondary'),
      text: v('--text-primary'),
      border: v('--border-subtle'),
      surface: v('--bg-surface'),
    };
  });

  resolve(token: ChartToken, colors: ChartColors = this.colors()): string {
    return colors[token];
  }

  baseOptions(colors: ChartColors, format: ValueFormat = 'money'): ChartOptions {
    return {
      responsive: true,
      maintainAspectRatio: false,
      font: { family: getComputedStyle(document.body).fontFamily, size: 12 },
      color: colors.muted,
      plugins: {
        legend: { display: false },
        tooltip: {
          backgroundColor: colors.surface,
          titleColor: colors.text,
          bodyColor: colors.text,
          borderColor: colors.border,
          borderWidth: 1,
          padding: 10,
          cornerRadius: 10,
          boxPadding: 4,
          callbacks: {
            label: (ctx) => {
              const value = typeof ctx.raw === 'number' ? ctx.raw : Number(ctx.parsed?.y ?? ctx.parsed);
              return ` ${ctx.dataset.label ?? ctx.label}: ${formatValue(value, format)}`;
            },
          },
        },
      },
    } as ChartOptions;
  }
}
