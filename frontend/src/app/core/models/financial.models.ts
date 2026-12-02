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

export interface FinancialAccount {
  id: string;
  bank_id: string;
  name: string;
  account_type: AccountType;
  masked_number: string;
  purpose: string | null;
  current_balance: string;
  is_active: boolean;
}

export interface AccountCreate {
  bank_id: string;
  name: string;
  account_type: AccountType;
  masked_number: string;
  purpose?: string | null;
  current_balance: number;
}

export type CardType = 'credit' | 'debit';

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
  transaction_type: 'income' | 'expense' | 'transfer_in' | 'transfer_out';
  source: string;
  notes: string | null;
}

export interface TransactionCreate {
  account_id?: string | null;
  card_id?: string | null;
  transaction_date: string;
  description: string;
  amount: number;
  currency: string;
  transaction_type: 'income' | 'expense';
  notes?: string | null;
}