import { HttpErrorResponse } from '@angular/common/http';
import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { of, throwError } from 'rxjs';
import { vi } from 'vitest';
import type { Bank, FinancialAccount, PaymentCard } from '../../core/models/financial.models';
import type { ParsedStatement } from '../../core/pdf/statement-parser.models';
import { StatementParserService } from '../../core/pdf/statement-parser.service';
import { FinancialApiService } from '../../core/services/financial-api.service';
import { FinanceStore } from '../../core/state/finance.store';
import { ToastService } from '../../core/ui/toast.service';
import { PdfImportComponent } from './pdf-import.component';

function makeParsed(hash: string, period: string, amount = 25): ParsedStatement {
  return {
    parserName: 'Banco Pichincha',
    fileHash: hash,
    statementPeriod: period,
    transactions: [
      {
        transaction_date: `${period}-05`,
        description: `Compra ${period}`,
        amount,
        transaction_type: 'expense',
        reference_number: null,
        installment_current: null,
        installment_total: null,
        selected: true,
      },
    ],
    rawLinesPreview: [],
  };
}

describe('PdfImportComponent', () => {
  const banks: Bank[] = [
    { id: 'b1', name: 'Banco Pichincha', country_code: 'EC' },
    { id: 'b2', name: 'Diners Club', country_code: 'EC' },
  ];
  const accounts: FinancialAccount[] = [
    {
      id: 'a1',
      bank_id: 'b1',
      name: 'Cuenta Principal',
      account_type: 'savings',
      masked_number: '****8305',
      purpose: null,
      current_balance: '1000.00',
      is_active: true,
    },
    {
      id: 'a2',
      bank_id: 'b2',
      name: 'Cuenta Diners',
      account_type: 'checking',
      masked_number: '****9999',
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
      masked_number: '****7348',
      credit_limit: '3000.00',
      cutoff_day: 15,
      payment_due_day: 28,
    },
  ];

  let parsePdfMock: ReturnType<typeof vi.fn>;
  let importStatementMock: ReturnType<typeof vi.fn>;
  let parseStatementWithAiMock: ReturnType<typeof vi.fn>;
  let loadAllMock: ReturnType<typeof vi.fn>;

  beforeEach(async () => {
    parsePdfMock = vi.fn();
    importStatementMock = vi.fn();
    parseStatementWithAiMock = vi.fn();
    loadAllMock = vi.fn();

    await TestBed.configureTestingModule({
      imports: [PdfImportComponent],
      providers: [
        { provide: StatementParserService, useValue: { parsePdf: parsePdfMock } },
        {
          provide: FinancialApiService,
          useValue: {
            importStatement: importStatementMock,
            parseStatementWithAi: parseStatementWithAiMock,
          },
        },
        {
          provide: FinanceStore,
          useValue: {
            banks: signal(banks),
            accounts: signal(accounts),
            cards: signal(cards),
            ensureLoaded: vi.fn(),
            loadAll: loadAllMock,
          },
        },
        ToastService,
      ],
    }).compileComponents();
  });

  it('muestra el nombre del banco en cuentas/tarjetas y filtra por banco', () => {
    const fixture = TestBed.createComponent(PdfImportComponent);
    const comp = fixture.componentInstance;

    expect(comp.accountLabel(accounts[0])).toBe('Banco Pichincha · Cuenta Principal (****8305)');
    expect(comp.cardLabel(cards[0])).toBe('Banco Pichincha · Titanium Visa (****7348)');
    expect(comp.filteredAccounts().length).toBe(2);

    comp.onBankFilterChange('b1');
    expect(comp.filteredAccounts().map((a) => a.id)).toEqual(['a1']);
    expect(comp.filteredCards().map((c) => c.id)).toEqual(['c1']);

    comp.onBankFilterChange('b2');
    expect(comp.filteredAccounts().map((a) => a.id)).toEqual(['a2']);
    expect(comp.filteredCards().length).toBe(0);
  });

  it('procesa múltiples PDFs en lote, omite hashes duplicados e importa en cola tolerando 409', async () => {
    const fixture = TestBed.createComponent(PdfImportComponent);
    const comp = fixture.componentInstance;

    parsePdfMock
      .mockResolvedValueOnce(makeParsed('hash-1', '2026-01'))
      .mockResolvedValueOnce(makeParsed('hash-1', '2026-01')) // duplicado en la misma selección
      .mockResolvedValueOnce(makeParsed('hash-2', '2026-02'))
      .mockResolvedValueOnce(makeParsed('hash-3', '2026-03'));

    const files = [
      new File(['a'], 'enero.pdf', { type: 'application/pdf' }),
      new File(['a'], 'enero-copia.pdf', { type: 'application/pdf' }),
      new File(['b'], 'febrero.pdf', { type: 'application/pdf' }),
      new File(['c'], 'marzo.pdf', { type: 'application/pdf' }),
    ];

    await comp.processFiles(files);

    expect(comp.items().length).toBe(3);
    expect(comp.stats().readyFiles).toBe(3);

    // Destino global = cuenta a1; archivo 3 sobrescribe con tarjeta c1
    comp.globalTarget.set('account:a1');
    comp.setItemTarget(comp.items()[2].id, 'card:c1');

    importStatementMock
      .mockReturnValueOnce(of({ id: 'imp-1', records_imported: 1, records_skipped: 0, status: 'completed' }))
      .mockReturnValueOnce(
        throwError(
          () =>
            new HttpErrorResponse({
              status: 409,
              error: { detail: 'Este estado de cuenta (file_hash) ya fue importado previamente' },
            }),
        ),
      )
      .mockReturnValueOnce(of({ id: 'imp-3', records_imported: 1, records_skipped: 0, status: 'completed' }));

    await comp.confirmBatchImport();

    expect(importStatementMock).toHaveBeenCalledTimes(3);
    expect(importStatementMock.mock.calls[0][0].account_id).toBe('a1');
    expect(importStatementMock.mock.calls[0][0].balance_impact_mode).toBe('auto');
    expect(importStatementMock.mock.calls[2][0].card_id).toBe('c1');
    expect(comp.items().map((i) => i.status)).toEqual(['imported', 'duplicate', 'imported']);
    // Una sola recarga global al finalizar el lote
    expect(loadAllMock).toHaveBeenCalledTimes(1);
  });

  it('usa fallback de IA con líneas anonimizadas cuando la plantilla local no detecta movimientos', async () => {
    const fixture = TestBed.createComponent(PdfImportComponent);
    const comp = fixture.componentInstance;

    parsePdfMock.mockResolvedValueOnce({
      parserName: 'Formato no reconocido',
      fileHash: 'hash-ai-1',
      statementPeriod: '2026-11',
      transactions: [],
      rawLinesPreview: ['2026-11-05 SUPERMAXI 42.50'],
      sanitizedLines: ['2026-11-05 SUPERMAXI 42.50'],
    } satisfies ParsedStatement);

    parseStatementWithAiMock.mockReturnValueOnce(
      of({
        statement_period: '2026-11',
        transactions: [
          {
            transaction_date: '2026-11-05',
            description: 'SUPERMAXI',
            amount: '42.50',
            transaction_type: 'expense',
            reference_number: 'REF123',
            installment_current: null,
            installment_total: null,
          },
        ],
      }),
    );

    const file = new File(['x'], 'estado-otro-banco.pdf', { type: 'application/pdf' });
    await comp.processFiles([file]);

    expect(parseStatementWithAiMock).toHaveBeenCalledWith('estado-otro-banco.pdf', [
      '2026-11-05 SUPERMAXI 42.50',
    ]);
    expect(comp.items().length).toBe(1);
    expect(comp.items()[0].status).toBe('ready');
    expect(comp.items()[0].parsed?.parserName).toContain('IA');
    expect(comp.items()[0].parsed?.transactions.length).toBe(1);
    expect(comp.items()[0].parsed?.transactions[0].amount).toBe(42.5);
  });
});
