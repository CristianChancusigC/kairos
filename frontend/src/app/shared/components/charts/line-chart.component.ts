import { Component, DestroyRef, ElementRef, effect, inject, input, viewChild } from '@angular/core';
import { Chart, ChartConfiguration } from 'chart.js';
import { ChartThemeService, ChartToken, ValueFormat, withAlpha } from './chart-theme.service';

export interface LineSeries {
  label: string;
  data: number[];
  color: ChartToken;
  dashed?: boolean;
  fill?: boolean;
}

@Component({
  selector: 'app-line-chart',
  templateUrl: './line-chart.component.html',
})
export class LineChartComponent {
  readonly labels = input.required<string[]>();
  readonly series = input.required<LineSeries[]>();
  readonly format = input<ValueFormat>('money');
  readonly ariaLabel = input('Gráfica de líneas');

  private readonly theme = inject(ChartThemeService);
  private readonly canvas = viewChild.required<ElementRef<HTMLCanvasElement>>('canvas');
  private chart?: Chart<any, any, any>;

  constructor() {
    inject(DestroyRef).onDestroy(() => this.chart?.destroy());

    effect(() => {
      const colors = this.theme.colors();
      const base = this.theme.baseOptions(colors, this.format());
      const labels = this.labels();
      const pointRadius = labels.length <= 1 ? 5 : labels.length <= 14 ? 3 : 0;
      const datasets = this.series().map((s) => {
        const color = this.theme.resolve(s.color, colors);
        return {
          label: s.label,
          data: s.data,
          borderColor: color,
          backgroundColor: withAlpha(color, 0.15),
          borderDash: s.dashed ? [6, 5] : [],
          fill: s.fill ?? false,
          tension: 0.35,
          borderWidth: 2.5,
          pointRadius,
          pointHoverRadius: 5,
          pointBackgroundColor: color,
        };
      });
      const options = {
        ...base,
        interaction: { mode: 'index', intersect: false },
        scales: {
          x: { grid: { display: false }, border: { display: false }, ticks: { color: colors.muted, maxRotation: 0, autoSkip: true, maxTicksLimit: 8 } },
          y: {
            beginAtZero: true,
            border: { display: false },
            grid: { color: withAlpha(colors.border, 0.6) },
            ticks: { color: colors.muted, maxTicksLimit: 5, callback: (v: number | string) => `$${Number(v).toLocaleString('en-US')}` },
          },
        },
      } as ChartConfiguration<'line'>['options'];

      if (this.chart) {
        this.chart.data = { labels: this.labels(), datasets } as never;
        this.chart.options = options as never;
        this.chart.update();
      } else {
        this.chart = new Chart(this.canvas().nativeElement, {
          type: 'line',
          data: { labels: this.labels(), datasets },
          options,
        });
      }
    });
  }
}
