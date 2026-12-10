import { Component, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';
import { FinanceStore } from '../../core/state/finance.store';
import { BalanceVisibilityService } from '../../core/ui/balance-visibility.service';
import { formatMoney } from '../../core/utils/format';
import { PERIODS, Period, buildIncomeExpenseSeries } from '../../core/utils/time-series';
import { BarChartComponent, BarSeries } from '../../shared/components/charts/bar-chart.component';
import { ChartToken } from '../../shared/components/charts/chart-theme.service';
import { DoughnutChartComponent } from '../../shared/components/charts/doughnut-chart.component';
import { LineChartComponent, LineSeries } from '../../shared/components/charts/line-chart.component';
import { EmptyStateComponent } from '../../shared/components/empty-state/empty-state.component';
import { SkeletonComponent } from '../../shared/components/skeleton/skeleton.component';
import { StatCardComponent } from '../../shared/components/stat-card/stat-card.component';

@Component({
  selector: 'app-dashboard',
  imports: [
    FormsModule,
    RouterLink,
    StatCardComponent,
    EmptyStateComponent,
    SkeletonComponent,
    LineChartComponent,
    BarChartComponent,
    DoughnutChartComponent,
  ],
  templateUrl: './dashboard.component.html',
})
export class DashboardComponent {
  protected readonly store = inject(FinanceStore);
  protected readonly balances = inject(BalanceVisibilityService);
  protected readonly money = formatMoney;
  protected readonly periods = PERIODS;

  readonly userName = this.store.displayName;
  readonly summary = this.store.summary;
  readonly net = computed(() => Number(this.summary()?.net_cash_flow ?? 0));
  readonly period = signal<Period>('6M');

  readonly evolution = computed(() => buildIncomeExpenseSeries(this.store.transactions(), this.period()));
  readonly evolutionSeries = computed<LineSeries[]>(() => {
    const e = this.evolution();
    return [
      { label: 'Ingresos', data: e.income, color: 'income', fill: true },
      { label: 'Gastos', data: e.expense, color: 'expense', fill: true },
    ];
  });

  readonly categoryLabels = computed(() => this.summary()?.expenses_by_category.map((c) => c.category_name) ?? []);
  readonly categoryValues = computed(() => this.summary()?.expenses_by_category.map((c) => Number(c.spent_amount)) ?? []);

  readonly budgetLabels = computed(() => this.summary()?.budgets.map((b) => b.category_name) ?? []);
  readonly budgetSeries = computed<BarSeries[]>(() => {
    const budgets = this.summary()?.budgets ?? [];
    return [
      { label: 'Límite', data: budgets.map((b) => Number(b.limit_amount)), color: 'muted', soft: true },
      {
        label: 'Gastado',
        data: budgets.map((b) => Number(b.spent_amount)),
        color: budgets.map((b): ChartToken => {
          const pct = Number(b.percentage_used);
          return pct > 100 ? 'expense' : pct > 80 ? 'warning' : 'primary';
        }),
      },
    ];
  });
  readonly budgetHeight = computed(() => Math.max(200, (this.summary()?.budgets.length ?? 0) * 64 + 40));

  readonly goalLabels = computed(() => this.summary()?.goals.map((g) => g.name) ?? []);
  readonly goalSeries = computed<BarSeries[]>(() => [
    { label: 'Avance', data: this.summary()?.goals.map((g) => Number(g.percentage_completed)) ?? [], color: 'primary' },
  ]);
  readonly goalHeight = computed(() => Math.max(160, (this.summary()?.goals.length ?? 0) * 56 + 40));

  constructor() {
    this.store.ensureLoaded();
  }
}
