import { Injectable, inject, signal } from '@angular/core';
import { forkJoin } from 'rxjs';
import type {
  Bank,
  Category,
  DashboardSummary,
  FinancialAccount,
  PaymentCard,
  Transaction,
} from '../models/financial.models';
import { FinancialApiService } from '../services/financial-api.service';
import { ToastService } from '../ui/toast.service';

/** Estado compartido de datos financieros; las vistas lo leen y lo refrescan tras cada mutación. */
@Injectable({ providedIn: 'root' })
export class FinanceStore {
  private readonly api = inject(FinancialApiService);
  private readonly toast = inject(ToastService);

  readonly banks = signal<Bank[]>([]);
  readonly accounts = signal<FinancialAccount[]>([]);
  readonly cards = signal<PaymentCard[]>([]);
  readonly transactions = signal<Transaction[]>([]);
  readonly categories = signal<Category[]>([]);
  readonly summary = signal<DashboardSummary | null>(null);
  readonly selectedMonth = signal(new Date().toISOString().slice(0, 7));
  readonly loading = signal(false);
  readonly summaryLoading = signal(false);
  readonly loadError = signal<string | null>(null);

  private loaded = false;
  private inFlight = false;

  ensureLoaded(): void {
    if (!this.loaded && !this.inFlight) this.loadAll();
  }

  loadAll(): void {
    if (this.inFlight) return;
    this.inFlight = true;
    this.loading.set(true);
    this.loadError.set(null);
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
        this.loaded = true;
        this.inFlight = false;
        this.loading.set(false);
        this.loadError.set(null);
        this.loadSummary();
      },
      error: (err) => {
        this.inFlight = false;
        this.loading.set(false);
        const msg = err?.error?.detail ?? 'Error al cargar datos financieros';
        this.loadError.set(msg);
        this.toast.error(msg);
      },
    });
  }

  loadSummary(): void {
    this.summaryLoading.set(true);
    this.api.getDashboardSummary(this.selectedMonth()).subscribe({
      next: (res) => {
        this.summary.set(res);
        this.summaryLoading.set(false);
      },
      error: (err) => {
        this.summaryLoading.set(false);
        this.toast.error(err?.error?.detail ?? 'Error al cargar dashboard');
      },
    });
  }

  setMonth(month: string): void {
    if (!month) return;
    this.selectedMonth.set(month);
    this.loadSummary();
  }
}
