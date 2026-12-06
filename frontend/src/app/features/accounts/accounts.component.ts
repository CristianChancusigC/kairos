import { Component, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import type { AccountType, CardType } from '../../core/models/financial.models';
import { FinancialApiService } from '../../core/services/financial-api.service';
import { FinanceStore } from '../../core/state/finance.store';
import { ToastService } from '../../core/ui/toast.service';
import { errorDetail, formatMoney } from '../../core/utils/format';
import { EmptyStateComponent } from '../../shared/components/empty-state/empty-state.component';
import { ModalComponent } from '../../shared/components/modal/modal.component';
import { SkeletonComponent } from '../../shared/components/skeleton/skeleton.component';

type Dialog = 'bank' | 'account' | 'card' | null;

@Component({
  selector: 'app-accounts',
  imports: [FormsModule, ModalComponent, EmptyStateComponent, SkeletonComponent],
  templateUrl: './accounts.component.html',
})
export class AccountsComponent {
  private readonly api = inject(FinancialApiService);
  private readonly toast = inject(ToastService);
  protected readonly store = inject(FinanceStore);
  protected readonly money = formatMoney;

  readonly dialog = signal<Dialog>(null);
  readonly saving = signal(false);
  readonly bankNames = computed(() => new Map(this.store.banks().map((b) => [b.id, b.name])));

  bankName = '';
  bankCountry = 'EC';

  accBankId = '';
  accName = '';
  accType: AccountType = 'savings';
  accMask = '';
  accBalance = 0;

  cardBankId = '';
  cardName = '';
  cardType: CardType = 'credit';
  cardMask = '';
  cardLimit: number | null = null;

  constructor() {
    this.store.ensureLoaded();
  }

  open(kind: Exclude<Dialog, null>): void {
    this.dialog.set(kind);
  }

  close(): void {
    this.dialog.set(null);
  }

  addBank(): void {
    if (!this.bankName.trim()) return;
    this.run(this.api.createBank({ name: this.bankName, country_code: this.bankCountry }), 'Banco creado', 'Error al crear banco', () => {
      this.bankName = '';
    });
  }

  addAccount(): void {
    if (!this.accBankId || !this.accName.trim()) return;
    this.run(
      this.api.createAccount({
        bank_id: this.accBankId,
        name: this.accName,
        account_type: this.accType,
        masked_number: this.accMask,
        current_balance: Number(this.accBalance),
      }),
      'Cuenta creada',
      'Error al crear cuenta',
      () => {
        this.accName = '';
        this.accMask = '';
        this.accBalance = 0;
      },
    );
  }

  addCard(): void {
    if (!this.cardBankId || !this.cardName.trim()) return;
    this.run(
      this.api.createCard({
        bank_id: this.cardBankId,
        name: this.cardName,
        card_type: this.cardType,
        masked_number: this.cardMask,
        credit_limit: this.cardLimit ? Number(this.cardLimit) : null,
      }),
      'Tarjeta creada',
      'Error al crear tarjeta',
      () => {
        this.cardName = '';
        this.cardMask = '';
        this.cardLimit = null;
      },
    );
  }

  private run(
    request: { subscribe: (o: { next: () => void; error: (e: unknown) => void }) => unknown },
    okMsg: string,
    errMsg: string,
    reset: () => void,
  ): void {
    this.saving.set(true);
    request.subscribe({
      next: () => {
        reset();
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
