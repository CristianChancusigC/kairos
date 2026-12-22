import { Component, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import type { AccountType, Bank, CardType, FinancialAccount, PaymentCard } from '../../core/models/financial.models';
import { FinancialApiService } from '../../core/services/financial-api.service';
import { FinanceStore } from '../../core/state/finance.store';
import { BalanceVisibilityService } from '../../core/ui/balance-visibility.service';
import { ConfirmService } from '../../core/ui/confirm.service';
import { ToastService } from '../../core/ui/toast.service';
import { errorDetail, formatMoney } from '../../core/utils/format';
import { ActionMenuComponent, ActionMenuItem } from '../../shared/components/action-menu/action-menu.component';
import { EmptyStateComponent } from '../../shared/components/empty-state/empty-state.component';
import { ModalComponent } from '../../shared/components/modal/modal.component';
import { SkeletonComponent } from '../../shared/components/skeleton/skeleton.component';
import { NumericOnlyDirective } from '../../shared/directives/numeric-only.directive';

type Dialog = 'bank' | 'account' | 'card' | 'delete-account' | null;
type DeleteMode = 'transfer' | 'purge';

@Component({
  selector: 'app-accounts',
  imports: [FormsModule, ModalComponent, EmptyStateComponent, SkeletonComponent, ActionMenuComponent, NumericOnlyDirective],
  templateUrl: './accounts.component.html',
})
export class AccountsComponent {
  private readonly api = inject(FinancialApiService);
  private readonly toast = inject(ToastService);
  private readonly confirmService = inject(ConfirmService);
  protected readonly store = inject(FinanceStore);
  protected readonly balances = inject(BalanceVisibilityService);
  protected readonly money = formatMoney;

  readonly dialog = signal<Dialog>(null);
  readonly editingId = signal<string | null>(null);
  readonly saving = signal(false);
  readonly editDeleteMenu: ActionMenuItem[] = [
    { id: 'edit', label: 'Editar', icon: 'edit' },
    { id: 'delete', label: 'Eliminar', icon: 'trash', danger: true },
  ];
  readonly selectedBankId = signal('');
  readonly bankNames = computed(() => new Map(this.store.banks().map((b) => [b.id, b.name])));
  readonly selectedBankName = computed(() => {
    const id = this.selectedBankId();
    return id ? (this.bankNames().get(id) ?? null) : null;
  });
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

  bankName = '';
  bankCountry = 'EC';

  accBankId = '';
  accName = '';
  accType: AccountType = 'savings';
  accMask = '';
  accBalance = 0;
  accBalanceAsOfDate = new Date().toISOString().slice(0, 10);
  private accOriginalBalance: number | null = null;
  private accOriginalAsOfDate: string | null = null;

  cardBankId = '';
  cardName = '';
  cardType: CardType = 'credit';
  cardMask = '';
  cardLimit: number | null = null;

  readonly deleteTarget = signal<FinancialAccount | null>(null);
  deleteMode: DeleteMode = 'transfer';
  replacementId = '';

  readonly replacementOptions = computed(() => this.store.accounts().filter((a) => a.id !== this.deleteTarget()?.id));
  readonly linkedCards = computed(() => this.store.cards().filter((c) => c.linked_account_id === this.deleteTarget()?.id));

  constructor() {
    this.store.ensureLoaded();
  }

  toggleBankFilter(bankId: string): void {
    this.selectedBankId.update((current) => (current === bankId ? '' : bankId));
  }

  open(kind: 'bank' | 'account' | 'card'): void {
    this.editingId.set(null);
    this.resetForms();
    const activeBank = this.selectedBankId();
    if (kind === 'account' && activeBank) this.accBankId = activeBank;
    if (kind === 'card' && activeBank) this.cardBankId = activeBank;
    this.dialog.set(kind);
  }

  close(): void {
    this.dialog.set(null);
    this.editingId.set(null);
    this.deleteTarget.set(null);
  }

  onBankAction(action: string, bank: Bank): void {
    if (action === 'edit') this.editBank(bank);
    else if (action === 'delete') void this.removeBank(bank);
  }

  onAccountAction(action: string, acc: FinancialAccount): void {
    if (action === 'edit') this.editAccount(acc);
    else if (action === 'delete') this.askDeleteAccount(acc);
  }

  onCardAction(action: string, card: PaymentCard): void {
    if (action === 'edit') this.editCard(card);
    else if (action === 'delete') void this.removeCard(card);
  }

  editBank(bank: Bank): void {
    this.editingId.set(bank.id);
    this.bankName = bank.name;
    this.bankCountry = bank.country_code;
    this.dialog.set('bank');
  }

  editAccount(acc: FinancialAccount): void {
    this.editingId.set(acc.id);
    this.accBankId = acc.bank_id;
    this.accName = acc.name;
    this.accType = acc.account_type;
    this.accMask = acc.masked_number;
    this.accBalance = Number(acc.current_balance);
    this.accOriginalBalance = Number(acc.current_balance);
    this.accBalanceAsOfDate = acc.balance_as_of_date ?? '';
    this.accOriginalAsOfDate = acc.balance_as_of_date ?? '';
    this.dialog.set('account');
  }

  editCard(card: PaymentCard): void {
    this.editingId.set(card.id);
    this.cardBankId = card.bank_id;
    this.cardName = card.name;
    this.cardType = card.card_type;
    this.cardMask = card.masked_number;
    this.cardLimit = card.credit_limit ? Number(card.credit_limit) : null;
    this.dialog.set('card');
  }

  saveBank(): void {
    if (!this.bankName.trim()) return;
    const id = this.editingId();
    const payload = { name: this.bankName, country_code: this.bankCountry };
    this.run(
      id ? this.api.updateBank(id, payload) : this.api.createBank(payload),
      id ? 'Banco actualizado' : 'Banco creado',
      'Error al guardar banco',
    );
  }

  saveAccount(): void {
    if (!this.accBankId || !this.accName.trim()) return;
    const id = this.editingId();
    const balanceNum = Number(this.accBalance);
    const today = new Date().toISOString().slice(0, 10);
    // Si al editar cambia el saldo y no tocó manualmente la fecha de referencia, actualizarla a hoy
    let asOfDate: string | null = this.accBalanceAsOfDate || null;
    if (
      id &&
      this.accOriginalBalance !== null &&
      balanceNum !== this.accOriginalBalance &&
      this.accBalanceAsOfDate === (this.accOriginalAsOfDate ?? '')
    ) {
      asOfDate = today;
    } else if (!id && !asOfDate) {
      asOfDate = today;
    }

    const payload = {
      bank_id: this.accBankId,
      name: this.accName,
      account_type: this.accType,
      masked_number: this.accMask,
      current_balance: balanceNum,
      balance_as_of_date: asOfDate,
    };
    this.run(
      id ? this.api.updateAccount(id, payload) : this.api.createAccount(payload),
      id ? 'Cuenta actualizada' : 'Cuenta creada',
      'Error al guardar cuenta',
    );
  }

  saveCard(): void {
    if (!this.cardBankId || !this.cardName.trim()) return;
    const id = this.editingId();
    const base = {
      name: this.cardName,
      card_type: this.cardType,
      masked_number: this.cardMask,
      credit_limit: this.cardLimit ? Number(this.cardLimit) : null,
    };
    this.run(
      id ? this.api.updateCard(id, base) : this.api.createCard({ ...base, bank_id: this.cardBankId }),
      id ? 'Tarjeta actualizada' : 'Tarjeta creada',
      'Error al guardar tarjeta',
    );
  }

  async removeBank(bank: Bank): Promise<void> {
    const ok = await this.confirmService.confirm({
      title: 'Eliminar banco',
      message: `¿Eliminar "${bank.name}"? Solo es posible si no tiene cuentas ni tarjetas asociadas.`,
      confirmLabel: 'Eliminar',
      destructive: true,
    });
    if (ok) {
      if (this.selectedBankId() === bank.id) this.selectedBankId.set('');
      this.run(this.api.deleteBank(bank.id), 'Banco eliminado', 'Error al eliminar banco');
    }
  }

  async removeCard(card: PaymentCard): Promise<void> {
    const ok = await this.confirmService.confirm({
      title: 'Eliminar tarjeta',
      message: `¿Eliminar "${card.name}"? Sus movimientos quedarán sin tarjeta asociada.`,
      confirmLabel: 'Eliminar',
      destructive: true,
    });
    if (ok) this.run(this.api.deleteCard(card.id), 'Tarjeta eliminada', 'Error al eliminar tarjeta');
  }

  askDeleteAccount(acc: FinancialAccount): void {
    this.deleteTarget.set(acc);
    this.replacementId = '';
    this.deleteMode = this.store.accounts().length > 1 ? 'transfer' : 'purge';
    this.dialog.set('delete-account');
  }

  async confirmDeleteAccount(): Promise<void> {
    const acc = this.deleteTarget();
    if (!acc) return;
    if (this.deleteMode === 'transfer') {
      if (!this.replacementId) {
        this.toast.error('Selecciona la cuenta de destino');
        return;
      }
      this.run(
        this.api.deleteAccount(acc.id, { replacementAccountId: this.replacementId }),
        'Cuenta eliminada y datos transferidos',
        'Error al eliminar cuenta',
      );
      return;
    }
    const ok = await this.confirmService.confirm({
      title: 'Eliminar cuenta y sus datos',
      message: `Se borrarán "${acc.name}", todos sus movimientos e importaciones. Esta acción no se puede deshacer.`,
      confirmLabel: 'Eliminar todo',
      destructive: true,
    });
    if (ok) {
      this.run(this.api.deleteAccount(acc.id, { deleteData: true }), 'Cuenta y datos eliminados', 'Error al eliminar cuenta');
    }
  }

  private resetForms(): void {
    this.bankName = '';
    this.bankCountry = 'EC';
    this.accBankId = '';
    this.accName = '';
    this.accType = 'savings';
    this.accMask = '';
    this.accBalance = 0;
    this.accBalanceAsOfDate = new Date().toISOString().slice(0, 10);
    this.accOriginalBalance = null;
    this.accOriginalAsOfDate = null;
    this.cardBankId = '';
    this.cardName = '';
    this.cardType = 'credit';
    this.cardMask = '';
    this.cardLimit = null;
  }

  private run(
    request: { subscribe: (o: { next: () => void; error: (e: unknown) => void }) => unknown },
    okMsg: string,
    errMsg: string,
  ): void {
    this.saving.set(true);
    request.subscribe({
      next: () => {
        this.saving.set(false);
        this.close();
        this.toast.success(okMsg);
        this.store.loadAll();
      },
      error: (err) => {
        this.saving.set(false);
        this.toast.error(errorDetail(err, errMsg));
      },
    });
  }
}
