import { DecimalPipe } from '@angular/common';
import { HttpErrorResponse } from '@angular/common/http';
import { Component, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { firstValueFrom } from 'rxjs';
import type { BalanceImpactMode, FinancialAccount, PaymentCard } from '../../core/models/financial.models';
import { PiiAnonymizerService } from '../../core/pdf/pii-anonymizer.service';
import {
  isGenericStatementGloss,
  type ParsedStatement,
  type ParsedTransaction,
} from '../../core/pdf/statement-parser.models';
import { StatementParserService } from '../../core/pdf/statement-parser.service';
import { FinancialApiService } from '../../core/services/financial-api.service';
import { FinanceStore } from '../../core/state/finance.store';
import { ToastService } from '../../core/ui/toast.service';
import { errorDetail } from '../../core/utils/format';

export type BatchItemStatus =
  | 'ready'
  | 'empty'
  | 'parse-error'
  | 'importing'
  | 'imported'
  | 'duplicate'
  | 'error';

export interface BatchImportItem {
  id: string;
  fileName: string;
  parsed: ParsedStatement | null;
  /** Vacío significa heredar `globalTarget`; si tiene valor, sobrescribe solo este archivo. */
  target: string;
  included: boolean;
  expanded: boolean;
  status: BatchItemStatus;
  errorMessage?: string;
  result?: {
    imported: number;
    skipped: number;
    balanceUpdated?: number;
    historical?: number;
    needsReview?: number;
    pdfClosingBalance?: number | null;
    accountBalanceAfter?: number | null;
    balanceDiscrepancy?: number | null;
  };
}

@Component({
  selector: 'app-pdf-import',
  imports: [FormsModule, DecimalPipe],
  templateUrl: './pdf-import.component.html',
})
export class PdfImportComponent {
  private readonly parserService = inject(StatementParserService);
  private readonly anonymizer = inject(PiiAnonymizerService);
  private readonly api = inject(FinancialApiService);
  private readonly toast = inject(ToastService);
  protected readonly store = inject(FinanceStore);

  readonly items = signal<BatchImportItem[]>([]);
  readonly dragging = signal(false);
  readonly useAiFallback = signal(true);
  readonly analyzingAiId = signal<string | null>(null);

  readonly parsing = signal(false);
  readonly parseCurrent = signal(0);
  readonly parseTotal = signal(0);
  readonly parsingFileName = signal<string | null>(null);

  readonly saving = signal(false);
  readonly importCurrent = signal(0);
  readonly importTotal = signal(0);

  readonly selectedBankId = signal('');
  readonly globalTarget = signal('');
  readonly balanceImpactMode = signal<BalanceImpactMode>('auto');

  readonly balanceImpactHint = computed(() => {
    switch (this.balanceImpactMode()) {
      case 'none':
        return 'Ningún movimiento de este lote modificará el saldo actual de tus cuentas (ideal para PDFs históricos).';
      case 'all':
        return 'Todos los movimientos importados en cuentas sumarán o restarán al saldo actual, sin importar su fecha.';
      default:
        return 'Solo los movimientos desde la fecha de referencia del saldo de cada cuenta actualizarán su saldo; los anteriores van solo a historial.';
    }
  });

  readonly bankNames = computed(() => new Map(this.store.banks().map((b) => [b.id, b.name])));

  readonly filteredAccounts = computed(() => {
    const bankId = this.selectedBankId();
    const list = this.store.accounts();
    return bankId ? list.filter((a) => a.bank_id === bankId) : list;
  });

  readonly filteredCards = computed(() => {
    const bankId = this.selectedBankId();
    const list = this.store.cards();
    return bankId ? list.filter((c) => c.bank_id === bankId) : list;
  });

  readonly busy = computed(() => this.parsing() || this.saving() || this.analyzingAiId() !== null);

  readonly parsePercent = computed(() => {
    const total = this.parseTotal();
    return total > 0 ? Math.round((this.parseCurrent() / total) * 100) : 0;
  });

  readonly importPercent = computed(() => {
    const total = this.importTotal();
    return total > 0 ? Math.round((this.importCurrent() / total) * 100) : 0;
  });

  readonly stats = computed(() => {
    const all = this.items();
    let readyFiles = 0;
    let selectedMovements = 0;
    let importedFiles = 0;
    let duplicateFiles = 0;
    let errorFiles = 0;
    let missingTargetFiles = 0;
    const global = this.globalTarget();

    for (const item of all) {
      if (item.status === 'imported') importedFiles++;
      else if (item.status === 'duplicate') duplicateFiles++;
      else if (item.status === 'error' || item.status === 'parse-error') errorFiles++;

      if (this.isImportable(item) && item.included) {
        const selectedCount = this.selectedTxCount(item);
        if (selectedCount > 0) {
          readyFiles++;
          selectedMovements += selectedCount;
          if (!(item.target || global)) {
            missingTargetFiles++;
          }
        }
      }
    }

    return {
      totalFiles: all.length,
      readyFiles,
      selectedMovements,
      importedFiles,
      duplicateFiles,
      errorFiles,
      missingTargetFiles,
    };
  });

  readonly canImport = computed(() => {
    const s = this.stats();
    return !this.busy() && s.readyFiles > 0 && s.missingTargetFiles === 0;
  });

  readonly hasFinishedItems = computed(() =>
    this.items().some((i) => i.status === 'imported' || i.status === 'duplicate'),
  );

  readonly hasCustomTargets = computed(() =>
    this.items().some((i) => this.isImportable(i) && Boolean(i.target)),
  );

  isTargetInCurrentFilter(target: string): boolean {
    if (!target) return true;
    const [kind, id] = target.split(':');
    return kind === 'account'
      ? this.filteredAccounts().some((a) => a.id === id)
      : this.filteredCards().some((c) => c.id === id);
  }

  private seq = 0;

  constructor() {
    this.store.ensureLoaded();
  }

  accountLabel(acc: FinancialAccount): string {
    const bank = this.bankNames().get(acc.bank_id);
    return bank ? `${bank} · ${acc.name} (${acc.masked_number})` : `${acc.name} (${acc.masked_number})`;
  }

  cardLabel(card: PaymentCard): string {
    const bank = this.bankNames().get(card.bank_id);
    return bank ? `${bank} · ${card.name} (${card.masked_number})` : `${card.name} (${card.masked_number})`;
  }

  targetDisplayLabel(target: string): string {
    if (!target) return '';
    const [kind, id] = target.split(':');
    if (kind === 'account') {
      const acc = this.store.accounts().find((a) => a.id === id);
      return acc ? this.accountLabel(acc) : 'Cuenta seleccionada';
    }
    const card = this.store.cards().find((c) => c.id === id);
    return card ? this.cardLabel(card) : 'Tarjeta seleccionada';
  }

  onBankFilterChange(bankId: string): void {
    this.selectedBankId.set(bankId);
    const current = this.globalTarget();
    if (!current || !bankId) return;

    const [kind, id] = current.split(':');
    const stillVisible =
      kind === 'account'
        ? this.filteredAccounts().some((a) => a.id === id)
        : this.filteredCards().some((c) => c.id === id);

    if (!stillVisible) {
      this.globalTarget.set('');
    }
  }

  applyGlobalTargetToAll(): void {
    const target = this.globalTarget();
    if (!target) return;
    this.items.update((list) =>
      list.map((item) => (this.isImportable(item) ? { ...item, target: '' } : item)),
    );
    this.toast.success('Destino aplicado a todos los archivos pendientes.');
  }

  onDragOver(event: DragEvent): void {
    event.preventDefault();
    if (!this.busy()) this.dragging.set(true);
  }

  onDragLeave(event: DragEvent): void {
    event.preventDefault();
    this.dragging.set(false);
  }

  async onDrop(event: DragEvent): Promise<void> {
    event.preventDefault();
    this.dragging.set(false);
    if (this.busy()) return;

    const files = Array.from(event.dataTransfer?.files ?? []);
    if (files.length > 0) {
      await this.processFiles(files);
    }
  }

  async onFilesSelected(event: Event): Promise<void> {
    const inputEl = event.target as HTMLInputElement;
    const files = Array.from(inputEl.files ?? []);
    inputEl.value = '';
    if (files.length === 0) return;

    await this.processFiles(files);
  }

  async processFiles(rawFiles: File[]): Promise<void> {
    const pdfFiles = rawFiles.filter(
      (f) => f.type === 'application/pdf' || f.name.toLowerCase().endsWith('.pdf'),
    );
    const ignoredCount = rawFiles.length - pdfFiles.length;
    if (ignoredCount > 0) {
      this.toast.error(`Se omitieron ${ignoredCount} archivo(s) porque no son PDF.`);
    }
    if (pdfFiles.length === 0) return;

    this.parsing.set(true);
    this.parseCurrent.set(0);
    this.parseTotal.set(pdfFiles.length);
    this.parsingFileName.set(null);

    const existingHashes = new Set(
      this.items()
        .map((item) => item.parsed?.fileHash)
        .filter((h): h is string => Boolean(h)),
    );

    const newItems: BatchImportItem[] = [];
    let skippedDuplicatesInSelection = 0;

    try {
      for (let i = 0; i < pdfFiles.length; i++) {
        const file = pdfFiles[i];
        this.parseCurrent.set(i + 1);
        this.parsingFileName.set(file.name);

        try {
          let parsed = await this.parserService.parsePdf(file);
          if (existingHashes.has(parsed.fileHash)) {
            skippedDuplicatesInSelection++;
            continue;
          }
          existingHashes.add(parsed.fileHash);

          let aiError: string | undefined;
          if (
            parsed.transactions.length === 0 &&
            this.useAiFallback() &&
            (parsed.sanitizedLines?.length ?? 0) > 0
          ) {
            try {
              parsed = await this.parseWithAi(file.name, parsed);
            } catch (err) {
              aiError = errorDetail(err, 'No se pudo analizar con IA.');
            }
          }

          const hasTx = parsed.transactions.length > 0;
          newItems.push({
            id: `pdf-${++this.seq}`,
            fileName: file.name,
            parsed,
            target: '',
            included: hasTx,
            expanded: false,
            status: hasTx ? 'ready' : 'empty',
            errorMessage: hasTx
              ? undefined
              : aiError || 'No se detectaron movimientos con las plantillas compatibles.',
          });
        } catch (err) {
          newItems.push({
            id: `pdf-${++this.seq}`,
            fileName: file.name,
            parsed: null,
            target: '',
            included: false,
            expanded: false,
            status: 'parse-error',
            errorMessage: 'Error al leer el PDF: ' + String(err),
          });
        }
      }

      if (newItems.length > 0) {
        this.items.update((prev) => {
          const combined = [...prev, ...newItems];
          // Si es un único archivo en la cola, lo expandimos automáticamente para mantener el flujo rápido.
          if (combined.length === 1 && combined[0].status === 'ready') {
            combined[0] = { ...combined[0], expanded: true };
          }
          return combined;
        });
      }

      if (skippedDuplicatesInSelection > 0) {
        this.toast.error(
          `Se omitieron ${skippedDuplicatesInSelection} archivo(s) repetido(s) que ya estaban en la cola.`,
        );
      }
    } finally {
      this.parsing.set(false);
      this.parsingFileName.set(null);
    }
  }

  canAnalyzeItemWithAi(item: BatchImportItem): boolean {
    return (
      item.status === 'empty' &&
      Boolean(item.parsed?.sanitizedLines && item.parsed.sanitizedLines.length > 0)
    );
  }

  async analyzeItemWithAi(item: BatchImportItem): Promise<void> {
    if (this.busy() || !item.parsed || !this.canAnalyzeItemWithAi(item)) return;

    this.analyzingAiId.set(item.id);
    try {
      const updatedParsed = await this.parseWithAi(item.fileName, item.parsed);
      const hasTx = updatedParsed.transactions.length > 0;
      this.patchItem(item.id, {
        parsed: updatedParsed,
        status: hasTx ? 'ready' : 'empty',
        included: hasTx,
        expanded: hasTx,
        errorMessage: hasTx
          ? undefined
          : 'La IA tampoco detectó movimientos en las líneas anonimizadas.',
      });
      if (hasTx) {
        this.toast.success(
          `IA extrajo ${updatedParsed.transactions.length} movimiento(s) de ${item.fileName}.`,
        );
      } else {
        this.toast.error(`No se encontraron movimientos con IA en ${item.fileName}.`);
      }
    } catch (err) {
      this.toast.error(errorDetail(err, 'No se pudo analizar el PDF con IA'));
    } finally {
      this.analyzingAiId.set(null);
    }
  }

  private async parseWithAi(fileName: string, base: ParsedStatement): Promise<ParsedStatement> {
    const lines = base.sanitizedLines ?? [];
    if (lines.length === 0) return base;

    const res = await firstValueFrom(this.api.parseStatementWithAi(fileName, lines));
    const txs: ParsedTransaction[] = (res.transactions ?? [])
      .map((tx) => {
        const sanitized = this.anonymizer.sanitizeDescription(tx.description);
        const description = (sanitized || tx.description || 'Movimiento').trim().slice(0, 255);
        const amount = Math.round(Number(tx.amount) * 100) / 100;
        const generic = tx.transaction_type !== 'card_payment' && isGenericStatementGloss(description);
        return {
          transaction_date: tx.transaction_date,
          description,
          amount,
          transaction_type: tx.transaction_type,
          reference_number: tx.reference_number ? tx.reference_number.slice(0, 64) : null,
          installment_current: tx.installment_current ?? null,
          installment_total: tx.installment_total ?? null,
          selected: true,
          isGenericGloss: generic,
          needs_review: generic,
        };
      })
      .filter((tx) => Number.isFinite(tx.amount) && tx.amount > 0);

    const openBal =
      res.opening_balance !== null && res.opening_balance !== undefined
        ? Number(res.opening_balance)
        : base.openingBalance ?? null;
    const closeBal =
      res.closing_balance !== null && res.closing_balance !== undefined
        ? Number(res.closing_balance)
        : base.closingBalance ?? null;

    return {
      ...base,
      parserName: txs.length > 0 ? 'IA (anonimizado)' : base.parserName,
      statementPeriod: res.statement_period || base.statementPeriod,
      openingBalance: Number.isFinite(openBal as number) ? openBal : null,
      closingBalance: Number.isFinite(closeBal as number) ? closeBal : null,
      transactions: txs,
    };
  }

  onTxTypeChange(tx: ParsedTransaction): void {
    if (tx.transaction_type === 'transfer_out' || tx.transaction_type === 'transfer_in') {
      tx.needs_review = false;
    } else {
      tx.counterpart_account_id = null;
      tx.needs_review = tx.transaction_type !== 'card_payment' && Boolean(tx.isGenericGloss);
    }
    this.touchItems();
  }

  counterpartAccountsFor(item: BatchImportItem): FinancialAccount[] {
    const effectiveTarget = item.target || this.globalTarget();
    const [kind, id] = effectiveTarget ? effectiveTarget.split(':') : ['', ''];
    const excludeId = kind === 'account' ? id : '';
    return this.store.accounts().filter((a) => a.id !== excludeId);
  }

  hasBalanceDiscrepancy(item: BatchImportItem): boolean {
    const d = item.result?.balanceDiscrepancy;
    return d !== null && d !== undefined && Math.abs(d) > 0.02;
  }

  isBalanceMatched(item: BatchImportItem): boolean {
    const d = item.result?.balanceDiscrepancy;
    return d !== null && d !== undefined && Math.abs(d) <= 0.02;
  }

  isImportable(item: BatchImportItem): boolean {
    return item.status === 'ready' || item.status === 'error';
  }

  selectedTxCount(item: BatchImportItem): number {
    return item.parsed?.transactions.filter((tx) => tx.selected).length ?? 0;
  }

  allTxSelected(item: BatchImportItem): boolean {
    const txs = item.parsed?.transactions ?? [];
    return txs.length > 0 && txs.every((tx) => tx.selected);
  }

  toggleAllTx(item: BatchImportItem, checked: boolean): void {
    if (!item.parsed) return;
    for (const tx of item.parsed.transactions) {
      tx.selected = checked;
    }
    this.touchItems();
  }

  onTxSelectionChange(): void {
    this.touchItems();
  }

  toggleIncluded(id: string, checked: boolean): void {
    this.items.update((list) =>
      list.map((item) => (item.id === id ? { ...item, included: checked } : item)),
    );
  }

  setItemTarget(id: string, target: string): void {
    this.items.update((list) =>
      list.map((item) => (item.id === id ? { ...item, target } : item)),
    );
  }

  toggleExpanded(id: string): void {
    this.items.update((list) =>
      list.map((item) => (item.id === id ? { ...item, expanded: !item.expanded } : item)),
    );
  }

  removeItem(id: string): void {
    if (this.busy()) return;
    this.items.update((list) => list.filter((item) => item.id !== id));
  }

  clearCompleted(): void {
    if (this.busy()) return;
    this.items.update((list) =>
      list.filter((item) => item.status !== 'imported' && item.status !== 'duplicate'),
    );
  }

  clearAll(): void {
    if (this.busy()) return;
    this.items.set([]);
  }

  async confirmBatchImport(): Promise<void> {
    if (this.busy()) return;

    const global = this.globalTarget();
    const candidates = this.items().filter(
      (item) => this.isImportable(item) && item.included && this.selectedTxCount(item) > 0,
    );

    if (candidates.length === 0) {
      this.toast.error('Selecciona al menos un archivo con movimientos para importar.');
      return;
    }

    const withoutTarget = candidates.filter((item) => !(item.target || global));
    if (withoutTarget.length > 0) {
      this.toast.error(
        'Selecciona una cuenta o tarjeta destino (para el lote o por archivo) antes de importar.',
      );
      return;
    }

    this.saving.set(true);
    this.importCurrent.set(0);
    this.importTotal.set(candidates.length);

    let importedFiles = 0;
    let totalSavedTx = 0;
    let totalSkippedTx = 0;
    let duplicateFiles = 0;
    let failedFiles = 0;

    try {
      for (let i = 0; i < candidates.length; i++) {
        const current = candidates[i];
        const parsed = current.parsed;
        if (!parsed) continue;

        const effectiveTarget = current.target || global;
        const [kind, id] = effectiveTarget.split(':');
        const selectedTxs = parsed.transactions.filter((tx) => tx.selected);

        this.importCurrent.set(i + 1);
        this.patchItem(current.id, { status: 'importing', errorMessage: undefined });

        try {
          const res = await firstValueFrom(
            this.api.importStatement({
              account_id: kind === 'account' ? id : null,
              card_id: kind === 'card' ? id : null,
              file_hash: parsed.fileHash,
              statement_period: parsed.statementPeriod,
              period_start: parsed.periodStart ?? null,
              period_end: parsed.periodEnd ?? null,
              opening_balance: parsed.openingBalance ?? null,
              closing_balance: parsed.closingBalance ?? null,
              minimum_payment: parsed.minimumPayment ?? null,
              payment_due_date: parsed.paymentDueDate ?? null,
              balance_impact_mode: this.balanceImpactMode(),
              transactions: selectedTxs.map(
                ({ selected: _s, isGenericGloss: _g, ...rest }) => rest,
              ),
            }),
          );

          importedFiles++;
          totalSavedTx += res.records_imported;
          totalSkippedTx += res.records_skipped;

          const pdfClose =
            res.pdf_closing_balance !== null && res.pdf_closing_balance !== undefined
              ? Number(res.pdf_closing_balance)
              : null;
          const accAfter =
            res.account_balance_after !== null && res.account_balance_after !== undefined
              ? Number(res.account_balance_after)
              : null;
          const disc =
            res.balance_discrepancy !== null && res.balance_discrepancy !== undefined
              ? Number(res.balance_discrepancy)
              : null;

          this.patchItem(current.id, {
            status: 'imported',
            included: false,
            expanded: false,
            result: {
              imported: res.records_imported,
              skipped: res.records_skipped,
              balanceUpdated: res.balance_updated_count ?? 0,
              historical: res.historical_count ?? 0,
              needsReview: res.needs_review_count ?? 0,
              pdfClosingBalance: pdfClose,
              accountBalanceAfter: accAfter,
              balanceDiscrepancy: disc,
            },
          });
        } catch (err) {
          if (err instanceof HttpErrorResponse && err.status === 409) {
            duplicateFiles++;
            this.patchItem(current.id, {
              status: 'duplicate',
              included: false,
              expanded: false,
              errorMessage: errorDetail(err, 'Este estado de cuenta ya fue importado previamente.'),
            });
          } else {
            failedFiles++;
            this.patchItem(current.id, {
              status: 'error',
              errorMessage: errorDetail(err, 'Error al importar el estado de cuenta.'),
            });
          }
        }
      }

      if (importedFiles > 0) {
        this.store.loadAll();
      }

      const parts: string[] = [];
      if (importedFiles > 0) {
        parts.push(
          `${importedFiles} archivo(s) importado(s) (${totalSavedTx} movs. guardados, ${totalSkippedTx} duplicados omitidos)`,
        );
      }
      if (duplicateFiles > 0) {
        parts.push(`${duplicateFiles} ya existía(n)`);
      }
      if (failedFiles > 0) {
        parts.push(`${failedFiles} con error`);
      }

      const summaryMsg = `Lote finalizado: ${parts.join(' · ')}.`;
      if (failedFiles > 0 && importedFiles === 0) {
        this.toast.error(summaryMsg);
      } else {
        this.toast.success(summaryMsg);
      }
    } finally {
      this.saving.set(false);
    }
  }

  private patchItem(id: string, patch: Partial<BatchImportItem>): void {
    this.items.update((list) =>
      list.map((item) => (item.id === id ? { ...item, ...patch } : item)),
    );
  }

  private touchItems(): void {
    this.items.update((list) => [...list]);
  }
}
