import { Component, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import type { Transaction } from '../../core/models/financial.models';
import { FinancialApiService } from '../../core/services/financial-api.service';
import { FinanceStore } from '../../core/state/finance.store';
import { ConfirmService } from '../../core/ui/confirm.service';
import { ToastService } from '../../core/ui/toast.service';
import { errorDetail, formatMoney } from '../../core/utils/format';
import {
  DataTableComponent,
  TableColumn,
  TableFilter,
} from '../../shared/components/data-table/data-table.component';
import { ModalComponent } from '../../shared/components/modal/modal.component';

@Component({
  selector: 'app-transactions',
  imports: [FormsModule, DataTableComponent, ModalComponent],
  templateUrl: './transactions.component.html',
})
export class TransactionsComponent {
  private readonly api = inject(FinancialApiService);
  private readonly toast = inject(ToastService);
  private readonly confirmService = inject(ConfirmService);
  protected readonly store = inject(FinanceStore);
  protected readonly money = formatMoney;

  readonly dialogOpen = signal(false);
  readonly saving = signal(false);

  readonly columns: TableColumn[] = [
    { key: 'date', label: 'Fecha' },
    { key: 'origin', label: 'Origen' },
    { key: 'description', label: 'Descripción' },
    { key: 'category', label: 'Categoría' },
    { key: 'type', label: 'Tipo' },
    { key: 'amount', label: 'Monto', align: 'right' },
  ];

  readonly filters = computed<TableFilter<Transaction>[]>(() => [
    {
      key: 'type',
      label: 'Tipo',
      options: [
        { value: 'income', label: 'Ingreso' },
        { value: 'expense', label: 'Gasto' },
      ],
      predicate: (tx, v) => (v === 'income' ? this.isIncome(tx) : !this.isIncome(tx)),
    },
    {
      key: 'origin',
      label: 'Cuenta / tarjeta',
      options: [
        ...this.store.accounts().map((a) => ({ value: 'account:' + a.id, label: `${a.name} (${a.masked_number})` })),
        ...this.store.cards().map((c) => ({ value: 'card:' + c.id, label: `${c.name} (${c.masked_number})` })),
      ],
      predicate: (tx, v) => {
        const [kind, id] = v.split(':');
        return kind === 'account' ? tx.account_id === id : tx.card_id === id;
      },
    },
    {
      key: 'category',
      label: 'Categoría',
      options: [
        { value: 'none', label: 'Sin categoría' },
        ...this.store.categories().map((c) => ({ value: c.id, label: c.name })),
      ],
      predicate: (tx, v) => (v === 'none' ? !tx.category_id : tx.category_id === v),
    },
  ]);

  readonly searchText = (tx: Transaction): string => `${tx.description} ${this.origin(tx)}`;
  readonly dateField = (tx: Transaction): string => tx.transaction_date;

  txAccountId = '';
  txType: 'income' | 'expense' = 'expense';
  txDate = new Date().toISOString().slice(0, 10);
  txDesc = '';
  txAmount = 0;

  constructor() {
    this.store.ensureLoaded();
  }

  isIncome(tx: Transaction): boolean {
    return tx.transaction_type === 'income' || tx.transaction_type === 'transfer_in';
  }

  typeLabel(tx: Transaction): string {
    return { income: 'Ingreso', expense: 'Gasto', transfer_in: 'Transferencia (entrada)', transfer_out: 'Transferencia (salida)' }[tx.transaction_type];
  }

  origin(tx: Transaction): string {
    if (tx.account_id) {
      const acc = this.store.accounts().find((a) => a.id === tx.account_id);
      return acc ? `${acc.name} (${acc.masked_number})` : 'Cuenta';
    }
    if (tx.card_id) {
      const card = this.store.cards().find((c) => c.id === tx.card_id);
      return card ? `${card.name} (${card.masked_number})` : 'Tarjeta';
    }
    return '—';
  }

  add(): void {
    if (!this.txAccountId || !this.txDesc.trim() || this.txAmount <= 0) return;
    this.saving.set(true);
    this.api
      .createTransaction({
        account_id: this.txAccountId,
        transaction_type: this.txType,
        transaction_date: this.txDate,
        description: this.txDesc,
        amount: Number(this.txAmount),
        currency: 'USD',
      })
      .subscribe({
        next: () => {
          this.txDesc = '';
          this.txAmount = 0;
          this.saving.set(false);
          this.dialogOpen.set(false);
          this.toast.success('Movimiento registrado');
          this.store.loadAll();
        },
        error: (err) => {
          this.saving.set(false);
          this.toast.error(errorDetail(err, 'Error al registrar movimiento'));
        },
      });
  }

  readonly rowId = (tx: Transaction): string => tx.id;
  readonly selectedIds = signal<string[]>([]);
  readonly deleting = signal(false);

  async removeSelected(): Promise<void> {
    const ids = this.selectedIds();
    if (ids.length === 0) return;
    const ok = await this.confirmService.confirm({
      title: ids.length === 1 ? 'Eliminar movimiento' : `Eliminar ${ids.length} movimientos`,
      message: 'Se revertirá su efecto en el saldo de las cuentas. Esta acción no se puede deshacer.',
      confirmLabel: 'Eliminar',
      destructive: true,
    });
    if (!ok) return;
    this.deleting.set(true);
    this.api.deleteTransactions(ids).subscribe({
      next: (res) => {
        this.deleting.set(false);
        this.selectedIds.set([]);
        this.toast.success(res.deleted === 1 ? 'Movimiento eliminado' : `${res.deleted} movimientos eliminados`);
        this.store.loadAll();
      },
      error: (err) => {
        this.deleting.set(false);
        this.toast.error(errorDetail(err, 'Error al eliminar movimientos'));
      },
    });
  }

  assignCategory(txId: string, categoryId: string): void {
    this.api.updateTransactionCategory(txId, categoryId || null).subscribe({
      next: () => this.store.loadAll(),
      error: (err) => this.toast.error(errorDetail(err, 'Error al asignar categoría')),
    });
  }
}
