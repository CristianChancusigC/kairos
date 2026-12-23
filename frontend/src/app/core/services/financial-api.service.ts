import { HttpClient } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import { Observable } from 'rxjs';
import { environment } from '../../../environments/environment';
import type {
  AccountBalanceReconcileRequest,
  AccountBalanceReconcileResponse,
  AccountCreate,
  AccountUpdate,
  AutoCategorizeResponse,
  BalanceImpactMode,
  Bank,
  BankCreate,
  BudgetCreate,
  CardCreate,
  CashflowSeries,
  Category,
  CategoryCreate,
  ChatHistoryItem,
  ChatResponse,
  DashboardSummary,
  EmailSenderRule,
  EmailSyncConfig,
  EmailSyncRunResponse,
  FinancialAccount,
  GoalContributionCreate,
  GoalCreate,
  PaymentCard,
  PurchaseSimulationRequest,
  PurchaseSimulationResponse,
  Transaction,
  TransactionCreate,
  TransactionReclassifyRequest,
  UserProfile,
  UserProfileUpdate,
} from '../models/financial.models';

@Injectable({ providedIn: 'root' })
export class FinancialApiService {
  private readonly http = inject(HttpClient);
  private readonly apiUrl = `${environment.apiUrl}/api/v1`;

  // User profile
  getCurrentUser(): Observable<UserProfile> {
    return this.http.get<UserProfile>(`${this.apiUrl}/me`);
  }

  updateCurrentUser(payload: UserProfileUpdate): Observable<UserProfile> {
    return this.http.patch<UserProfile>(`${this.apiUrl}/me`, payload);
  }

  // Banks
  getBanks(): Observable<Bank[]> {
    return this.http.get<Bank[]>(`${this.apiUrl}/banks`);
  }

  createBank(payload: BankCreate): Observable<Bank> {
    return this.http.post<Bank>(`${this.apiUrl}/banks`, payload);
  }

  updateBank(id: string, payload: Partial<BankCreate>): Observable<Bank> {
    return this.http.patch<Bank>(`${this.apiUrl}/banks/${id}`, payload);
  }

  deleteBank(id: string): Observable<void> {
    return this.http.delete<void>(`${this.apiUrl}/banks/${id}`);
  }

  // Accounts
  getAccounts(): Observable<FinancialAccount[]> {
    return this.http.get<FinancialAccount[]>(`${this.apiUrl}/accounts`);
  }

  createAccount(payload: AccountCreate): Observable<FinancialAccount> {
    return this.http.post<FinancialAccount>(`${this.apiUrl}/accounts`, payload);
  }

  updateAccount(id: string, payload: AccountUpdate): Observable<FinancialAccount> {
    return this.http.patch<FinancialAccount>(`${this.apiUrl}/accounts/${id}`, payload);
  }

  /** Con `replacementAccountId` traslada movimientos, tarjetas y saldo; con `deleteData` los elimina. */
  deleteAccount(id: string, options: { replacementAccountId?: string; deleteData?: boolean } = {}): Observable<void> {
    const params = new URLSearchParams();
    if (options.replacementAccountId) params.set('replacement_account_id', options.replacementAccountId);
    if (options.deleteData) params.set('delete_data', 'true');
    const query = params.size ? `?${params}` : '';
    return this.http.delete<void>(`${this.apiUrl}/accounts/${id}${query}`);
  }

  reconcileAccountBalance(
    accountId: string,
    payload: AccountBalanceReconcileRequest,
  ): Observable<AccountBalanceReconcileResponse> {
    return this.http.post<AccountBalanceReconcileResponse>(
      `${this.apiUrl}/accounts/${accountId}/reconcile-balance`,
      payload,
    );
  }

  // Cards
  getCards(): Observable<PaymentCard[]> {
    return this.http.get<PaymentCard[]>(`${this.apiUrl}/cards`);
  }

  createCard(payload: CardCreate): Observable<PaymentCard> {
    return this.http.post<PaymentCard>(`${this.apiUrl}/cards`, payload);
  }

  updateCard(id: string, payload: Partial<Omit<CardCreate, 'bank_id'>>): Observable<PaymentCard> {
    return this.http.patch<PaymentCard>(`${this.apiUrl}/cards/${id}`, payload);
  }

  deleteCard(id: string): Observable<void> {
    return this.http.delete<void>(`${this.apiUrl}/cards/${id}`);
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

  deleteTransactions(ids: string[]): Observable<{ deleted: number }> {
    return this.http.post<{ deleted: number }>(`${this.apiUrl}/transactions/bulk-delete`, { ids });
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

  reclassifyTransaction(
    txId: string,
    payload: TransactionReclassifyRequest,
  ): Observable<Transaction> {
    return this.http.post<Transaction>(`${this.apiUrl}/transactions/${txId}/reclassify`, payload);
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
  getDashboardSummary(
    monthYear?: string,
    filters?: { bankId?: string | null; accountId?: string | null },
  ): Observable<DashboardSummary> {
    const params = new URLSearchParams();
    if (monthYear) params.set('month_year', monthYear);
    if (filters?.bankId) params.set('bank_id', filters.bankId);
    if (filters?.accountId) params.set('account_id', filters.accountId);
    const query = params.size ? `?${params}` : '';
    return this.http.get<DashboardSummary>(`${this.apiUrl}/dashboard/summary${query}`);
  }

  getDashboardCashflow(
    period: '30D' | '3M' | '6M' | '1A' | 'ALL',
    monthYear?: string,
    filters?: { bankId?: string | null; accountId?: string | null },
  ): Observable<CashflowSeries> {
    const params = new URLSearchParams();
    params.set('period', period);
    if (monthYear) params.set('month_year', monthYear);
    if (filters?.bankId) params.set('bank_id', filters.bankId);
    if (filters?.accountId) params.set('account_id', filters.accountId);
    return this.http.get<CashflowSeries>(`${this.apiUrl}/dashboard/cashflow?${params}`);
  }

  updateCategory(categoryId: string, payload: { name: string }): Observable<Category> {
    return this.http.patch<Category>(`${this.apiUrl}/categories/${categoryId}`, payload);
  }

  deleteCategory(categoryId: string, replacementCategoryId?: string | null): Observable<void> {
    const query = replacementCategoryId ? `?replacement_category_id=${replacementCategoryId}` : '';
    return this.http.delete<void>(`${this.apiUrl}/categories/${categoryId}${query}`);
  }

  autoCategorize(options?: {
    startDate?: string | null;
    endDate?: string | null;
    limit?: number;
  }): Observable<AutoCategorizeResponse> {
    const body: { start_date?: string; end_date?: string; limit: number } = {
      limit: options?.limit ?? 200,
    };
    if (options?.startDate) body.start_date = options.startDate;
    if (options?.endDate) body.end_date = options.endDate;
    return this.http.post<AutoCategorizeResponse>(`${this.apiUrl}/ai/categorize`, body);
  }

  simulatePurchase(payload: PurchaseSimulationRequest): Observable<PurchaseSimulationResponse> {
    return this.http.post<PurchaseSimulationResponse>(
      `${this.apiUrl}/ai/simulate-purchase`,
      payload,
    );
  }

  chatWithAssistant(message: string, history: ChatHistoryItem[] = []): Observable<ChatResponse> {
    return this.http.post<ChatResponse>(`${this.apiUrl}/ai/chat`, { message, history });
  }

  getAiQuota() {
    return this.http.get<{ unlimited: boolean; limit: number | null; remaining: number | null }>(
      `${this.apiUrl}/ai/quota`,
    );
  }

  parseStatementWithAi(
    fileName: string,
    sanitizedLines: string[],
  ): Observable<{
    statement_period: string;
    opening_balance?: string | number | null;
    closing_balance?: string | number | null;
    transactions: {
      transaction_date: string;
      description: string;
      amount: string | number;
      transaction_type: 'income' | 'expense' | 'card_payment';
      reference_number: string | null;
      installment_current: number | null;
      installment_total: number | null;
    }[];
  }> {
    return this.http.post<{
      statement_period: string;
      opening_balance?: string | number | null;
      closing_balance?: string | number | null;
      transactions: {
        transaction_date: string;
        description: string;
        amount: string | number;
        transaction_type: 'income' | 'expense' | 'card_payment';
        reference_number: string | null;
        installment_current: number | null;
        installment_total: number | null;
      }[];
    }>(`${this.apiUrl}/ai/parse-statement`, {
      file_name: fileName,
      sanitized_lines: sanitizedLines,
    });
  }

  importStatement(payload: {
    account_id?: string | null;
    card_id?: string | null;
    file_hash: string;
    statement_period: string;
    period_start?: string | null;
    period_end?: string | null;
    opening_balance?: number | null;
    closing_balance?: number | null;
    minimum_payment?: number | null;
    payment_due_date?: string | null;
    balance_impact_mode?: BalanceImpactMode;
    transactions: {
      transaction_date: string;
      description: string;
      amount: number;
      transaction_type: 'income' | 'expense' | 'transfer_out' | 'transfer_in' | 'card_payment';
      reference_number: string | null;
      installment_current: number | null;
      installment_total: number | null;
      counterpart_account_id?: string | null;
      needs_review?: boolean;
    }[];
  }): Observable<{
    id: string;
    records_imported: number;
    records_skipped: number;
    balance_updated_count?: number;
    historical_count?: number;
    needs_review_count?: number;
    pdf_closing_balance?: string | null;
    account_balance_after?: string | null;
    balance_discrepancy?: string | null;
    status: string;
  }> {
    return this.http.post<{
      id: string;
      records_imported: number;
      records_skipped: number;
      balance_updated_count?: number;
      historical_count?: number;
      needs_review_count?: number;
      pdf_closing_balance?: string | null;
      account_balance_after?: string | null;
      balance_discrepancy?: string | null;
      status: string;
    }>(`${this.apiUrl}/statements/import`, payload);
  }

  // Email Sync (Gmail)
  getEmailSyncConfig(): Observable<EmailSyncConfig> {
    return this.http.get<EmailSyncConfig>(`${this.apiUrl}/email-sync/config`);
  }

  acceptEmailSyncTerms(termsVersion: string): Observable<EmailSyncConfig> {
    return this.http.post<EmailSyncConfig>(`${this.apiUrl}/email-sync/accept-terms`, {
      terms_version: termsVersion,
    });
  }

  updateEmailSyncSenders(senderRules: EmailSenderRule[]): Observable<EmailSyncConfig> {
    return this.http.put<EmailSyncConfig>(`${this.apiUrl}/email-sync/senders`, {
      sender_rules: senderRules,
    });
  }

  connectGoogleGmail(code: string): Observable<EmailSyncConfig> {
    return this.http.post<EmailSyncConfig>(`${this.apiUrl}/email-sync/oauth/connect`, { code });
  }

  disconnectGoogleGmail(): Observable<EmailSyncConfig> {
    return this.http.post<EmailSyncConfig>(`${this.apiUrl}/email-sync/disconnect`, {});
  }

  triggerEmailSync(
    lookbackDays?: number,
    senderEmails?: string[],
    balanceImpactMode: BalanceImpactMode = 'auto',
    forceRescan = false,
  ): Observable<EmailSyncRunResponse> {
    const body: {
      lookback_days?: number;
      sender_emails?: string[];
      balance_impact_mode?: BalanceImpactMode;
      force_rescan?: boolean;
    } = {
      balance_impact_mode: balanceImpactMode,
      force_rescan: forceRescan,
    };
    if (lookbackDays) body.lookback_days = lookbackDays;
    if (senderEmails && senderEmails.length > 0) body.sender_emails = senderEmails;
    return this.http.post<EmailSyncRunResponse>(`${this.apiUrl}/email-sync/sync`, body);
  }
}
