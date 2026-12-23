export interface UserProfile {
  id: string;
  external_auth_id: string;
  email: string;
  full_name: string;
  base_currency: string;
}

export interface UserProfileUpdate {
  full_name: string;
}

export interface Bank {
  id: string;
  name: string;
  country_code: string;
}

export interface BankCreate {
  name: string;
  country_code: string;
}

export type AccountType = 'checking' | 'savings' | 'investment' | 'cash' | 'other';
export type BalanceImpactMode = 'auto' | 'all' | 'none';

export interface FinancialAccount {
  id: string;
  bank_id: string;
  name: string;
  account_type: AccountType;
  masked_number: string;
  purpose: string | null;
  current_balance: string;
  balance_as_of_date?: string | null;
  is_active: boolean;
}

export interface AccountCreate {
  bank_id: string;
  name: string;
  account_type: AccountType;
  masked_number: string;
  purpose?: string | null;
  current_balance: number;
  balance_as_of_date?: string | null;
}

export type CardType = 'credit' | 'debit';

export type AccountUpdate = Partial<AccountCreate> & { is_active?: boolean };

export interface AccountBalanceReconcileRequest {
  actual_balance: number;
  reason: 'interest' | 'transfer' | 'adjustment';
  counterpart_account_id?: string | null;
  reconcile_date?: string | null;
  notes?: string | null;
}

export interface AccountBalanceReconcileResponse {
  account: FinancialAccount;
  delta: string;
  transaction_id: string | null;
}

export interface PaymentCard {
  id: string;
  bank_id: string;
  linked_account_id: string | null;
  name: string;
  card_type: CardType;
  masked_number: string;
  credit_limit: string | null;
  cutoff_day: number | null;
  payment_due_day: number | null;
}

export interface CardCreate {
  bank_id: string;
  linked_account_id?: string | null;
  name: string;
  card_type: CardType;
  masked_number: string;
  credit_limit?: number | null;
  cutoff_day?: number | null;
  payment_due_day?: number | null;
}

export interface Transaction {
  id: string;
  account_id: string | null;
  card_id: string | null;
  category_id: string | null;
  transfer_group_id: string | null;
  transaction_date: string;
  reference_number: string | null;
  description: string;
  amount: string;
  currency: string;
  transaction_type:
    | 'income'
    | 'expense'
    | 'transfer_in'
    | 'transfer_out'
    | 'card_payment'
    | 'balance_adjustment';
  source: string;
  affects_balance?: boolean;
  needs_review?: boolean;
  notes: string | null;
}

export interface TransactionCreate {
  account_id?: string | null;
  card_id?: string | null;
  transaction_date: string;
  description: string;
  amount: number;
  currency: string;
  transaction_type: 'income' | 'expense' | 'card_payment';
  affects_balance?: boolean;
  notes?: string | null;
}

export interface TransactionReclassifyRequest {
  target_type: 'expense' | 'income' | 'card_payment' | 'transfer';
  counterpart_account_id?: string | null;
  description?: string | null;
  notes?: string | null;
  update_counterpart_balance?: boolean;
}

export interface Category {
  id: string;
  user_id: string | null;
  parent_id: string | null;
  name: string;
  icon: string | null;
}

export interface CategoryCreate {
  name: string;
  icon?: string | null;
}

export interface BudgetCreate {
  category_id: string;
  month_year: string; // YYYY-MM
  limit_amount: number;
}

export type GoalPriority = 'high' | 'medium' | 'low';

export interface GoalCreate {
  linked_account_id?: string | null;
  name: string;
  description?: string | null;
  target_amount: number;
  current_amount: number;
  deadline: string; // YYYY-MM-DD
  priority: GoalPriority;
}

export interface GoalContributionCreate {
  amount: number;
  contribution_date: string;
  notes?: string | null;
}

export interface BudgetStatusItem {
  budget_id: string;
  category_id: string;
  category_name: string;
  limit_amount: string;
  spent_amount: string;
  remaining_amount: string;
  percentage_used: string;
  status: 'ok' | 'warning' | 'exceeded';
}

export interface GoalProgressItem {
  goal_id: string;
  name: string;
  priority: GoalPriority;
  status: string;
  target_amount: string;
  current_amount: string;
  remaining_amount: string;
  percentage_completed: string;
  deadline: string;
}

export interface AlertItem {
  severity: 'warning' | 'critical';
  title: string;
  message: string;
}

export interface CategoryBreakdownItem {
  category_id: string | null;
  category_name: string;
  spent_amount: string;
  percentage_of_expenses: string;
}

export interface DashboardSummary {
  month_year: string;
  budgets_month?: string;
  months_covered?: number;
  total_accounts_balance: string;
  monthly_income: string;
  monthly_expenses: string;
  net_cash_flow: string;
  savings_rate_pct?: string | null;
  projected_monthly_expenses: string;
  days_elapsed: number;
  days_in_month: number;
  budgets: BudgetStatusItem[];
  goals: GoalProgressItem[];
  alerts: AlertItem[];
  expenses_by_category: CategoryBreakdownItem[];
}

export interface CashflowSeries {
  mode?: 'cumulative' | 'monthly_bars';
  labels: string[];
  income: number[];
  expense: number[];
  has_data: boolean;
}

export interface AutoCategorizeResponse {
  processed: number;
  categorized: number;
  uncategorized: number;
  remaining_uncategorized?: number;
  remaining_today?: number | null;
  daily_limit?: number | null;
}

export interface PurchaseSimulationRequest {
  item_name: string;
  amount: number;
  installments: number;
  month_year?: string;
}

export interface PurchaseSimulationResponse {
  item_name: string;
  total_amount: string;
  installments: number;
  monthly_impact: string;
  current_total_balance: string;
  balance_after_first_payment: string;
  current_net_cash_flow: string;
  projected_net_cash_flow: string;
  risk_level: 'low' | 'medium' | 'high';
  recommendation: string;
  reference_basis?: string;
  reference_income?: string;
  reference_expenses?: string;
  months_analyzed?: number;
  planned_purchase_month?: string;
  months_until_purchase?: number;
  projected_balance_at_purchase?: string;
  remaining_today?: number | null;
  daily_limit?: number | null;
}

export interface ChatHistoryItem {
  role: 'user' | 'assistant';
  content: string;
}

export interface ChatResponse {
  reply: string;
  tools_used: string[];
  remaining_today?: number | null;
  daily_limit?: number | null;
}

export type EmailSyncStatus = 'disconnected' | 'connected' | 'expired';

export interface EmailSenderRule {
  email: string;
  label: string | null;
  account_id: string | null;
  card_id: string | null;
}

export interface EmailSyncConfig {
  status: EmailSyncStatus;
  google_email: string | null;
  terms_accepted: boolean;
  terms_version: string | null;
  terms_accepted_at: string | null;
  current_terms_version: string;
  sender_rules: EmailSenderRule[];
  connected_at: string | null;
  last_sync_at: string | null;
  last_error: string | null;
  has_refresh_token: boolean;
  google_configured: boolean;
}

export type SyncItemStatus = 'imported' | 'internal_transfer' | 'duplicate' | 'ignored' | 'error';

export interface SyncedTransactionItem {
  status: SyncItemStatus;
  transaction_date: string;
  description: string;
  subject?: string | null;
  amount: string | null;
  transaction_type: 'income' | 'expense' | 'transfer_in' | 'transfer_out' | null;
  method: string;
  target_name: string | null;
  reason?: string | null;
}

export interface EmailSyncRunResponse {
  checked: number;
  already_processed?: number;
  imported: number;
  internal_transfers?: number;
  duplicates: number;
  ignored: number;
  errors: number;
  status: EmailSyncStatus;
  last_sync_at: string | null;
  items: SyncedTransactionItem[];
}