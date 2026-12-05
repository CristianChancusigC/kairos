import { CommonModule } from '@angular/common';
import { Component, OnInit, computed, inject, signal, viewChild } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { forkJoin } from 'rxjs';
import type {
  AccountType,
  Bank,
  CardType,
  Category,
  FinancialAccount,
  PaymentCard,
  Transaction,
} from '../../core/models/financial.models';
import { FinancialApiService } from '../../core/services/financial-api.service';
import { PdfImportComponent } from './pdf-import.component';
import { PlanningDashboardComponent } from './planning-dashboard.component';
import { AiAssistantComponent } from './ai-assistant.component';

@Component({
  selector: 'app-finance-workspace',
  standalone: true,
  imports: [CommonModule, FormsModule, PdfImportComponent, PlanningDashboardComponent, AiAssistantComponent, AiAssistantComponent],
  template: `
    <div style="max-width: 960px; margin: 24px auto; font-family: system-ui, sans-serif;">
      <h2>Kairos — Núcleo Financiero</h2>

      @if (errorMsg()) {
        <div
          style="background:#fee2e2; color:#991b1b; padding:10px; border-radius:6px; margin-bottom:16px;"
        >
          {{ errorMsg() }}
        </div>
      }

      <app-planning-dashboard #dashboard [categories]="categories()" (changed)="loadAll()" />

      <app-ai-assistant (categorized)="loadAll()" />
        
      <app-pdf-import [accounts]="accounts()" [cards]="cards()" (imported)="loadAll()" />

      <!-- 1. BANCOS -->
      <section
        style="border:1px solid #e5e7eb; padding:16px; border-radius:8px; margin-bottom:20px;"
      >
        <h3>1. Bancos ({{ banks().length }})</h3>
        <form
          (ngSubmit)="addBank()"
          style="display:flex; gap:8px; flex-wrap:wrap; margin-bottom:12px;"
        >
          <input
            [(ngModel)]="newBankName"
            name="bankName"
            placeholder="Ej: Banco Pichincha"
            required
          />
          <input
            [(ngModel)]="newBankCountry"
            name="bankCountry"
            placeholder="EC"
            maxlength="2"
            style="width:50px;"
          />
          <button type="submit">Agregar Banco</button>
        </form>
        <ul>
          @for (bank of banks(); track bank.id) {
            <li>
              <strong>{{ bank.name }}</strong> ({{ bank.country_code }})
            </li>
          }
        </ul>
      </section>

      <!-- 2. CUENTAS -->
      <section
        style="border:1px solid #e5e7eb; padding:16px; border-radius:8px; margin-bottom:20px;"
      >
        <h3>2. Cuentas ({{ accounts().length }})</h3>
        <form
          (ngSubmit)="addAccount()"
          style="display:flex; gap:8px; flex-wrap:wrap; margin-bottom:12px;"
        >
          <select [(ngModel)]="newAccBankId" name="accBankId" required>
            <option value="">Selecciona banco...</option>
            @for (bank of banks(); track bank.id) {
              <option [value]="bank.id">{{ bank.name }}</option>
            }
          </select>
          <input
            [(ngModel)]="newAccName"
            name="accName"
            placeholder="Ej: Ahorros Principal"
            required
          />
          <select [(ngModel)]="newAccType" name="accType">
            <option value="savings">Ahorros</option>
            <option value="checking">Corriente</option>
            <option value="investment">Inversión</option>
            <option value="cash">Efectivo</option>
          </select>
          <input
            [(ngModel)]="newAccMask"
            name="accMask"
            placeholder="****1234"
            required
            style="width:100px;"
          />
          <input
            type="number"
            step="0.01"
            [(ngModel)]="newAccBalance"
            name="accBalance"
            placeholder="Saldo inicial"
            style="width:110px;"
          />
          <button type="submit">Agregar Cuenta</button>
        </form>
        <ul>
          @for (acc of accounts(); track acc.id) {
            <li>
              <strong>{{ acc.name }}</strong> ({{ acc.masked_number }}) — Saldo:
              <strong>\${{ acc.current_balance }}</strong>
            </li>
          }
        </ul>
      </section>

      <!-- 3. TARJETAS -->
      <section
        style="border:1px solid #e5e7eb; padding:16px; border-radius:8px; margin-bottom:20px;"
      >
        <h3>3. Tarjetas ({{ cards().length }})</h3>
        <form
          (ngSubmit)="addCard()"
          style="display:flex; gap:8px; flex-wrap:wrap; margin-bottom:12px;"
        >
          <select [(ngModel)]="newCardBankId" name="cardBankId" required>
            <option value="">Selecciona banco...</option>
            @for (bank of banks(); track bank.id) {
              <option [value]="bank.id">{{ bank.name }}</option>
            }
          </select>
          <input
            [(ngModel)]="newCardName"
            name="cardName"
            placeholder="Ej: Titanium Visa"
            required
          />
          <select [(ngModel)]="newCardType" name="cardType">
            <option value="credit">Crédito</option>
            <option value="debit">Débito</option>
          </select>
          <input
            [(ngModel)]="newCardMask"
            name="cardMask"
            placeholder="****5678"
            required
            style="width:100px;"
          />
          <input
            type="number"
            step="0.01"
            [(ngModel)]="newCardLimit"
            name="cardLimit"
            placeholder="Cupo (opcional)"
            style="width:120px;"
          />
          <button type="submit">Agregar Tarjeta</button>
        </form>
        <ul>
          @for (card of cards(); track card.id) {
            <li>
              <strong>{{ card.name }}</strong> ({{ card.card_type }} · {{ card.masked_number }})
              @if (card.credit_limit) {
                — Cupo: \${{ card.credit_limit }}
              }
            </li>
          }
        </ul>
      </section>

      <!-- 4. MOVIMIENTOS -->
      <section style="border:1px solid #e5e7eb; padding:16px; border-radius:8px;">
        <div
          style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:8px; margin-bottom:12px;"
        >
          <h3 style="margin:0;">4. Movimientos ({{ filteredTransactions().length }})</h3>
          <label style="font-size:14px;">
            Filtrar por:
            <select [ngModel]="txFilter()" (ngModelChange)="txFilter.set($event)" name="txFilter">
              <option value="all">Todos</option>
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
        </div>
        <form
          (ngSubmit)="addTransaction()"
          style="display:flex; gap:8px; flex-wrap:wrap; margin-bottom:16px;"
        >
          <select [(ngModel)]="newTxAccountId" name="txAccountId" required>
            <option value="">Selecciona cuenta...</option>
            @for (acc of accounts(); track acc.id) {
              <option [value]="acc.id">{{ acc.name }} (\${{ acc.current_balance }})</option>
            }
          </select>
          <select [(ngModel)]="newTxType" name="txType">
            <option value="expense">Gasto</option>
            <option value="income">Ingreso</option>
          </select>
          <input type="date" [(ngModel)]="newTxDate" name="txDate" required />
          <input [(ngModel)]="newTxDesc" name="txDesc" placeholder="Descripción" required />
          <input
            type="number"
            step="0.01"
            [(ngModel)]="newTxAmount"
            name="txAmount"
            placeholder="Monto"
            required
            style="width:100px;"
          />
          <button type="submit">Registrar</button>
        </form>

        <table style="width:100%; border-collapse:collapse;">
          <thead>
            <tr style="text-align:left; border-bottom:1px solid #d1d5db;">
              <th>Fecha</th>
              <th>Origen</th>
              <th>Descripción</th>
              <th>Categoría</th>
              <th>Tipo</th>
              <th>Monto</th>
              <th></th>
            </tr>
          </thead>
          <tbody>
            @for (tx of filteredTransactions(); track tx.id) {
              <tr style="border-bottom:1px solid #f3f4f6;">
                <td>{{ tx.transaction_date }}</td>
                <td style="font-size:13px; color:#4b5563;">{{ getTransactionOrigin(tx) }}</td>
                <td>{{ tx.description }}</td>
                <td>
                  <select
                    [ngModel]="tx.category_id ?? ''"
                    (ngModelChange)="assignCategory(tx.id, $event)"
                  >
                    <option value="">Sin categoría</option>
                    @for (cat of categories(); track cat.id) {
                      <option [value]="cat.id">{{ cat.name }}</option>
                    }
                  </select>
                </td>
                <td>{{ tx.transaction_type }}</td>
                <td>
                  <strong>\${{ tx.amount }}</strong>
                </td>
                <td><button (click)="removeTransaction(tx.id)">Eliminar</button></td>
              </tr>
            }
          </tbody>
        </table>
      </section>
    </div>
  `,
})
export class FinanceWorkspaceComponent implements OnInit {
  private readonly api = inject(FinancialApiService);

  private readonly dashboard = viewChild(PlanningDashboardComponent);
  readonly banks = signal<Bank[]>([]);
  readonly accounts = signal<FinancialAccount[]>([]);
  readonly cards = signal<PaymentCard[]>([]);
  readonly transactions = signal<Transaction[]>([]);
  readonly errorMsg = signal<string | null>(null);
  readonly categories = signal<Category[]>([]);

  // Form states
  newBankName = '';
  newBankCountry = 'EC';

  newAccBankId = '';
  newAccName = '';
  newAccType: AccountType = 'savings';
  newAccMask = '';
  newAccBalance = 0;

  newCardBankId = '';
  newCardName = '';
  newCardType: CardType = 'credit';
  newCardMask = '';
  newCardLimit: number | null = null;

  newTxAccountId = '';
  newTxType: 'income' | 'expense' = 'expense';
  newTxDate = new Date().toISOString().slice(0, 10);
  newTxDesc = '';
  newTxAmount = 0;

  ngOnInit(): void {
    this.loadAll();
  }

  loadAll(): void {
    this.errorMsg.set(null);
    forkJoin({
      banks: this.api.getBanks(),
      accounts: this.api.getAccounts(),
      cards: this.api.getCards(),
      transactions: this.api.getTransactions(),
      categories: this.api.getCategories(),
    }).subscribe({
      next: (res) => {
        this.banks.set(res.banks);
        this.accounts.set(res.accounts);
        this.cards.set(res.cards);
        this.transactions.set(res.transactions);
        this.categories.set(res.categories);
        this.dashboard()?.loadSummary();
      },
      error: (err) => this.errorMsg.set(err?.error?.detail ?? 'Error al cargar datos financieros'),
    });
  }

  addBank(): void {
    if (!this.newBankName.trim()) return;
    this.api.createBank({ name: this.newBankName, country_code: this.newBankCountry }).subscribe({
      next: () => {
        this.newBankName = '';
        this.loadAll();
      },
      error: (err) => this.errorMsg.set(err?.error?.detail ?? 'Error al crear banco'),
    });
  }

  addAccount(): void {
    if (!this.newAccBankId || !this.newAccName.trim()) return;
    this.api
      .createAccount({
        bank_id: this.newAccBankId,
        name: this.newAccName,
        account_type: this.newAccType,
        masked_number: this.newAccMask,
        current_balance: Number(this.newAccBalance),
      })
      .subscribe({
        next: () => {
          this.newAccName = '';
          this.newAccMask = '';
          this.newAccBalance = 0;
          this.loadAll();
        },
        error: (err) => this.errorMsg.set(err?.error?.detail ?? 'Error al crear cuenta'),
      });
  }

  addCard(): void {
    if (!this.newCardBankId || !this.newCardName.trim()) return;
    this.api
      .createCard({
        bank_id: this.newCardBankId,
        name: this.newCardName,
        card_type: this.newCardType,
        masked_number: this.newCardMask,
        credit_limit: this.newCardLimit ? Number(this.newCardLimit) : null,
      })
      .subscribe({
        next: () => {
          this.newCardName = '';
          this.newCardMask = '';
          this.newCardLimit = null;
          this.loadAll();
        },
        error: (err) => this.errorMsg.set(err?.error?.detail ?? 'Error al crear tarjeta'),
      });
  }

  addTransaction(): void {
    if (!this.newTxAccountId || !this.newTxDesc.trim() || this.newTxAmount <= 0) return;
    this.api
      .createTransaction({
        account_id: this.newTxAccountId,
        transaction_type: this.newTxType,
        transaction_date: this.newTxDate,
        description: this.newTxDesc,
        amount: Number(this.newTxAmount),
        currency: 'USD',
      })
      .subscribe({
        next: () => {
          this.newTxDesc = '';
          this.newTxAmount = 0;
          this.loadAll();
        },
        error: (err) => this.errorMsg.set(err?.error?.detail ?? 'Error al registrar movimiento'),
      });
  }

  removeTransaction(id: string): void {
    this.api.deleteTransaction(id).subscribe({
      next: () => this.loadAll(),
      error: (err) => this.errorMsg.set(err?.error?.detail ?? 'Error al eliminar movimiento'),
    });
  }

  assignCategory(txId: string, categoryId: string): void {
    this.api.updateTransactionCategory(txId, categoryId || null).subscribe({
      next: () => this.loadAll(),
      error: (err) => this.errorMsg.set(err?.error?.detail ?? 'Error al asignar categoría'),
    });
  }

  readonly txFilter = signal<string>('all');

  readonly filteredTransactions = computed(() => {
    const filter = this.txFilter();
    const all = this.transactions();
    if (filter === 'all') return all;

    const [kind, id] = filter.split(':');
    return kind === 'account'
      ? all.filter((tx) => tx.account_id === id)
      : all.filter((tx) => tx.card_id === id);
  });

  getTransactionOrigin(tx: Transaction): string {
    if (tx.account_id) {
      const acc = this.accounts().find((a) => a.id === tx.account_id);
      return acc ? `Cuenta: ${acc.name} (${acc.masked_number})` : 'Cuenta';
    }
    if (tx.card_id) {
      const card = this.cards().find((c) => c.id === tx.card_id);
      return card ? `Tarjeta: ${card.name} (${card.masked_number})` : 'Tarjeta';
    }
    return '—';
  }
}
