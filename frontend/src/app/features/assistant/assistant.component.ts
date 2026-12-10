import { Component, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import type { AutoCategorizeResponse, PurchaseSimulationResponse } from '../../core/models/financial.models';
import { FinancialApiService } from '../../core/services/financial-api.service';
import { FinanceStore } from '../../core/state/finance.store';
import { ToastService } from '../../core/ui/toast.service';
import { errorDetail, formatMoney } from '../../core/utils/format';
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

  simItem = '';
  simAmount: number | null = null;
  simInstallments = 1;
  simMonth = '';
  readonly simulating = signal(false);
  readonly simResult = signal<PurchaseSimulationResponse | null>(null);
  readonly simLabels = ['Saldo', 'Flujo neto mensual'];
  readonly simSeries = computed<BarSeries[]>(() => {
    const s = this.simResult();
    if (!s) return [];
    return [
      { label: 'Actual', data: [Number(s.current_total_balance), Number(s.current_net_cash_flow)], color: 'primary' },
      {
        label: 'Proyectado',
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
    this.categorizing.set(true);
    this.api.autoCategorize().subscribe({
      next: (res) => {
        this.catResult.set(res);
        this.categorizing.set(false);
        if (res.categorized > 0) {
          this.toast.success(`${res.categorized} movimientos categorizados`);
          this.store.loadAll();
        }
      },
      error: (err) => {
        this.toast.error(errorDetail(err, 'Error al auto-categorizar'));
        this.categorizing.set(false);
      },
    });
  }

  runSimulation(): void {
    if (!this.simItem.trim() || !this.simAmount || this.simAmount <= 0) return;
    this.simulating.set(true);

    this.api
      .simulatePurchase({
        item_name: this.simItem.trim(),
        amount: this.simAmount,
        installments: this.simInstallments || 1,
        month_year: this.simMonth || undefined,
      })
      .subscribe({
        next: (res) => {
          this.simResult.set(res);
          this.simulating.set(false);
        },
        error: (err) => {
          this.toast.error(errorDetail(err, 'Error al simular la compra'));
          this.simulating.set(false);
        },
      });
  }

  sendMessage(): void {
    const text = this.chatInput.trim();
    if (!text || text.length > this.maxChars || this.isQuotaExceeded()) return;

    this.messages.update((list) => [...list, { role: 'user', text }]);
    this.chatInput = '';
    this.chatting.set(true);

    this.api.chatWithAssistant(text).subscribe({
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
