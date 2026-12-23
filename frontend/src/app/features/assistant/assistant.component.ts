import { Component, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import type {
  AutoCategorizeResponse,
  ChatHistoryItem,
  PurchaseSimulationResponse,
} from '../../core/models/financial.models';
import { FinancialApiService } from '../../core/services/financial-api.service';
import { FinanceStore } from '../../core/state/finance.store';
import { ToastService } from '../../core/ui/toast.service';
import { errorDetail, formatIsoDate, formatMoney, localTodayIso } from '../../core/utils/format';
import { BarChartComponent, BarSeries } from '../../shared/components/charts/bar-chart.component';
import { NumericOnlyDirective } from '../../shared/directives/numeric-only.directive';

interface ChatMessage {
  role: 'user' | 'assistant';
  text: string;
  tools?: string[];
}

@Component({
  selector: 'app-assistant',
  imports: [FormsModule, BarChartComponent, NumericOnlyDirective],
  templateUrl: './assistant.component.html',
})
export class AssistantComponent {
  private readonly api = inject(FinancialApiService);
  private readonly toast = inject(ToastService);
  private readonly store = inject(FinanceStore);
  protected readonly money = formatMoney;

  readonly maxChars = 500;
  readonly remainingToday = signal<number | null>(null);
  readonly dailyLimit = signal<number | null>(null);
  readonly isUnlimited = signal(false);
  readonly isQuotaExceeded = computed(() => this.remainingToday() === 0);

  constructor() {
    this.api.getAiQuota().subscribe({
      next: (q) => {
        this.isUnlimited.set(q.unlimited);
        this.remainingToday.set(q.remaining);
        this.dailyLimit.set(q.limit);
      },
    });
  }
  readonly categorizing = signal(false);
  readonly catResult = signal<AutoCategorizeResponse | null>(null);
  readonly catRangeMode = signal<'1m' | '3m' | 'custom' | 'all'>('1m');
  catStartDate = this.monthsAgoIso(1);
  catEndDate = localTodayIso();

  private monthsAgoIso(months: number): string {
    const d = new Date();
    d.setMonth(d.getMonth() - months);
    return localTodayIso(d);
  }

  setCatRangeMode(mode: '1m' | '3m' | 'custom' | 'all'): void {
    this.catRangeMode.set(mode);
    const today = localTodayIso();
    if (mode === '1m') {
      this.catStartDate = this.monthsAgoIso(1);
      this.catEndDate = today;
    } else if (mode === '3m') {
      this.catStartDate = this.monthsAgoIso(3);
      this.catEndDate = today;
    } else if (mode === 'custom') {
      if (!this.catStartDate) this.catStartDate = this.monthsAgoIso(1);
      if (!this.catEndDate) this.catEndDate = today;
    }
  }

  catScopeSummary(): string {
    const mode = this.catRangeMode();
    if (mode === 'all') {
      return 'Se clasificarán todos los movimientos sin categoría (hasta 200 por ejecución).';
    }
    const from = this.catStartDate ? formatIsoDate(this.catStartDate) : 'el inicio';
    const to = this.catEndDate ? formatIsoDate(this.catEndDate) : 'hoy';
    return `Movimientos sin categoría del ${from} al ${to}.`;
  }

  readonly currentMonth = localTodayIso().slice(0, 7);
  simItem = '';
  simAmount: number | null = null;
  simPaymentMode: 'cash' | 'installments' = 'cash';
  simInstallments = 3;
  simMonth = this.currentMonth;
  readonly simulating = signal(false);
  readonly simResult = signal<PurchaseSimulationResponse | null>(null);
  readonly simLabels = computed(() => {
    const s = this.simResult();
    return s && (s.months_until_purchase ?? 0) > 0
      ? ['Saldo al mes de compra', 'Flujo neto mensual']
      : ['Saldo', 'Flujo neto mensual'];
  });
  readonly simSeries = computed<BarSeries[]>(() => {
    const s = this.simResult();
    if (!s) return [];
    const baseBalance =
      (s.months_until_purchase ?? 0) > 0 && s.projected_balance_at_purchase !== undefined
        ? Number(s.projected_balance_at_purchase)
        : Number(s.current_total_balance);
    return [
      {
        label: (s.months_until_purchase ?? 0) > 0 ? 'Antes de comprar' : 'Actual',
        data: [baseBalance, Number(s.current_net_cash_flow)],
        color: 'primary',
      },
      {
        label: s.installments > 1 ? 'Tras 1ra cuota' : 'Tras la compra',
        data: [Number(s.balance_after_first_payment), Number(s.projected_net_cash_flow)],
        color: 'ai',
        dashed: true,
        soft: true,
      },
    ];
  });

  chatInput = '';
  readonly chatting = signal(false);
  readonly messages = signal<ChatMessage[]>([]);

  riskClass(level: string): string {
    return level === 'high'
      ? 'border-loss/40 bg-loss/10'
      : level === 'medium'
        ? 'border-caution/40 bg-caution/10'
        : 'border-gain/40 bg-gain/10';
  }

  riskLabel(level: string): string {
    return { high: 'Alto', medium: 'Medio', low: 'Bajo' }[level] ?? level;
  }

  runAutoCategorize(): void {
    if (this.isQuotaExceeded()) return;
    const mode = this.catRangeMode();
    const startDate = mode === 'all' ? null : this.catStartDate || null;
    const endDate = mode === 'all' ? null : this.catEndDate || null;

    if (startDate && endDate && startDate > endDate) {
      this.toast.error('La fecha "Desde" no puede ser mayor que la fecha "Hasta".');
      return;
    }

    this.categorizing.set(true);
    this.api.autoCategorize({ startDate, endDate, limit: 200 }).subscribe({
      next: (res) => {
        this.catResult.set(res);
        if (res.remaining_today !== undefined) this.remainingToday.set(res.remaining_today);
        if (res.daily_limit !== undefined) this.dailyLimit.set(res.daily_limit);
        this.categorizing.set(false);
        if (res.processed === 0) {
          this.toast.success('No hay movimientos sin categoría en el rango elegido.');
        } else if (res.categorized > 0) {
          this.toast.success(`${res.categorized} movimiento(s) categorizado(s)`);
          this.store.loadAll();
        } else {
          this.toast.success('Revisión completada sin nuevas categorías asignadas.');
        }
      },
      error: (err) => {
        if (err?.status === 429) this.remainingToday.set(0);
        this.toast.error(errorDetail(err, 'Error al auto-categorizar'));
        this.categorizing.set(false);
      },
    });
  }

  setSimOffsetMonths(offset: number): void {
    if (offset <= 0) {
      this.simMonth = this.currentMonth;
      return;
    }
    const now = new Date();
    const target = new Date(now.getFullYear(), now.getMonth() + offset, 1);
    this.simMonth = `${target.getFullYear()}-${String(target.getMonth() + 1).padStart(2, '0')}`;
  }

  runSimulation(): void {
    if (this.isQuotaExceeded() || !this.simItem.trim() || !this.simAmount || this.simAmount <= 0) return;
    const installments =
      this.simPaymentMode === 'installments' ? Math.max(2, Math.min(36, this.simInstallments || 2)) : 1;
    this.simulating.set(true);

    this.api
      .simulatePurchase({
        item_name: this.simItem.trim(),
        amount: this.simAmount,
        installments,
        month_year: this.simMonth || undefined,
      })
      .subscribe({
        next: (res) => {
          this.simResult.set(res);
          if (res.remaining_today !== undefined) this.remainingToday.set(res.remaining_today);
          if (res.daily_limit !== undefined) this.dailyLimit.set(res.daily_limit);
          this.simulating.set(false);
        },
        error: (err) => {
          if (err?.status === 429) this.remainingToday.set(0);
          this.toast.error(errorDetail(err, 'Error al simular la compra'));
          this.simulating.set(false);
        },
      });
  }

  clearChat(): void {
    if (this.chatting()) return;
    this.messages.set([]);
  }

  sendMessage(): void {
    const text = this.chatInput.trim();
    if (!text || text.length > this.maxChars || this.isQuotaExceeded()) return;

    const history: ChatHistoryItem[] = this.messages()
      .slice(-6)
      .map((m) => ({ role: m.role, content: m.text }));

    this.messages.update((list) => [...list, { role: 'user', text }]);
    this.chatInput = '';
    this.chatting.set(true);

    this.api.chatWithAssistant(text, history).subscribe({
      next: (res) => {
        this.messages.update((list) => [...list, { role: 'assistant', text: res.reply, tools: res.tools_used }]);
        if (res.remaining_today !== undefined) this.remainingToday.set(res.remaining_today);
        if (res.daily_limit !== undefined) this.dailyLimit.set(res.daily_limit);
        this.chatting.set(false);
      },
      error: (err) => {
        if (err?.status === 429) this.remainingToday.set(0);
        this.toast.error(errorDetail(err, 'Error al consultar al asistente'));
        this.chatting.set(false);
      },
    });
  }
}
