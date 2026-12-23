import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { of } from 'rxjs';
import { vi } from 'vitest';
import type { Bank, FinancialAccount, PaymentCard } from '../../core/models/financial.models';
import { FinancialApiService } from '../../core/services/financial-api.service';
import { FinanceStore } from '../../core/state/finance.store';
import { ConfirmService } from '../../core/ui/confirm.service';
import { ToastService } from '../../core/ui/toast.service';
import { TransactionsComponent } from './transactions.component';

describe('TransactionsComponent', () => {
  const banks: Bank[] = [
    { id: 'b1', name: 'Banco Pichincha', country_code: 'EC' },
    { id: 'b2', name: 'Produbanco', country_code: 'EC' },
  ];
  const accounts: FinancialAccount[] = [
    {
      id: 'a1',
      bank_id: 'b1',
      name: 'Ahorros Principal',
      account_type: 'savings',
      masked_number: '****4432',
      purpose: null,
      current_balance: '1000.00',
      is_active: true,
    },
    {
      id: 'a2',
      bank_id: 'b2',
      name: 'Cuenta Produbanco',
      account_type: 'savings',
      masked_number: '****0374',
      purpose: null,
      current_balance: '500.00',
      is_active: true,
    },
  ];
  const cards: PaymentCard[] = [
    {
      id: 'c1',
      bank_id: 'b1',
      linked_account_id: 'a1',
      name: 'Titanium Visa',
      card_type: 'credit',
      masked_number: '****0188',
      credit_limit: '2000.00',
      cutoff_day: 15,
      payment_due_day: 28,
    },
  ];

  let createTransactionMock: ReturnType<typeof vi.fn>;
  let loadAllMock: ReturnType<typeof vi.fn>;

  beforeEach(async () => {
    createTransactionMock = vi.fn().mockReturnValue(of({}));
    loadAllMock = vi.fn();

    await TestBed.configureTestingModule({
      imports: [TransactionsComponent],
      providers: [
        {
          provide: FinancialApiService,
          useValue: {
            createTransaction: createTransactionMock,
            deleteTransactions: vi.fn(),
            updateTransactionCategory: vi.fn(),
          },
        },
        {
          provide: FinanceStore,
          useValue: {
            banks: signal(banks),
            accounts: signal(accounts),
            cards: signal(cards),
            categories: signal([]),
            transactions: signal([]),
            loading: signal(false),
            ensureLoaded: vi.fn(),
            loadAll: loadAllMock,
          },
        },
        ConfirmService,
        ToastService,
      ],
    }).compileComponents();
  });

  it('filtra cuentas y tarjetas por banco y medio, y muestra banco + nombre + número', () => {
    const fixture = TestBed.createComponent(TransactionsComponent);
    const comp = fixture.componentInstance;

    expect(comp.accountLabel(accounts[0])).toBe('Banco Pichincha · Ahorros Principal (****4432)');
    expect(comp.cardLabel(cards[0])).toBe('Banco Pichincha · Titanium Visa (****0188)');

    comp.onModalBankFilterChange('b2');
    expect(comp.modalAccounts().map((a) => a.id)).toEqual(['a2']);
    expect(comp.modalCards().length).toBe(0);

    comp.onModalBankFilterChange('b1');
    comp.txTarget = 'account:a1';
    comp.onModalKindFilterChange('card');
    expect(comp.modalAccounts().length).toBe(0);
    expect(comp.modalCards().map((c) => c.id)).toEqual(['c1']);
    expect(comp.txTarget).toBe('');
  });

  it('permite registrar un movimiento tanto en cuenta como en tarjeta', () => {
    const fixture = TestBed.createComponent(TransactionsComponent);
    const comp = fixture.componentInstance;

    comp.txTarget = 'card:c1';
    comp.txType = 'expense';
    comp.txDate = '2026-12-10';
    comp.txDesc = 'Supermaxi';
    comp.txAmount = 36.05;
    comp.add();

    expect(createTransactionMock).toHaveBeenCalledWith({
      account_id: null,
      card_id: 'c1',
      transaction_type: 'expense',
      transaction_date: '2026-12-10',
      description: 'Supermaxi',
      amount: 36.05,
      currency: 'USD',
      affects_balance: false,
    });
    expect(loadAllMock).toHaveBeenCalledTimes(1);

    // Registro histórico en cuenta (sin afectar saldo)
    comp.txTarget = 'account:a1';
    comp.txDesc = 'Gasto pasado';
    comp.txAmount = 20;
    comp.txAffectsBalance = false;
    comp.add();

    expect(createTransactionMock).toHaveBeenLastCalledWith({
      account_id: 'a1',
      card_id: null,
      transaction_type: 'expense',
      transaction_date: '2026-12-10',
      description: 'Gasto pasado',
      amount: 20,
      currency: 'USD',
      affects_balance: false,
    });
  });

  it('unifica cuentas y tarjetas en un solo filtro y usa etiquetas claras para movimientos entre cuentas', () => {
    const fixture = TestBed.createComponent(TransactionsComponent);
    const comp = fixture.componentInstance;

    const filterKeys = comp.filters().map((f) => f.key);
    expect(filterKeys).toContain('origin');
    expect(filterKeys).not.toContain('account');
    expect(filterKeys).not.toContain('card');

    const originFilter = comp.filters().find((f) => f.key === 'origin')!;
    const allOpts = typeof originFilter.options === 'function' ? originFilter.options({}) : originFilter.options;
    expect(allOpts.map((o) => `${o.group}:${o.value}`)).toEqual([
      'Cuentas:account:a1',
      'Cuentas:account:a2',
      'Tarjetas:card:c1',
    ]);

    const b2Opts =
      typeof originFilter.options === 'function' ? originFilter.options({ bank: 'b2' }) : originFilter.options;
    expect(b2Opts.map((o) => o.value)).toEqual(['account:a2']);

    expect(
      comp.typeLabel({
        id: 't1',
        account_id: 'a1',
        card_id: null,
        category_id: null,
        transfer_group_id: null,
        transaction_date: '2026-12-10',
        reference_number: null,
        description: 'Envío',
        amount: '50.00',
        currency: 'USD',
        transaction_type: 'transfer_out',
        source: 'manual',
        notes: null,
      }),
    ).toBe('A cuenta propia');

    expect(
      comp.typeLabel({
        id: 't2',
        account_id: 'a2',
        card_id: null,
        category_id: null,
        transfer_group_id: null,
        transaction_date: '2026-12-10',
        reference_number: null,
        description: 'Recibido',
        amount: '50.00',
        currency: 'USD',
        transaction_type: 'transfer_in',
        source: 'manual',
        notes: null,
      }),
    ).toBe('De cuenta propia');
  });
});
