import { Component, DestroyRef, ElementRef, computed, effect, inject, input, viewChild } from '@angular/core';
import { Chart, Plugin } from 'chart.js';
import { formatMoney } from '../../../core/utils/format';
import { ChartColors, ChartThemeService, ChartToken, withAlpha } from './chart-theme.service';

const PALETTE: ChartToken[] = ['primary', 'ai', 'warning', 'expense', 'income'];

@Component({
  selector: 'app-doughnut-chart',
  templateUrl: './doughnut-chart.component.html',
})
export class DoughnutChartComponent {
  readonly labels = input.required<string[]>();
  readonly values = input.required<number[]>();
  readonly centerLabel = input('Total');
  readonly ariaLabel = input('Gráfica de distribución');

  private readonly theme = inject(ChartThemeService);
  private readonly canvas = viewChild.required<ElementRef<HTMLCanvasElement>>('canvas');
  private chart?: Chart<any, any, any>;

  readonly total = computed(() => this.values().reduce((a, b) => a + b, 0));

  readonly legend = computed(() => {
    const colors = this.theme.colors();
    const total = this.total();
    return this.labels().map((label, i) => ({
      label,
      value: this.values()[i],
      pct: total > 0 ? (this.values()[i] / total) * 100 : 0,
      color: this.sliceColor(i, colors),
    }));
  });

  protected readonly money = formatMoney;

  private center: { label: string; total: number; colors: ChartColors } | null = null;

  private readonly centerPlugin: Plugin<'doughnut'> = {
    id: 'centerText',
    afterDraw: (chart) => {
      if (!this.center) return;
      const { label, total, colors } = this.center;
      const { ctx, chartArea } = chart;
      const x = (chartArea.left + chartArea.right) / 2;
      const y = (chartArea.top + chartArea.bottom) / 2;
      const family = getComputedStyle(document.body).fontFamily;
      ctx.save();
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillStyle = colors.muted;
      ctx.font = `500 12px ${family}`;
      ctx.fillText(label, x, y - 12);
      ctx.fillStyle = colors.text;
      ctx.font = `800 20px ${family}`;
      ctx.fillText(formatMoney(total), x, y + 10);
      ctx.restore();
    },
  };
  constructor() {
    inject(DestroyRef).onDestroy(() => this.chart?.destroy());

    effect(() => {
      const colors = this.theme.colors();
      const base = this.theme.baseOptions(colors);
      const total = this.total();
      this.center = { label: this.centerLabel(), total, colors };
      const background = this.values().map((_, i) => this.sliceColor(i, colors));

      const options = {
        ...base,
        cutout: '72%',
        plugins: {
          ...base.plugins,
          tooltip: {
            ...base.plugins?.tooltip,
            callbacks: {
              label: (c: { label: string; raw: unknown }) => {
                const v = Number(c.raw);
                const pct = total > 0 ? (v / total) * 100 : 0;
                return ` ${c.label}: ${formatMoney(v)} (${pct.toFixed(1)}%)`;
              },
            },
          },
        },
      };

      const data = {
        labels: this.labels(),
        datasets: [{ data: this.values(), backgroundColor: background, borderColor: colors.surface, borderWidth: 3, hoverOffset: 6 }],
      };

      if (this.chart) {
        this.chart.data = data as never;
        this.chart.options = options as never;
        this.chart.update();
      } else {
        this.chart = new Chart(this.canvas().nativeElement, {
          type: 'doughnut',
          data,
          options: options as never,
          plugins: [this.centerPlugin as Plugin<any>],
        });
      }
    });
  }

  private sliceColor(index: number, colors: ChartColors): string {
    const token = PALETTE[index % PALETTE.length];
    const round = Math.floor(index / PALETTE.length);
    return round === 0 ? colors[token] : withAlpha(colors[token], Math.max(0.35, 1 - round * 0.3));
  }
}
