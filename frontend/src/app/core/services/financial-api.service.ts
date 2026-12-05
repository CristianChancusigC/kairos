import { HttpClient } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import { Observable } from 'rxjs';
import { environment } from '../../../environments/environment';
import type {
  AccountCreate,
  AutoCategorizeResponse,
  Bank,
  BankCreate,
  BudgetCreate,
  CardCreate,
  Category,
  CategoryCreate,
  ChatResponse,
  DashboardSummary,
  FinancialAccount,
  GoalContributionCreate,
  GoalCreate,
  PaymentCard,
  PurchaseSimulationRequest,
  PurchaseSimulationResponse,
  Transaction,
  TransactionCreate,
} from '../models/financial.models';

@Injectable({ providedIn: 'root' })
export class FinancialApiService {
  private readonly http = inject(HttpClient);
  private readonly apiUrl = `${environment.apiUrl}/api/v1`;

  // Banks
  getBanks(): Observable<Bank[]> {
    return this.http.get<Bank[]>(`${this.apiUrl}/banks`);
  }

  createBank(payload: BankCreate): Observable<Bank> {
    return this.http.post<Bank>(`${this.apiUrl}/banks`, payload);
  }

  // Accounts
  getAccounts(): Observable<FinancialAccount[]> {
    return this.http.get<FinancialAccount[]>(`${this.apiUrl}/accounts`);
  }

  createAccount(payload: AccountCreate): Observable<FinancialAccount> {
    return this.http.post<FinancialAccount>(`${this.apiUrl}/accounts`, payload);
  }

  // Cards
  getCards(): Observable<PaymentCard[]> {
    return this.http.get<PaymentCard[]>(`${this.apiUrl}/cards`);
  }

  createCard(payload: CardCreate): Observable<PaymentCard> {
    return this.http.post<PaymentCard>(`${this.apiUrl}/cards`, payload);
  }

  // Transactions
  getTransactions(): Observable<Transaction[]> {
    return this.http.get<Transaction[]>(`${this.apiUrl}/transactions`);
  }

  createTransaction(payload: TransactionCreate): Observable<Transaction> {
    return this.http.post<Transaction>(`${this.apiUrl}/transactions`, payload);
  }

  deleteTransaction(id: string): Observable<void> {
    return this.http.delete<void>(`${this.apiUrl}/transactions/${id}`);
  }

  // Categories
  getCategories(): Observable<Category[]> {
    return this.http.get<Category[]>(`${this.apiUrl}/categories`);
  }

  createCategory(payload: CategoryCreate): Observable<Category> {
    return this.http.post<Category>(`${this.apiUrl}/categories`, payload);
  }

  updateTransactionCategory(txId: string, categoryId: string | null): Observable<Transaction> {
    return this.http.patch<Transaction>(`${this.apiUrl}/transactions/${txId}/category`, {
      category_id: categoryId,
    });
  }

  // Budgets
  createBudget(payload: BudgetCreate): Observable<unknown> {
    return this.http.post(`${this.apiUrl}/budgets`, payload);
  }

  deleteBudget(budgetId: string): Observable<void> {
    return this.http.delete<void>(`${this.apiUrl}/budgets/${budgetId}`);
  }

  // Goals
  createGoal(payload: GoalCreate): Observable<unknown> {
    return this.http.post(`${this.apiUrl}/goals`, payload);
  }

  addGoalContribution(goalId: string, payload: GoalContributionCreate): Observable<unknown> {
    return this.http.post(`${this.apiUrl}/goals/${goalId}/contributions`, payload);
  }

  deleteGoal(goalId: string): Observable<void> {
    return this.http.delete<void>(`${this.apiUrl}/goals/${goalId}`);
  }

  // Dashboard
  getDashboardSummary(monthYear?: string): Observable<DashboardSummary> {
    const query = monthYear ? `?month_year=${monthYear}` : '';
    return this.http.get<DashboardSummary>(`${this.apiUrl}/dashboard/summary${query}`);
  }

  updateCategory(categoryId: string, payload: { name: string }): Observable<Category> {
    return this.http.patch<Category>(`${this.apiUrl}/categories/${categoryId}`, payload);
  }

  deleteCategory(categoryId: string, replacementCategoryId?: string | null): Observable<void> {
    const query = replacementCategoryId ? `?replacement_category_id=${replacementCategoryId}` : '';
    return this.http.delete<void>(`${this.apiUrl}/categories/${categoryId}${query}`);
  }

  autoCategorize(limit = 50): Observable<AutoCategorizeResponse> {
    return this.http.post<AutoCategorizeResponse>(
      `${this.apiUrl}/ai/categorize?limit=${limit}`,
      {},
    );
  }

  simulatePurchase(payload: PurchaseSimulationRequest): Observable<PurchaseSimulationResponse> {
    return this.http.post<PurchaseSimulationResponse>(
      `${this.apiUrl}/ai/simulate-purchase`,
      payload,
    );
  }

  chatWithAssistant(message: string): Observable<ChatResponse> {
    return this.http.post<ChatResponse>(`${this.apiUrl}/ai/chat`, { message });
  }

  importStatement(payload: {
    account_id?: string | null;
    card_id?: string | null;
    file_hash: string;
    statement_period: string;
    transactions: {
      transaction_date: string;
      description: string;
      amount: number;
      transaction_type: 'income' | 'expense';
      reference_number: string | null;
      installment_current: number | null;
      installment_total: number | null;
    }[];
  }): Observable<{
    id: string;
    records_imported: number;
    records_skipped: number;
    status: string;
  }> {
    return this.http.post<{
      id: string;
      records_imported: number;
      records_skipped: number;
      status: string;
    }>(`${this.apiUrl}/statements/import`, payload);
  }
}
