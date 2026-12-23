import { Component, computed, effect, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';
import type { CashflowSeries, DashboardSummary, FinancialAccount } from '../../core/models/financial.models';
import { FinancialApiService } from '../../core/services/financial-api.service';
import { FinanceStore } from '../../core/state/finance.store';
import { BalanceVisibilityService } from '../../core/ui/balance-visibility.service';
import { ToastService } from '../../core/ui/toast.service';
import { errorDetail, formatMoney, localTodayIso } from '../../core/utils/format';
import { PERIODS, Period } from '../../core/utils/time-series';
import { BarChartComponent, BarSeries } from '../../shared/components/charts/bar-chart.component';
import { ChartToken } from '../../shared/components/charts/chart-theme.service';
import { DoughnutChartComponent } from '../../shared/components/charts/doughnut-chart.component';
import { LineChartComponent, LineSeries } from '../../shared/components/charts/line-chart.component';
import { EmptyStateComponent } from '../../shared/components/empty-state/empty-state.component';
import { SkeletonComponent } from '../../shared/components/skeleton/skeleton.component';
import { StatCardComponent } from '../../shared/components/stat-card/stat-card.component';

function formatMonthLabel(monthYear: string): string {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(monthYear)) return monthYear;
  const [y, m] = monthYear.split('-').map(Number);
  const label = new Date(Date.UTC(y, m - 1, 1)).toLocaleDateString('es', {
    month: 'short',
    year: 'numeric',
    timeZone: 'UTC',
  });
  return label.charAt(0).toUpperCase() + label.slice(1);
}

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
  private readonly api = inject(FinancialApiService);
  private readonly toast = inject(ToastService);
  protected readonly store = inject(FinanceStore);
  protected readonly balances = inject(BalanceVisibilityService);
  protected readonly money = formatMoney;
  protected readonly periods = PERIODS;

  readonly userName = this.store.displayName;
  readonly currentMonth = localTodayIso().slice(0, 7);

  /** Vacío = todo el historial; `YYYY-MM` = análisis de ese mes específico. */
  readonly selectedMonth = signal('');
  private lastPickedMonth = this.currentMonth;
  readonly selectedBankId = signal('');
  readonly selectedAccountId = signal('');
  readonly summary = signal<DashboardSummary | null>(null);
  readonly summaryLoading = signal(false);

  readonly isAllTime = computed(() => this.selectedMonth() === '');
  readonly hasAnyFilter = computed(() =>
    Boolean(this.selectedBankId() || this.selectedAccountId() || this.selectedMonth()),
  );
  readonly bankNames = computed(() => new Map(this.store.banks().map((b) => [b.id, b.name])));

  readonly availableAccounts = computed(() => {
    const bankId = this.selectedBankId();
    const list = this.store.accounts();
    return bankId ? list.filter((a) => a.bank_id === bankId) : list;
  });

  readonly scopeBadge = computed(() => {
    const accId = this.selectedAccountId();
    if (accId) {
      const acc = this.store.accounts().find((a) => a.id === accId);
      if (acc) {
        const bank = this.bankNames().get(acc.bank_id);
        return bank ? `${bank} · ${acc.name}` : acc.name;
      }
    }
    const bankId = this.selectedBankId();
    if (bankId) {
      return this.bankNames().get(bankId) ?? 'Banco seleccionado';
    }
    return 'Global';
  });

  readonly periodBadge = computed(() => {
    const m = this.selectedMonth();
    return m ? formatMonthLabel(m) : 'Todo el historial';
  });

  readonly budgetsMonthLabel = computed(() => {
    const bm = this.summary()?.budgets_month ?? (this.selectedMonth() || this.currentMonth);
    return formatMonthLabel(bm);
  });

  readonly balanceLabel = computed(() => {
    if (this.selectedAccountId()) return 'Saldo en cuenta';
    if (this.selectedBankId()) return 'Saldo en cuentas del banco';
    return 'Saldo total en cuentas';
  });

  readonly balanceHint = computed(() => {
    const scope = this.scopeBadge();
    return scope === 'Global' ? 'Saldo actual hoy' : `Actual hoy · ${scope}`;
  });

  readonly fifthCardLabel = computed(() =>
    this.isAllTime() ? 'Gasto promedio mensual' : 'Proyección cierre de mes',
  );

  readonly fifthCardHint = computed(() => {
    const s = this.summary();
    if (!s) return null;
    if (this.isAllTime()) {
      const months = s.months_covered ?? 0;
      return months > 0
        ? `Promedio en ${months} ${months === 1 ? 'mes' : 'meses'}`
        : 'Sin meses con movimientos';
    }
    return `Día ${s.days_elapsed} de ${s.days_in_month} · ${this.periodBadge()}`;
  });

  readonly net = computed(() => Number(this.summary()?.net_cash_flow ?? 0));
  readonly netFlowHint = computed(() => {
    const s = this.summary();
    const rate = s?.savings_rate_pct !== null && s?.savings_rate_pct !== undefined
      ? Number(s.savings_rate_pct)
      : null;
    if (rate !== null && Number.isFinite(rate)) {
      const label =
        rate >= 0
          ? `${rate.toFixed(1)}% ahorrado`
          : Math.abs(rate) > 100
            ? 'Déficit en periodo'
            : `${Math.abs(rate).toFixed(1)}% déficit`;
      return `${label} · ${this.periodBadge()}`;
    }
    return this.periodBadge();
  });
  readonly period = signal<Period>('6M');
  readonly cashflowLoading = signal(false);
  readonly cashflow = signal<CashflowSeries>({
    mode: 'monthly_bars',
    labels: [],
    income: [],
    expense: [],
    has_data: false,
  });

  readonly evolution = computed(() => {
    const cf = this.cashflow();
    return {
      mode: cf.mode ?? (this.period() === '30D' ? 'cumulative' : 'monthly_bars'),
      labels: cf.labels,
      income: cf.income,
      expense: cf.expense,
      hasData: cf.has_data,
    };
  });
  readonly evolutionSeries = computed<LineSeries[]>(() => {
    const e = this.evolution();
    return [
      { label: 'Ingresos acumulados', data: e.income, color: 'income', fill: true },
      { label: 'Gastos acumulados', data: e.expense, color: 'expense', fill: true },
    ];
  });
  readonly evolutionBarSeries = computed<BarSeries[]>(() => {
    const e = this.evolution();
    return [
      { label: 'Ingresos', data: e.income, color: 'income' },
      { label: 'Gastos', data: e.expense, color: 'expense' },
    ];
  });

  readonly evolutionSubtitle = computed(() => {
    const scope = this.scopeBadge();
    const m = this.selectedMonth();
    const cutoff = m && m < this.currentMonth ? ` · Hasta ${formatMonthLabel(m)}` : '';
    const modeHint =
      this.evolution().mode === 'cumulative' ? 'Acumulado diario' : 'Totales mensuales';
    return `${modeHint} · ${scope}${cutoff}`;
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

    effect((onCleanup) => {
      const month = this.selectedMonth();
      const bankId = this.selectedBankId();
      const accountId = this.selectedAccountId();
      // Se refresca también cuando cambian los datos globales en FinanceStore.
      this.store.transactions();

      const queryMonth = month || 'all';
      this.summaryLoading.set(true);

      const sub = this.api
        .getDashboardSummary(queryMonth, {
          bankId: bankId || null,
          accountId: accountId || null,
        })
        .subscribe({
          next: (res) => {
            this.summary.set(res);
            this.summaryLoading.set(false);
          },
          error: (err) => {
            this.summaryLoading.set(false);
            this.toast.error(errorDetail(err, 'Error al cargar el dashboard'));
          },
        });

      onCleanup(() => sub.unsubscribe());
    });

    effect((onCleanup) => {
      const period = this.period();
      const month = this.selectedMonth();
      const bankId = this.selectedBankId();
      const accountId = this.selectedAccountId();
      this.store.transactions();

      const queryMonth = month || 'all';
      this.cashflowLoading.set(true);

      const sub = this.api
        .getDashboardCashflow(period, queryMonth, {
          bankId: bankId || null,
          accountId: accountId || null,
        })
        .subscribe({
          next: (res) => {
            this.cashflow.set(res);
            this.cashflowLoading.set(false);
          },
          error: () => {
            this.cashflowLoading.set(false);
          },
        });

      onCleanup(() => sub.unsubscribe());
    });
  }

  accountOptionLabel(acc: FinancialAccount): string {
    if (this.selectedBankId()) {
      return `${acc.name} (${acc.masked_number})`;
    }
    const bank = this.bankNames().get(acc.bank_id);
    return bank ? `${bank} · ${acc.name} (${acc.masked_number})` : `${acc.name} (${acc.masked_number})`;
  }

  onBankChange(bankId: string): void {
    this.selectedBankId.set(bankId);
    const currentAccount = this.selectedAccountId();
    if (currentAccount && bankId) {
      const stillMatches = this.store
        .accounts()
        .some((a) => a.id === currentAccount && a.bank_id === bankId);
      if (!stillMatches) {
        this.selectedAccountId.set('');
      }
    }
  }

  onAccountChange(accountId: string): void {
    this.selectedAccountId.set(accountId);
  }

  onMonthChange(month: string): void {
    const next = month || '';
    if (next) this.lastPickedMonth = next;
    this.selectedMonth.set(next);
  }

  selectMonthMode(): void {
    if (this.isAllTime()) {
      this.selectedMonth.set(this.lastPickedMonth || this.currentMonth);
    }
  }

  selectAllTime(): void {
    this.selectedMonth.set('');
  }

  clearAllFilters(): void {
    this.selectedBankId.set('');
    this.selectedAccountId.set('');
    this.selectedMonth.set('');
  }
}
