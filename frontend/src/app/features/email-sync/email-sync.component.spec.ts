import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { of } from 'rxjs';
import { vi } from 'vitest';
import type { Bank, EmailSyncConfig, FinancialAccount, PaymentCard } from '../../core/models/financial.models';
import { FinancialApiService } from '../../core/services/financial-api.service';
import { GoogleIdentityService } from '../../core/services/google-identity.service';
import { FinanceStore } from '../../core/state/finance.store';
import { ConfirmService } from '../../core/ui/confirm.service';
import { ToastService } from '../../core/ui/toast.service';
import { EmailSyncComponent } from './email-sync.component';

function baseConfig(overrides: Partial<EmailSyncConfig> = {}): EmailSyncConfig {
  return {
    status: 'disconnected',
    google_email: null,
    terms_accepted: false,
    terms_version: null,
    terms_accepted_at: null,
    current_terms_version: 'v1.0',
    sender_rules: [],
    connected_at: null,
    last_sync_at: null,
    last_error: null,
    has_refresh_token: false,
    google_configured: true,
    ...overrides,
  };
}

describe('EmailSyncComponent', () => {
  const banks: Bank[] = [{ id: 'b1', name: 'Banco Pichincha', country_code: 'EC' }];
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
  ];
  const cards: PaymentCard[] = [];

  let apiMock: {
    getEmailSyncConfig: ReturnType<typeof vi.fn>;
    acceptEmailSyncTerms: ReturnType<typeof vi.fn>;
    updateEmailSyncSenders: ReturnType<typeof vi.fn>;
    connectGoogleGmail: ReturnType<typeof vi.fn>;
    disconnectGoogleGmail: ReturnType<typeof vi.fn>;
    triggerEmailSync: ReturnType<typeof vi.fn>;
  };

  beforeEach(async () => {
    apiMock = {
      getEmailSyncConfig: vi.fn().mockReturnValue(of(baseConfig())),
      acceptEmailSyncTerms: vi.fn(),
      updateEmailSyncSenders: vi.fn(),
      connectGoogleGmail: vi.fn(),
      disconnectGoogleGmail: vi.fn(),
      triggerEmailSync: vi.fn(),
    };

    await TestBed.configureTestingModule({
      imports: [EmailSyncComponent],
      providers: [
        { provide: FinancialApiService, useValue: apiMock },
        { provide: GoogleIdentityService, useValue: { requestGmailAuthCode: vi.fn() } },
        {
          provide: FinanceStore,
          useValue: {
            banks: signal(banks),
            accounts: signal(accounts),
            cards: signal(cards),
            ensureLoaded: vi.fn(),
          },
        },
        ConfirmService,
        ToastService,
      ],
    }).compileComponents();
  });

  it('bloquea la conexión con Gmail hasta aceptar las condiciones de privacidad', () => {
    const fixture = TestBed.createComponent(EmailSyncComponent);
    const comp = fixture.componentInstance;

    expect(comp.hasValidTerms()).toBe(false);
    expect(comp.canConnect()).toBe(false);

    apiMock.acceptEmailSyncTerms.mockReturnValue(
      of(
        baseConfig({
          terms_accepted: true,
          terms_version: 'v1.0',
          terms_accepted_at: '2026-12-10T19:00:00Z',
        }),
      ),
    );

    comp.termsChecked.set(true);
    comp.acceptTerms();

    expect(apiMock.acceptEmailSyncTerms).toHaveBeenCalledWith('v1.0');
    expect(comp.hasValidTerms()).toBe(true);
    expect(comp.canConnect()).toBe(true);
  });

  it('agrega un remitente normalizado con cuenta destino', () => {
    const fixture = TestBed.createComponent(EmailSyncComponent);
    const comp = fixture.componentInstance;

    apiMock.updateEmailSyncSenders.mockReturnValue(
      of(
        baseConfig({
          sender_rules: [
            {
              email: 'notificaciones@pichincha.com',
              label: 'Pichincha',
              account_id: 'a1',
              card_id: null,
            },
          ],
        }),
      ),
    );

    comp.newSenderEmail = ' Notificaciones@Pichincha.COM ';
    comp.newSenderLabel = 'Pichincha';
    comp.newSenderTarget = 'account:a1';
    comp.addSender();

    expect(apiMock.updateEmailSyncSenders).toHaveBeenCalledWith([
      {
        email: 'notificaciones@pichincha.com',
        label: 'Pichincha',
        account_id: 'a1',
        card_id: null,
      },
    ]);
    expect(comp.config()?.sender_rules.length).toBe(1);
    expect(comp.newSenderEmail).toBe('');
  });

  it('permite sincronizar bajo demanda solo cuando está conectado y con remitentes', () => {
    apiMock.getEmailSyncConfig.mockReturnValue(
      of(
        baseConfig({
          status: 'connected',
          terms_accepted: true,
          terms_version: 'v1.0',
          sender_rules: [
            {
              email: 'notificaciones@pichincha.com',
              label: 'Pichincha',
              account_id: 'a1',
              card_id: null,
            },
          ],
        }),
      ),
    );
    const fixture = TestBed.createComponent(EmailSyncComponent);
    const comp = fixture.componentInstance;

    expect(comp.canSyncNow()).toBe(true);
  });

  it('pagina los resultados de búsqueda y reinicia la página al cambiar el filtro', () => {
    const fixture = TestBed.createComponent(EmailSyncComponent);
    const comp = fixture.componentInstance;

    const items = Array.from({ length: 13 }, (_, idx) => ({
      gmail_message_id: `msg-${idx + 1}`,
      subject: `Consumo ${idx + 1}`,
      sender: 'notificaciones@pichincha.com',
      status: idx < 11 ? ('imported' as const) : ('duplicate' as const),
      reason: idx < 11 ? 'Guardado' : 'Ya existe',
      amount: '10.00',
      transaction_date: '2026-12-10',
      transaction_type: 'expense' as const,
      description: `Comercio ${idx + 1}`,
      method: 'regex',
      target_name: 'Cuenta Principal',
    }));

    comp.lastSyncResult.set({
      checked: 13,
      imported: 11,
      duplicates: 2,
      ignored: 0,
      errors: 0,
      status: 'connected',
      last_sync_at: '2026-12-10T20:00:00Z',
      items,
    });

    expect(comp.totalResultPages()).toBe(2);
    expect(comp.pagedResultItems().length).toBe(10);

    comp.nextResultPage();
    expect(comp.resultPage()).toBe(2);
    expect(comp.pagedResultItems().length).toBe(3);

    comp.setResultFilter('duplicate');
    expect(comp.resultPage()).toBe(1);
    expect(comp.totalResultPages()).toBe(1);
    expect(comp.pagedResultItems().length).toBe(2);
  });

  it('permite editar, eliminar un remitente con confirmación y refleja el alcance de búsqueda', async () => {
    const initialRules = [
      {
        email: 'alertas@pichincha.com',
        label: 'Pichincha',
        account_id: 'a1',
        card_id: null,
      },
      {
        email: 'bancaenlinea@produbanco.com',
        label: 'Produbanco',
        account_id: null,
        card_id: null,
      },
    ];
    apiMock.getEmailSyncConfig.mockReturnValue(of(baseConfig({ sender_rules: initialRules })));

    const fixture = TestBed.createComponent(EmailSyncComponent);
    const comp = fixture.componentInstance;
    const confirmService = TestBed.inject(ConfirmService);
    vi.spyOn(confirmService, 'confirm').mockResolvedValue(true);

    // Al desactivar uno, el resumen refleja la búsqueda selectiva
    comp.toggleSenderSelection('bancaenlinea@produbanco.com', false);
    expect(comp.searchScopeSummary()).toContain('1 de 2');
    expect(comp.searchScopeSummary()).toContain('Pichincha');

    // Editar primer remitente
    const editedRules = [
      {
        email: 'notificaciones@pichincha.com',
        label: 'Pichincha Nuevo',
        account_id: 'a1',
        card_id: null,
      },
      initialRules[1],
    ];
    apiMock.updateEmailSyncSenders.mockReturnValueOnce(of(baseConfig({ sender_rules: editedRules })));

    comp.openEditSender(initialRules[0]);
    comp.editSenderEmail = 'Notificaciones@Pichincha.com';
    comp.editSenderLabel = 'Pichincha Nuevo';
    comp.saveEditedSender();

    expect(apiMock.updateEmailSyncSenders).toHaveBeenCalledWith(editedRules);
    expect(comp.editingSenderOriginalEmail()).toBeNull();

    // Eliminar segundo remitente desde el menú de la fila
    apiMock.updateEmailSyncSenders.mockReturnValueOnce(
      of(baseConfig({ sender_rules: [editedRules[0]] })),
    );

    await comp.removeSender('bancaenlinea@produbanco.com');
    expect(apiMock.updateEmailSyncSenders).toHaveBeenLastCalledWith([editedRules[0]]);
    expect(comp.config()?.sender_rules.length).toBe(1);
  });
});
