import { CommonModule } from '@angular/common';
import { Component, computed, inject, output, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';

import type {
  AutoCategorizeResponse,
  PurchaseSimulationResponse,
} from '../../core/models/financial.models';
import { FinancialApiService } from '../../core/services/financial-api.service';

interface ChatMessage {
  role: 'user' | 'assistant';
  text: string;
  tools?: string[];
}

@Component({
  selector: 'app-ai-assistant',
  standalone: true,
  imports: [CommonModule, FormsModule],
  template: `
    <section style="border:1px solid #e5e7eb; padding:16px; border-radius:8px; margin-bottom:20px;">
      <div
        style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:8px;"
      >
        <h3 style="margin:0;">Asistente IA (Kairos)</h3>
        @if (remainingToday() !== null) {
          <span
            style="font-size:12px; color:#4b5563; background:#f3f4f6; padding:2px 8px; border-radius:999px;"
          >
            Consultas restantes hoy: {{ remainingToday() }}
            @if (dailyLimit() !== null) {
              / {{ dailyLimit() }}
            }
          </span>
        }
        <button type="button" (click)="runAutoCategorize()" [disabled]="categorizing()">
          {{ categorizing() ? 'Clasificando...' : 'Auto-categorizar movimientos' }}
        </button>
      </div>

      @if (errorMsg()) {
        <p style="color:#dc2626; font-size:13px; margin-top:8px;">{{ errorMsg() }}</p>
      }

      @if (catResult(); as res) {
        <p
          style="font-size:13px; color:#15803d; background:#f0fdf4; padding:8px; border-radius:6px; margin-top:10px;"
        >
          Procesados: <strong>{{ res.processed }}</strong> | Categorizados:
          <strong>{{ res.categorized }}</strong> | Sin categoría:
          <strong>{{ res.uncategorized }}</strong>
        </p>
      }

      <!-- SIMULADOR DE COMPRAS -->
      <div style="margin-top:16px; border-top:1px solid #e5e7eb; padding-top:12px;">
        <h4 style="margin:0 0 10px 0;">Simulador de Compras</h4>
        <form
          (ngSubmit)="runSimulation()"
          style="display:flex; gap:8px; flex-wrap:wrap; align-items:center;"
        >
          <input [(ngModel)]="simItem" name="simItem" placeholder="Ej: Laptop, Celular" required />
          <input
            type="number"
            step="0.01"
            [(ngModel)]="simAmount"
            name="simAmount"
            placeholder="Monto ($)"
            required
            style="width:110px;"
          />
          <input
            type="number"
            min="1"
            max="36"
            [(ngModel)]="simInstallments"
            name="simInstallments"
            placeholder="Cuotas"
            required
            style="width:80px;"
          />
          <input
            type="month"
            [(ngModel)]="simMonth"
            name="simMonth"
            title="Mes de referencia (opcional)"
          />
          <button type="submit" [disabled]="simulating()">
            {{ simulating() ? 'Simulando...' : 'Simular' }}
          </button>
        </form>

        @if (simResult(); as sim) {
          <div
            style="margin-top:10px; padding:12px; border-radius:6px; font-size:13px;"
            [style.background]="
              sim.risk_level === 'high'
                ? '#fef2f2'
                : sim.risk_level === 'medium'
                  ? '#fffbeb'
                  : '#f0fdf4'
            "
            [style.border]="
              sim.risk_level === 'high'
                ? '1px solid #fecaca'
                : sim.risk_level === 'medium'
                  ? '1px solid #fde68a'
                  : '1px solid #bbf7d0'
            "
          >
            <div style="display:flex; justify-content:space-between; flex-wrap:wrap; gap:8px;">
              <strong
                >{{ sim.item_name }} (\${{ sim.total_amount }} en
                {{ sim.installments }} cuota(s))</strong
              >
              <span>
                Riesgo:
                <strong style="text-transform:uppercase;">{{ sim.risk_level }}</strong>
              </span>
            </div>
            <p style="margin:6px 0;">
              Impacto mensual: <strong>\${{ sim.monthly_impact }}</strong> | Saldo tras 1ra cuota:
              <strong>\${{ sim.balance_after_first_payment }}</strong> | Flujo proyectado:
              <strong>\${{ sim.projected_net_cash_flow }}</strong>
            </p>
            <p style="margin:6px 0 0 0;">{{ sim.recommendation }}</p>
          </div>
        }
      </div>

      <!-- CHAT CONVERSACIONAL -->
      <div style="margin-top:16px; border-top:1px solid #e5e7eb; padding-top:12px;">
        <h4 style="margin:0 0 10px 0;">Chat Financiero</h4>
        <div
          style="max-height:240px; overflow-y:auto; background:#f9fafb; border:1px solid #e5e7eb; border-radius:6px; padding:10px; margin-bottom:10px;"
        >
          @if (messages().length === 0) {
            <p style="font-size:13px; color:#6b7280; margin:0;">
              Pregunta sobre tus saldos, gastos del mes, presupuestos o metas.
            </p>
          } @else {
            @for (m of messages(); track $index) {
              <div style="margin-bottom:8px; font-size:13px;">
                <strong>{{ m.role === 'user' ? 'Tú' : 'Kairos' }}:</strong>
                <span> {{ m.text }}</span>
                @if (m.tools && m.tools.length > 0) {
                  <div style="font-size:11px; color:#6b7280;">
                    Tools usadas: {{ m.tools.join(', ') }}
                  </div>
                }
              </div>
            }
          }
        </div>

        <form (ngSubmit)="sendMessage()" style="display:flex; gap:8px;">
          <input
            [(ngModel)]="chatInput"
            name="chatInput"
            [attr.maxlength]="maxChars"
            [disabled]="chatting() || isQuotaExceeded()"
            placeholder="Ej: ¿Cómo van mis gastos y metas este mes?"
            style="flex:1;"
            required
          />
          <button type="submit" [disabled]="chatting() || isQuotaExceeded() || !chatInput.trim()">
            {{ chatting() ? 'Consultando...' : 'Enviar' }}
          </button>
          <div style="font-size:11px; color:#6b7280; text-align:right; margin-top:4px;">
            {{ chatInput.length }} / {{ maxChars }}
          </div>
        </form>
      </div>
    </section>
  `,
})
export class AiAssistantComponent {
  private readonly api = inject(FinancialApiService);

  readonly categorized = output<void>();

  readonly errorMsg = signal<string | null>(null);
  readonly maxChars = 500;
  readonly remainingToday = signal<number | null>(null);
  readonly dailyLimit = signal<number | null>(null);
  readonly isQuotaExceeded = computed(() => this.remainingToday() === 0);
  readonly categorizing = signal(false);
  readonly catResult = signal<AutoCategorizeResponse | null>(null);

  simItem = '';
  simAmount: number | null = null;
  simInstallments = 1;
  simMonth = '';
  readonly simulating = signal(false);
  readonly simResult = signal<PurchaseSimulationResponse | null>(null);

  chatInput = '';
  readonly chatting = signal(false);
  readonly messages = signal<ChatMessage[]>([]);

  runAutoCategorize(): void {
    this.errorMsg.set(null);
    this.categorizing.set(true);
    this.api.autoCategorize().subscribe({
      next: (res) => {
        this.catResult.set(res);
        this.categorizing.set(false);
        if (res.categorized > 0) {
          this.categorized.emit();
        }
      },
      error: (err) => {
        this.errorMsg.set(err?.error?.detail ?? 'Error al auto-categorizar');
        this.categorizing.set(false);
      },
    });
  }

  runSimulation(): void {
    if (!this.simItem.trim() || !this.simAmount || this.simAmount <= 0) return;
    this.errorMsg.set(null);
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
          this.errorMsg.set(err?.error?.detail ?? 'Error al simular la compra');
          this.simulating.set(false);
        },
      });
  }

  sendMessage(): void {
    const text = this.chatInput.trim();
    if (!text || text.length > this.maxChars || this.isQuotaExceeded()) return;

    this.errorMsg.set(null);
    this.messages.update((list) => [...list, { role: 'user', text }]);
    this.chatInput = '';
    this.chatting.set(true);

    this.api.chatWithAssistant(text).subscribe({
      next: (res) => {
        this.messages.update((list) => [
          ...list,
          { role: 'assistant', text: res.reply, tools: res.tools_used },
        ]);
        if (res.remaining_today !== undefined) {
          this.remainingToday.set(res.remaining_today);
        }
        if (res.daily_limit !== undefined) {
          this.dailyLimit.set(res.daily_limit);
        }
        this.chatting.set(false);
      },
      error: (err) => {
        if (err?.status === 429) {
          this.remainingToday.set(0);
        }
        this.errorMsg.set(err?.error?.detail ?? 'Error al consultar al asistente');
        this.chatting.set(false);
      },
    });
  }
}
