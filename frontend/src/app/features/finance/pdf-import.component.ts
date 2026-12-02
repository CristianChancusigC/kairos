import { CommonModule } from '@angular/common';
import { Component, inject, input, output, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import type { FinancialAccount, PaymentCard } from '../../core/models/financial.models';
import type { ParsedStatement } from '../../core/pdf/statement-parser.models';
import { StatementParserService } from '../../core/pdf/statement-parser.service';
import { FinancialApiService } from '../../core/services/financial-api.service';

@Component({
  selector: 'app-pdf-import',
  standalone: true,
  imports: [CommonModule, FormsModule],
  template: `
    <section style="border:1px solid #e5e7eb; padding:16px; border-radius:8px; margin-bottom:20px;">
      <h3>Importar Estado de Cuenta (PDF Local)</h3>
      <p style="font-size:13px; color:#4b5563;">
        El PDF se procesa y anonimiza localmente en tu navegador. Nunca se sube el archivo original.
      </p>

      <input type="file" accept="application/pdf" (change)="onFileSelected($event)" />

      @if (loading()) {
        <p>Procesando PDF localmente...</p>
      }

      @if (errorMsg()) {
        <div
          style="background:#fee2e2; color:#991b1b; padding:10px; border-radius:6px; margin-top:12px;"
        >
          {{ errorMsg() }}
        </div>
      }

      @if (successMsg()) {
        <div
          style="background:#dcfce7; color:#166534; padding:10px; border-radius:6px; margin-top:12px;"
        >
          {{ successMsg() }}
        </div>
      }

      @if (parsed(); as data) {
        <div style="margin-top:16px; padding:12px; background:#f9fafb; border-radius:6px;">
          <strong>Archivo:</strong> {{ fileName() }} · <strong>Plantilla:</strong>
          {{ data.parserName }} · <strong>Período:</strong> {{ data.statementPeriod }} ·
          <strong>Movimientos:</strong> {{ data.transactions.length }} · <strong>Hash:</strong>
          <code>{{ data.fileHash.slice(0, 12) }}...</code>
        </div>

        @if (data.transactions.length > 0) {
          <div style="display:flex; gap:10px; align-items:center; flex-wrap:wrap; margin-top:12px;">
            <label>
              <strong>Destino:</strong>
              <select [(ngModel)]="selectedTarget" style="margin-left:6px;">
                <option value="">Selecciona cuenta o tarjeta...</option>
                <optgroup label="Cuentas">
                  @for (acc of accounts(); track acc.id) {
                    <option [value]="'account:' + acc.id">
                      {{ acc.name }} ({{ acc.masked_number }})
                    </option>
                  }
                </optgroup>
                <optgroup label="Tarjetas">
                  @for (card of cards(); track card.id) {
                    <option [value]="'card:' + card.id">
                      {{ card.name }} ({{ card.masked_number }})
                    </option>
                  }
                </optgroup>
              </select>
            </label>

            <button (click)="confirmImport()" [disabled]="saving() || !selectedTarget">
              {{ saving() ? 'Importando...' : 'Confirmar e importar seleccionados' }}
            </button>
          </div>

          <table style="width:100%; border-collapse:collapse; margin-top:12px; font-size:14px;">
            <thead>
              <tr style="text-align:left; border-bottom:1px solid #d1d5db;">
                <th>Incluir</th>
                <th>Fecha</th>
                <th>Descripción (anonimizada)</th>
                <th>Tipo</th>
                <th>Monto</th>
              </tr>
            </thead>
            <tbody>
              @for (tx of data.transactions; track $index) {
                <tr style="border-bottom:1px solid #f3f4f6;">
                  <td><input type="checkbox" [(ngModel)]="tx.selected" /></td>
                  <td>{{ tx.transaction_date }}</td>
                  <td><input [(ngModel)]="tx.description" style="width:95%;" /></td>
                  <td>{{ tx.transaction_type }}</td>
                  <td>
                    <strong>\${{ tx.amount | number: '1.2-2' }}</strong>
                  </td>
                </tr>
              }
            </tbody>
          </table>
        } @else {
          <p style="color:#b45309; margin-top:12px;">
            No se extrajeron movimientos. Revisa las líneas detectadas abajo:
          </p>
          <pre
            style="max-height:200px; overflow:auto; font-size:11px; background:#111827; color:#e5e7eb; padding:8px;"
            >{{
              data.rawLinesPreview.join(
                '
'
              )
            }}</pre>
        }
      }
    </section>
  `,
})
export class PdfImportComponent {
  private readonly parserService = inject(StatementParserService);
  private readonly api = inject(FinancialApiService);

  readonly accounts = input<FinancialAccount[]>([]);
  readonly cards = input<PaymentCard[]>([]);
  readonly imported = output<void>();

  readonly fileName = signal<string | null>(null);
  readonly loading = signal(false);
  readonly saving = signal(false);
  readonly errorMsg = signal<string | null>(null);
  readonly successMsg = signal<string | null>(null);
  readonly parsed = signal<ParsedStatement | null>(null);

  selectedTarget = '';

  async onFileSelected(event: Event): Promise<void> {
    const inputEl = event.target as HTMLInputElement;
    const file = inputEl.files?.[0];
    if (!file) return;

    this.fileName.set(file.name);
    this.loading.set(true);
    this.errorMsg.set(null);
    this.successMsg.set(null);
    this.parsed.set(null);

    try {
      const result = await this.parserService.parsePdf(file);
      this.parsed.set(result);
    } catch (err) {
      this.errorMsg.set('Error al leer el PDF: ' + String(err));
    } finally {
      this.loading.set(false);
      inputEl.value = '';
    }
  }

  confirmImport(): void {
    const data = this.parsed();
    if (!data || !this.selectedTarget) return;

    const selected = data.transactions.filter((tx) => tx.selected);
    if (selected.length === 0) {
      this.errorMsg.set('Selecciona al menos un movimiento para importar.');
      return;
    }

    const [kind, id] = this.selectedTarget.split(':');

    const targetLabel =
      kind === 'account'
        ? (() => {
            const acc = this.accounts().find((a) => a.id === id);
            return acc ? `la cuenta ${acc.name} (${acc.masked_number})` : 'la cuenta seleccionada';
          })()
        : (() => {
            const card = this.cards().find((c) => c.id === id);
            return card
              ? `la tarjeta ${card.name} (${card.masked_number})`
              : 'la tarjeta seleccionada';
          })();
    this.saving.set(true);
    this.errorMsg.set(null);
    this.successMsg.set(null);

    this.api
      .importStatement({
        account_id: kind === 'account' ? id : null,
        card_id: kind === 'card' ? id : null,
        file_hash: data.fileHash,
        statement_period: data.statementPeriod,
        transactions: selected.map(({ selected: _s, ...rest }) => rest),
      })
      .subscribe({
        next: (res) => {
          this.saving.set(false);
          this.successMsg.set(
            `Importación completada en ${targetLabel}: ${res.records_imported} guardados, ${res.records_skipped} omitidos por duplicado.`,
          );
          this.parsed.set(null);
          this.imported.emit();
        },
        error: (err) => {
          this.saving.set(false);
          this.errorMsg.set(err?.error?.detail ?? 'Error al importar el estado de cuenta');
        },
      });
  }
}
