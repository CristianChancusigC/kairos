import { Component, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import type { FinancialAccount, PaymentCard, Transaction } from '../../core/models/financial.models';
import { FinancialApiService } from '../../core/services/financial-api.service';
import { FinanceStore } from '../../core/state/finance.store';
import { ConfirmService } from '../../core/ui/confirm.service';
import { ToastService } from '../../core/ui/toast.service';
import { errorDetail, formatMoney, localTodayIso } from '../../core/utils/format';
import { ActionMenuComponent, ActionMenuItem } from '../../shared/components/action-menu/action-menu.component';
import {
  DataTableComponent,
  FilterOption,
  TableColumn,
  TableFilter,
} from '../../shared/components/data-table/data-table.component';
import { IconComponent } from '../../shared/components/icon/icon.component';
import { ModalComponent } from '../../shared/components/modal/modal.component';
import { NumericOnlyDirective } from '../../shared/directives/numeric-only.directive';

@Component({
  selector: 'app-transactions',
  imports: [
    FormsModule,
    ActionMenuComponent,
    DataTableComponent,
    IconComponent,
    ModalComponent,
    NumericOnlyDirective,
  ],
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
    { key: 'actions', label: '', align: 'right', hideLabelOnCard: true },
  ];

  readonly rowMenu: ActionMenuItem[] = [
    { id: 'reclassify', label: 'Reclasificar', icon: 'swap' },
  ];

  readonly reclassifyTarget = signal<Transaction | null>(null);
  reclassifyType: 'expense' | 'income' | 'card_payment' | 'transfer' = 'transfer';
  reclassifyCounterpartId = '';
  reclassifyDescription = '';
  reclassifyNotes = '';
  reclassifyUpdateCounterpart = true;

  readonly reclassifyCounterparts = computed(() => {
    const accId = this.reclassifyTarget()?.account_id;
    return this.store.accounts().filter((a) => a.id !== accId);
  });

  readonly onlyNeedsReview = signal(false);
  readonly pendingReviewCount = computed(
    () => this.store.transactions().filter((tx) => Boolean(tx.needs_review)).length,
  );
  readonly visibleRows = computed(() => {
    const all = this.store.transactions();
    return this.onlyNeedsReview() ? all.filter((tx) => Boolean(tx.needs_review)) : all;
  });

  readonly filters = computed<TableFilter<Transaction>[]>(() => [
    {
      key: 'bank',
      label: 'Banco',
      options: this.store.banks().map((b) => ({ value: b.id, label: b.name })),
      predicate: (tx, v) => this.bankOf(tx) === v,
    },
    {
      key: 'origin',
      label: 'Cuenta o tarjeta',
      options: (values) => {
        const bankId = values['bank'];
        const accOpts: FilterOption[] = this.store
          .accounts()
          .filter((a) => !bankId || a.bank_id === bankId)
          .map((a) => ({
            value: `account:${a.id}`,
            label: this.accountLabel(a),
            group: 'Cuentas',
          }));
        const cardOpts: FilterOption[] = this.store
          .cards()
          .filter((c) => !bankId || c.bank_id === bankId)
          .map((c) => ({
            value: `card:${c.id}`,
            label: this.cardLabel(c),
            group: 'Tarjetas',
          }));
        return [...accOpts, ...cardOpts];
      },
      predicate: (tx, v) => {
        if (v.startsWith('account:')) return tx.account_id === v.slice('account:'.length);
        if (v.startsWith('card:')) return tx.card_id === v.slice('card:'.length);
        return true;
      },
    },
    {
      key: 'type',
      label: 'Tipo',
      options: [
        { value: 'income', label: 'Ingreso' },
        { value: 'expense', label: 'Gasto' },
        { value: 'transfer', label: 'Entre mis cuentas' },
        { value: 'card_payment', label: 'Pago de tarjeta' },
        { value: 'balance_adjustment', label: 'Ajuste de saldo' },
      ],
      predicate: (tx, v) => {
        if (v === 'transfer') {
          return tx.transaction_type === 'transfer_in' || tx.transaction_type === 'transfer_out';
        }
        return tx.transaction_type === v;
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
  readonly defaultDateTo = localTodayIso();
  readonly defaultDateFrom = (() => {
    const d = new Date();
    d.setMonth(d.getMonth() - 1);
    return localTodayIso(d);
  })();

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

  isNeutralType(tx: Transaction): boolean {
    return (
      tx.transaction_type === 'transfer_in' ||
      tx.transaction_type === 'transfer_out' ||
      tx.transaction_type === 'card_payment' ||
      tx.transaction_type === 'balance_adjustment'
    );
  }

  typeLabel(tx: Transaction): string {
    return (
      {
        income: 'Ingreso',
        expense: 'Gasto',
        transfer_in: 'De cuenta propia',
        transfer_out: 'A cuenta propia',
        card_payment: 'Pago de tarjeta',
        balance_adjustment: 'Ajuste de saldo',
      }[tx.transaction_type] ?? tx.transaction_type
    );
  }

  typeBadgeClass(tx: Transaction): string {
    if (tx.transaction_type === 'income') return 'bg-gain/15 text-gain';
    if (tx.transaction_type === 'expense') return 'bg-loss/15 text-loss';
    if (tx.transaction_type === 'transfer_in' || tx.transaction_type === 'transfer_out') {
      return 'bg-brand/15 text-brand';
    }
    return 'bg-line text-muted';
  }

  onRowAction(action: string, tx: Transaction): void {
    if (action === 'reclassify') this.openReclassify(tx);
  }

  openReclassify(tx: Transaction): void {
    this.reclassifyTarget.set(tx);
    this.reclassifyDescription = tx.description;
    this.reclassifyNotes = tx.notes ?? '';
    this.reclassifyCounterpartId = '';
    this.reclassifyUpdateCounterpart = true;
    if (tx.account_id) {
      this.reclassifyType = tx.needs_review ? 'transfer' : tx.transaction_type === 'card_payment' ? 'card_payment' : tx.transaction_type === 'income' ? 'income' : 'expense';
    } else {
      this.reclassifyType = tx.transaction_type === 'card_payment' ? 'card_payment' : 'expense';
    }
  }

  closeReclassify(): void {
    this.reclassifyTarget.set(null);
  }

  saveReclassify(): void {
    const tx = this.reclassifyTarget();
    if (!tx) return;
    if (this.reclassifyType === 'transfer' && !this.reclassifyCounterpartId) {
      this.toast.error('Selecciona la otra cuenta involucrada.');
      return;
    }

    this.saving.set(true);
    this.api
      .reclassifyTransaction(tx.id, {
        target_type: this.reclassifyType,
        counterpart_account_id:
          this.reclassifyType === 'transfer' ? this.reclassifyCounterpartId : null,
        description: this.reclassifyDescription.trim() || null,
        notes: this.reclassifyNotes.trim() || null,
        update_counterpart_balance: this.reclassifyUpdateCounterpart,
      })
      .subscribe({
        next: () => {
          this.saving.set(false);
          this.closeReclassify();
          this.toast.success('Movimiento reclasificado');
          this.store.loadAll();
        },
        error: (err) => {
          this.saving.set(false);
          this.toast.error(errorDetail(err, 'No se pudo reclasificar el movimiento'));
        },
      });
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
