import { Component, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import type { FinancialAccount, PaymentCard, Transaction } from '../../core/models/financial.models';
import { FinancialApiService } from '../../core/services/financial-api.service';
import { FinanceStore } from '../../core/state/finance.store';
import { ConfirmService } from '../../core/ui/confirm.service';
import { ToastService } from '../../core/ui/toast.service';
import { errorDetail, formatMoney, localTodayIso } from '../../core/utils/format';
import {
  DataTableComponent,
  TableColumn,
  TableFilter,
} from '../../shared/components/data-table/data-table.component';
import { IconComponent } from '../../shared/components/icon/icon.component';
import { ModalComponent } from '../../shared/components/modal/modal.component';
import { NumericOnlyDirective } from '../../shared/directives/numeric-only.directive';

@Component({
  selector: 'app-transactions',
  imports: [FormsModule, DataTableComponent, IconComponent, ModalComponent, NumericOnlyDirective],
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

  readonly bankNames = computed(() => new Map(this.store.banks().map((b) => [b.id, b.name])));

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
      key: 'bank',
      label: 'Banco',
      options: this.store.banks().map((b) => ({ value: b.id, label: b.name })),
      predicate: (tx, v) => this.bankOf(tx) === v,
    },
    {
      key: 'account',
      label: 'Cuenta',
      options: (values) =>
        this.store
          .accounts()
          .filter((a) => !values['bank'] || a.bank_id === values['bank'])
          .map((a) => ({ value: a.id, label: this.accountLabel(a) })),
      predicate: (tx, v) => tx.account_id === v,
    },
    {
      key: 'card',
      label: 'Tarjeta',
      options: (values) =>
        this.store
          .cards()
          .filter((c) => !values['bank'] || c.bank_id === values['bank'])
          .map((c) => ({ value: c.id, label: this.cardLabel(c) })),
      predicate: (tx, v) => tx.card_id === v,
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

  // Filtros y selección de cuenta/tarjeta en el modal "Registrar movimiento"
  readonly txBankFilterId = signal('');
  readonly txOriginKind = signal<'all' | 'account' | 'card'>('all');
  txTarget = '';
  txType: 'income' | 'expense' = 'expense';
  txDate = localTodayIso();
  txDesc = '';
  txAmount = 0;
  txAffectsBalance = true;

  readonly modalAccounts = computed(() => {
    if (this.txOriginKind() === 'card') return [];
    const bankId = this.txBankFilterId();
    const list = this.store.accounts();
    return bankId ? list.filter((a) => a.bank_id === bankId) : list;
  });

  readonly modalCards = computed(() => {
    if (this.txOriginKind() === 'account') return [];
    const bankId = this.txBankFilterId();
    const list = this.store.cards();
    return bankId ? list.filter((c) => c.bank_id === bankId) : list;
  });

  constructor() {
    this.store.ensureLoaded();
  }

  openNewDialog(): void {
    this.txDate = localTodayIso();
    this.txAffectsBalance = true;
    this.dialogOpen.set(true);
  }

  accountLabel(acc: FinancialAccount): string {
    const bank = this.bankNames().get(acc.bank_id);
    return bank ? `${bank} · ${acc.name} (${acc.masked_number})` : `${acc.name} (${acc.masked_number})`;
  }

  cardLabel(card: PaymentCard): string {
    const bank = this.bankNames().get(card.bank_id);
    return bank ? `${bank} · ${card.name} (${card.masked_number})` : `${card.name} (${card.masked_number})`;
  }

  onModalBankFilterChange(bankId: string): void {
    this.txBankFilterId.set(bankId);
    this.clearTargetIfHidden();
  }

  onModalKindFilterChange(kind: 'all' | 'account' | 'card'): void {
    this.txOriginKind.set(kind);
    this.clearTargetIfHidden();
  }

  private clearTargetIfHidden(): void {
    if (!this.txTarget) return;
    const [kind, id] = this.txTarget.split(':');
    const stillVisible =
      kind === 'account'
        ? this.modalAccounts().some((a) => a.id === id)
        : this.modalCards().some((c) => c.id === id);
    if (!stillVisible) {
      this.txTarget = '';
    }
  }

  isIncome(tx: Transaction): boolean {
    return tx.transaction_type === 'income' || tx.transaction_type === 'transfer_in';
  }

  typeLabel(tx: Transaction): string {
    return { income: 'Ingreso', expense: 'Gasto', transfer_in: 'Transferencia (entrada)', transfer_out: 'Transferencia (salida)' }[tx.transaction_type];
  }

  bankOf(tx: Transaction): string | undefined {
    if (tx.account_id) return this.store.accounts().find((a) => a.id === tx.account_id)?.bank_id;
    if (tx.card_id) return this.store.cards().find((c) => c.id === tx.card_id)?.bank_id;
    return undefined;
  }

  origin(tx: Transaction): string {
    if (tx.account_id) {
      const acc = this.store.accounts().find((a) => a.id === tx.account_id);
      return acc ? this.accountLabel(acc) : 'Cuenta';
    }
    if (tx.card_id) {
      const card = this.store.cards().find((c) => c.id === tx.card_id);
      return card ? this.cardLabel(card) : 'Tarjeta';
    }
    return '—';
  }

  add(): void {
    if (!this.txTarget || !this.txDesc.trim() || this.txAmount <= 0) return;
    const [kind, id] = this.txTarget.split(':');
    if (!id || (kind !== 'account' && kind !== 'card')) return;

    this.saving.set(true);
    this.api
      .createTransaction({
        account_id: kind === 'account' ? id : null,
        card_id: kind === 'card' ? id : null,
        transaction_type: this.txType,
        transaction_date: this.txDate,
        description: this.txDesc,
        amount: Number(this.txAmount),
        currency: 'USD',
        affects_balance: kind === 'account' ? this.txAffectsBalance : false,
      })
      .subscribe({
        next: () => {
          this.txDesc = '';
          this.txAmount = 0;
          this.txAffectsBalance = true;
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
