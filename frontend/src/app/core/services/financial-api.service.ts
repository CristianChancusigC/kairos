import { HttpClient } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import { Observable } from 'rxjs';
import { environment } from '../../../environments/environment';
import type {
  AccountCreate,
  Bank,
  BankCreate,
  CardCreate,
  FinancialAccount,
  PaymentCard,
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
