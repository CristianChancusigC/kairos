import { DecimalPipe } from '@angular/common';
import { Component, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import type { ParsedStatement } from '../../core/pdf/statement-parser.models';
import { StatementParserService } from '../../core/pdf/statement-parser.service';
import { FinancialApiService } from '../../core/services/financial-api.service';
import { FinanceStore } from '../../core/state/finance.store';
import { ToastService } from '../../core/ui/toast.service';
import { errorDetail } from '../../core/utils/format';

@Component({
  selector: 'app-pdf-import',
  imports: [FormsModule, DecimalPipe],
  templateUrl: './pdf-import.component.html',
})
export class PdfImportComponent {
  private readonly parserService = inject(StatementParserService);
  private readonly api = inject(FinancialApiService);
  private readonly toast = inject(ToastService);
  protected readonly store = inject(FinanceStore);

  readonly fileName = signal<string | null>(null);
  readonly loading = signal(false);
  readonly saving = signal(false);
  readonly parsed = signal<ParsedStatement | null>(null);

  selectedTarget = '';

  constructor() {
    this.store.ensureLoaded();
  }

  async onFileSelected(event: Event): Promise<void> {
    const inputEl = event.target as HTMLInputElement;
    const file = inputEl.files?.[0];
    if (!file) return;

    this.fileName.set(file.name);
    this.loading.set(true);
    this.parsed.set(null);

    try {
      this.parsed.set(await this.parserService.parsePdf(file));
    } catch (err) {
      this.toast.error('Error al leer el PDF: ' + String(err));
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
      this.toast.error('Selecciona al menos un movimiento para importar.');
      return;
    }

    const [kind, id] = this.selectedTarget.split(':');
    const targetLabel =
      kind === 'account'
        ? (() => {
            const acc = this.store.accounts().find((a) => a.id === id);
            return acc ? `la cuenta ${acc.name} (${acc.masked_number})` : 'la cuenta seleccionada';
          })()
        : (() => {
            const card = this.store.cards().find((c) => c.id === id);
            return card ? `la tarjeta ${card.name} (${card.masked_number})` : 'la tarjeta seleccionada';
          })();
    this.saving.set(true);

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
          this.toast.success(
            `Importación completada en ${targetLabel}: ${res.records_imported} guardados, ${res.records_skipped} omitidos por duplicado.`,
          );
          this.parsed.set(null);
          this.store.loadAll();
        },
        error: (err) => {
          this.saving.set(false);
          this.toast.error(errorDetail(err, 'Error al importar el estado de cuenta'));
        },
      });
  }
}
