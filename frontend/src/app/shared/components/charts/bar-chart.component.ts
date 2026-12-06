import { Component, DestroyRef, ElementRef, effect, inject, input, viewChild } from '@angular/core';
import { Chart, ChartConfiguration } from 'chart.js';
import { ChartThemeService, ChartToken, ValueFormat, withAlpha } from './chart-theme.service';

export interface BarSeries {
  label: string;
  data: number[];
  /** Un color para toda la serie o uno por barra. */
  color: ChartToken | ChartToken[];
  dashed?: boolean;
  /** Atenúa el relleno (útil para límites o proyecciones). */
  soft?: boolean;
}

@Component({
  selector: 'app-bar-chart',
  templateUrl: './bar-chart.component.html',
})
export class BarChartComponent {
  readonly labels = input.required<string[]>();
  readonly series = input.required<BarSeries[]>();
  readonly horizontal = input(false);
  readonly format = input<ValueFormat>('money');
  readonly showLegend = input(false);
  readonly max = input<number | null>(null);
  readonly ariaLabel = input('Gráfica de barras');

  private readonly theme = inject(ChartThemeService);
  private readonly canvas = viewChild.required<ElementRef<HTMLCanvasElement>>('canvas');
  private chart?: Chart<any, any, any>;

  constructor() {
    inject(DestroyRef).onDestroy(() => this.chart?.destroy());

    effect(() => {
      const colors = this.theme.colors();
      const horizontal = this.horizontal();
      const format = this.format();
      const base = this.theme.baseOptions(colors, format);
      const datasets = this.series().map((s) => {
        const tokens = Array.isArray(s.color) ? s.color : this.labels().map(() => s.color as ChartToken);
        const solid = tokens.map((t) => this.theme.resolve(t, colors));
        return {
          label: s.label,
          data: s.data,
          backgroundColor: solid.map((c) => (s.soft ? withAlpha(c, 0.25) : c)),
          borderColor: solid,
          borderWidth: s.dashed || s.soft ? 1.5 : 0,
          borderDash: s.dashed ? [6, 4] : [],
          borderRadius: 6,
          borderSkipped: false,
          maxBarThickness: 28,
        };
      });
      const valueAxis = {
        beginAtZero: true,
        max: this.max() ?? undefined,
        border: { display: false },
        grid: { color: withAlpha(colors.border, 0.6) },
        ticks: {
          color: colors.muted,
          maxTicksLimit: 5,
          callback: (v: number | string) => (format === 'percent' ? `${v}%` : `$${Number(v).toLocaleString('en-US')}`),
        },
      };
      const categoryAxis = { grid: { display: false }, border: { display: false }, ticks: { color: colors.text } };
      const options = {
        ...base,
        indexAxis: horizontal ? 'y' : 'x',
        plugins: {
          ...base.plugins,
          legend: {
            display: this.showLegend(),
            position: 'bottom',
            labels: { color: colors.muted, usePointStyle: true, boxWidth: 8, padding: 14 },
          },
        },
        scales: horizontal ? { x: valueAxis, y: categoryAxis } : { x: categoryAxis, y: valueAxis },
      } as ChartConfiguration<'bar'>['options'];

      if (this.chart) {
        this.chart.data = { labels: this.labels(), datasets } as never;
        this.chart.options = options as never;
        this.chart.update();
      } else {
        this.chart = new Chart(this.canvas().nativeElement, {
          type: 'bar',
          data: { labels: this.labels(), datasets },
          options,
        });
      }
    });
  }
}
