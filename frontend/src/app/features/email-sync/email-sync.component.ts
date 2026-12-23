import { DatePipe } from '@angular/common';
import { Component, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { firstValueFrom } from 'rxjs';
import type {
  BalanceImpactMode,
  EmailSenderRule,
  EmailSyncConfig,
  EmailSyncRunResponse,
  FinancialAccount,
  PaymentCard,
  SyncItemStatus,
  SyncedTransactionItem,
} from '../../core/models/financial.models';
import { FinancialApiService } from '../../core/services/financial-api.service';
import { GoogleIdentityService } from '../../core/services/google-identity.service';
import { FinanceStore } from '../../core/state/finance.store';
import { ConfirmService } from '../../core/ui/confirm.service';
import { ToastService } from '../../core/ui/toast.service';
import { errorDetail, formatMoney } from '../../core/utils/format';
import { ActionMenuComponent, ActionMenuItem } from '../../shared/components/action-menu/action-menu.component';
import { EmptyStateComponent } from '../../shared/components/empty-state/empty-state.component';
import { ModalComponent } from '../../shared/components/modal/modal.component';
import { SkeletonComponent } from '../../shared/components/skeleton/skeleton.component';

const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;

@Component({
  selector: 'app-email-sync',
  imports: [
    FormsModule,
    DatePipe,
    ActionMenuComponent,
    EmptyStateComponent,
    ModalComponent,
    SkeletonComponent,
  ],
  templateUrl: './email-sync.component.html',
})
export class EmailSyncComponent {
  private readonly api = inject(FinancialApiService);
  private readonly googleIdentity = inject(GoogleIdentityService);
  private readonly confirmService = inject(ConfirmService);
  private readonly toast = inject(ToastService);
  protected readonly store = inject(FinanceStore);
  protected readonly money = formatMoney;

  readonly loading = signal(true);
  readonly config = signal<EmailSyncConfig | null>(null);
  readonly acceptingTerms = signal(false);
  readonly connecting = signal(false);
  readonly disconnecting = signal(false);
  readonly syncing = signal(false);
  readonly savingSenders = signal(false);
  readonly lastSyncResult = signal<EmailSyncRunResponse | null>(null);
  readonly resultFilter = signal<'all' | 'saved' | 'duplicate' | 'ignored' | 'error'>('all');
  readonly resultPage = signal(1);
  readonly resultPageSize = 10;

  readonly senderRowMenu: ActionMenuItem[] = [
    { id: 'edit', label: 'Editar', icon: 'edit' },
    { id: 'delete', label: 'Eliminar', icon: 'trash', danger: true },
  ];

  // Modal de edición de remitente
  readonly editingSenderOriginalEmail = signal<string | null>(null);
  editSenderEmail = '';
  editSenderLabel = '';
  editSenderTarget = '';

  readonly filteredResultItems = computed<SyncedTransactionItem[]>(() => {
    const items = this.lastSyncResult()?.items ?? [];
    const filter = this.resultFilter();
    if (filter === 'all') return items;
    if (filter === 'saved') {
      return items.filter((it) => it.status === 'imported' || it.status === 'internal_transfer');
    }
    return items.filter((it) => it.status === filter);
  });

  readonly totalResultPages = computed(() =>
    Math.max(1, Math.ceil(this.filteredResultItems().length / this.resultPageSize)),
  );

  readonly pagedResultItems = computed<SyncedTransactionItem[]>(() => {
    const list = this.filteredResultItems();
    const safePage = Math.min(this.resultPage(), this.totalResultPages());
    const start = (safePage - 1) * this.resultPageSize;
    return list.slice(start, start + this.resultPageSize);
  });

  readonly resultRangeLabel = computed(() => {
    const total = this.filteredResultItems().length;
    if (total === 0) return '0 resultados';
    const safePage = Math.min(this.resultPage(), this.totalResultPages());
    const start = (safePage - 1) * this.resultPageSize + 1;
    const end = Math.min(safePage * this.resultPageSize, total);
    return `Mostrando ${start}–${end} de ${total}`;
  });

  readonly termsChecked = signal(false);
  readonly showPrivacyDetails = signal(false);
  syncLookbackDays = 7;
  syncBalanceMode: BalanceImpactMode = 'auto';
  forceRescan = false;

  // Modal de nuevo remitente
  readonly addSenderOpen = signal(false);
  newSenderEmail = '';
  newSenderLabel = '';
  readonly selectedBankId = signal('');
  newSenderTarget = '';

  // Filtros y selección para búsqueda selectiva de remitentes
  readonly listBankFilterId = signal('');
  readonly listKindFilter = signal<'all' | 'account' | 'card' | 'unassigned'>('all');
  readonly selectedSyncSenders = signal<Set<string>>(new Set());

  readonly bankNames = computed(() => new Map(this.store.banks().map((b) => [b.id, b.name])));

  readonly visibleSenderRules = computed(() => {
    const rules = this.config()?.sender_rules ?? [];
    const bankId = this.listBankFilterId();
    const kind = this.listKindFilter();
    return rules.filter((rule) => {
      if (bankId && this.ruleBankId(rule) !== bankId) return false;
      if (kind === 'account' && !rule.account_id) return false;
      if (kind === 'card' && !rule.card_id) return false;
      if (kind === 'unassigned' && (rule.account_id || rule.card_id)) return false;
      return true;
    });
  });

  readonly selectedSyncSenderList = computed(() => {
    const rules = this.config()?.sender_rules ?? [];
    const selected = this.selectedSyncSenders();
    return rules.map((r) => r.email).filter((email) => selected.has(email));
  });

  readonly searchScopeSummary = computed(() => {
    const rules = this.config()?.sender_rules ?? [];
    if (rules.length === 0) {
      return 'Agrega al menos un remitente abajo para habilitar la búsqueda.';
    }
    const selected = this.selectedSyncSenders();
    const active = rules.filter((r) => selected.has(r.email));
    if (active.length === 0) {
      return 'Ningún remitente activo. Enciende al menos un interruptor "Buscar" abajo.';
    }
    if (active.length === rules.length) {
      return `Se revisarán todos tus remitentes configurados (${rules.length}).`;
    }
    const labels = active.slice(0, 3).map((r) => r.label || r.email);
    const extra = active.length > 3 ? ` y ${active.length - 3} más` : '';
    return `Búsqueda selectiva en ${active.length} de ${rules.length}: ${labels.join(', ')}${extra}.`;
  });

  readonly allVisibleSendersSelected = computed(() => {
    const visible = this.visibleSenderRules();
    if (visible.length === 0) return false;
    const selected = this.selectedSyncSenders();
    return visible.every((r) => selected.has(r.email));
  });

  readonly filteredAccounts = computed(() => {
    const bankId = this.selectedBankId();
    const list = this.store.accounts();
    return bankId ? list.filter((a) => a.bank_id === bankId) : list;
  });

  readonly filteredCards = computed(() => {
    const bankId = this.selectedBankId();
    const list = this.store.cards();
    return bankId ? list.filter((c) => c.bank_id === bankId) : list;
  });

  readonly hasValidTerms = computed(() => {
    const cfg = this.config();
    return Boolean(cfg && cfg.terms_accepted && cfg.terms_version === cfg.current_terms_version);
  });

  readonly canConnect = computed(() => {
    const cfg = this.config();
    return Boolean(
      cfg &&
        cfg.google_configured &&
        this.hasValidTerms() &&
        !this.connecting() &&
        !this.disconnecting() &&
        !this.syncing(),
    );
  });

  readonly canSyncNow = computed(() => {
    const cfg = this.config();
    return Boolean(
      cfg &&
        cfg.status === 'connected' &&
        this.selectedSyncSenderList().length > 0 &&
        !this.syncing() &&
        !this.connecting() &&
        !this.disconnecting(),
    );
  });

  readonly statusBadge = computed(() => {
    const status = this.config()?.status ?? 'disconnected';
    if (status === 'connected') {
      return { label: 'Conectado', css: 'bg-gain/15 text-gain border-gain/30' };
    }
    if (status === 'expired') {
      return { label: 'Expirado — Renovar', css: 'bg-caution/15 text-caution border-caution/30' };
    }
    return { label: 'Sin conectar', css: 'bg-line text-muted border-line' };
  });

  constructor() {
    this.store.ensureLoaded();
    this.loadConfig();
  }

  loadConfig(): void {
    this.loading.set(true);
    this.api.getEmailSyncConfig().subscribe({
      next: (cfg) => {
        this.config.set(cfg);
        this.selectedSyncSenders.set(new Set(cfg.sender_rules.map((r) => r.email)));
        this.loading.set(false);
      },
      error: (err) => {
        this.loading.set(false);
        this.toast.error(errorDetail(err, 'No se pudo cargar la configuración de correo'));
      },
    });
  }

  ruleBankId(rule: EmailSenderRule): string | null {
    if (rule.account_id) {
      return this.store.accounts().find((a) => a.id === rule.account_id)?.bank_id ?? null;
    }
    if (rule.card_id) {
      return this.store.cards().find((c) => c.id === rule.card_id)?.bank_id ?? null;
    }
    return null;
  }

  ruleBankName(rule: EmailSenderRule): string | null {
    const bid = this.ruleBankId(rule);
    return bid ? (this.bankNames().get(bid) ?? null) : null;
  }

  isSenderSelected(email: string): boolean {
    return this.selectedSyncSenders().has(email);
  }

  toggleSenderSelection(email: string, checked: boolean): void {
    this.selectedSyncSenders.update((prev) => {
      const next = new Set(prev);
      if (checked) next.add(email);
      else next.delete(email);
      return next;
    });
  }

  toggleAllVisibleSenders(checked: boolean): void {
    const visibleEmails = this.visibleSenderRules().map((r) => r.email);
    this.selectedSyncSenders.update((prev) => {
      const next = new Set(prev);
      for (const email of visibleEmails) {
        if (checked) next.add(email);
        else next.delete(email);
      }
      return next;
    });
  }

  selectOnlyVisibleSenders(): void {
    this.selectedSyncSenders.set(new Set(this.visibleSenderRules().map((r) => r.email)));
  }

  selectAllSenders(): void {
    const all = this.config()?.sender_rules.map((r) => r.email) ?? [];
    this.listBankFilterId.set('');
    this.listKindFilter.set('all');
    this.selectedSyncSenders.set(new Set(all));
  }

  clearSelectedSenders(): void {
    this.selectedSyncSenders.set(new Set());
  }

  accountLabel(acc: FinancialAccount): string {
    const bank = this.bankNames().get(acc.bank_id);
    return bank ? `${bank} · ${acc.name} (${acc.masked_number})` : `${acc.name} (${acc.masked_number})`;
  }

  cardLabel(card: PaymentCard): string {
    const bank = this.bankNames().get(card.bank_id);
    return bank ? `${bank} · ${card.name} (${card.masked_number})` : `${card.name} (${card.masked_number})`;
  }

  ruleTargetValue(rule: EmailSenderRule): string {
    if (rule.account_id) return `account:${rule.account_id}`;
    if (rule.card_id) return `card:${rule.card_id}`;
    return '';
  }

  onBankFilterChange(bankId: string): void {
    this.selectedBankId.set(bankId);
    if (!this.newSenderTarget || !bankId) return;

    const [kind, id] = this.newSenderTarget.split(':');
    const visible =
      kind === 'account'
        ? this.filteredAccounts().some((a) => a.id === id)
        : this.filteredCards().some((c) => c.id === id);
    if (!visible) {
      this.newSenderTarget = '';
    }
  }

  acceptTerms(): void {
    const cfg = this.config();
    if (!cfg || !this.termsChecked() || this.acceptingTerms()) return;

    this.acceptingTerms.set(true);
    this.api.acceptEmailSyncTerms(cfg.current_terms_version).subscribe({
      next: (updated) => {
        this.config.set(updated);
        this.acceptingTerms.set(false);
        this.toast.success('Condiciones de privacidad aceptadas');
      },
      error: (err) => {
        this.acceptingTerms.set(false);
        this.toast.error(errorDetail(err, 'No se pudieron guardar las condiciones'));
      },
    });
  }

  async connectGmail(): Promise<void> {
    if (!this.canConnect()) return;

    this.connecting.set(true);
    try {
      const code = await this.googleIdentity.requestGmailAuthCode();
      const updated = await firstValueFrom(this.api.connectGoogleGmail(code));
      this.config.set(updated);
      this.toast.success(
        updated.google_email
          ? `Gmail conectado (${updated.google_email})`
          : 'Gmail conectado correctamente',
      );
    } catch (err) {
      const msg =
        err instanceof Error ? err.message : errorDetail(err, 'No se pudo conectar Gmail');
      this.toast.error(msg);
    } finally {
      this.connecting.set(false);
    }
  }

  async disconnectGmail(): Promise<void> {
    const ok = await this.confirmService.confirm({
      title: 'Desconectar Gmail',
      message:
        'Se revocará el acceso en Google y se eliminará el token cifrado de Kairos. ' +
        'Tus movimientos ya importados y tus remitentes configurados se conservarán.',
      confirmLabel: 'Desconectar',
      destructive: true,
    });
    if (!ok) return;

    this.disconnecting.set(true);
    this.api.disconnectGoogleGmail().subscribe({
      next: (updated) => {
        this.config.set(updated);
        this.disconnecting.set(false);
        this.toast.success('Gmail desconectado y permiso revocado');
      },
      error: (err) => {
        this.disconnecting.set(false);
        this.toast.error(errorDetail(err, 'No se pudo desconectar Gmail'));
      },
    });
  }

  syncNow(): void {
    if (!this.canSyncNow()) return;

    const totalConfigured = this.config()?.sender_rules.length ?? 0;
    const selectedEmails = this.selectedSyncSenderList();
    const senderFilter =
      selectedEmails.length < totalConfigured ? selectedEmails : undefined;

    this.syncing.set(true);
    this.api
      .triggerEmailSync(this.syncLookbackDays, senderFilter, this.syncBalanceMode, this.forceRescan)
      .subscribe({
      next: (res) => {
        this.syncing.set(false);
        this.resultFilter.set('all');
        this.resultPage.set(1);
        this.lastSyncResult.set(res);
        this.config.update((prev) =>
          prev
            ? {
                ...prev,
                status: res.status,
                last_sync_at: res.last_sync_at,
                last_error: null,
              }
            : prev,
        );

        if (res.imported > 0) {
          this.store.loadAll();
          this.toast.success(
            `Se guardaron ${res.imported} movimiento(s) nuevo(s) desde Gmail (${res.duplicates} duplicado(s), ${res.ignored} omitido(s)).`,
          );
        } else if (res.checked === 0 && (res.already_processed ?? 0) > 0) {
          this.toast.success(
            `Sin correos nuevos (${res.already_processed} correo(s) en este rango ya habían sido revisados antes). Activa "Re-escanear ya revisados" para volver a analizarlos.`,
          );
        } else if (res.checked === 0) {
          this.toast.success('No se encontraron correos en Gmail para los remitentes y días elegidos.');
        } else {
          this.toast.success(
            `Revisión completada: ${res.checked} correo(s) analizado(s), sin movimientos nuevos (${res.duplicates} duplicado(s), ${res.ignored} omitido(s)).`,
          );
        }
      },
      error: (err) => {
        this.syncing.set(false);
        if (err?.status === 409) {
          // Token expirado (invalid_grant): recargamos el estado para mostrar "Expirado — Renovar"
          this.loadConfig();
        }
        this.toast.error(errorDetail(err, 'No se pudo completar la búsqueda de correos'));
      },
    });
  }

  methodLabel(method: string): string {
    if (method === 'regex') return 'Plantilla';
    if (method === 'llm') return 'IA';
    return method;
  }

  itemStatusBadge(status: SyncItemStatus): { label: string; css: string } {
    switch (status) {
      case 'imported':
        return { label: 'Guardado', css: 'bg-gain/15 text-gain' };
      case 'internal_transfer':
        return { label: 'Entre mis cuentas', css: 'bg-brand/15 text-brand' };
      case 'duplicate':
        return { label: 'Duplicado', css: 'bg-caution/15 text-caution' };
      case 'ignored':
        return { label: 'Omitido', css: 'bg-line text-muted' };
      case 'error':
        return { label: 'Error', css: 'bg-loss/15 text-loss' };
    }
  }

  setResultFilter(filter: 'all' | 'saved' | 'duplicate' | 'ignored' | 'error'): void {
    this.resultFilter.set(filter);
    this.resultPage.set(1);
  }

  prevResultPage(): void {
    this.resultPage.update((p) => Math.max(1, p - 1));
  }

  nextResultPage(): void {
    this.resultPage.update((p) => Math.min(this.totalResultPages(), p + 1));
  }

  onSenderAction(action: string, rule: EmailSenderRule): void {
    if (action === 'edit') this.openEditSender(rule);
    else if (action === 'delete') void this.removeSender(rule.email);
  }

  openEditSender(rule: EmailSenderRule): void {
    this.editingSenderOriginalEmail.set(rule.email);
    this.editSenderEmail = rule.email;
    this.editSenderLabel = rule.label ?? '';
    this.editSenderTarget = this.ruleTargetValue(rule);
  }

  closeEditSender(): void {
    this.editingSenderOriginalEmail.set(null);
  }

  saveEditedSender(): void {
    const cfg = this.config();
    const originalEmail = this.editingSenderOriginalEmail();
    if (!cfg || !originalEmail || this.savingSenders()) return;

    const email = this.editSenderEmail.trim().toLowerCase();
    if (!EMAIL_RE.test(email)) {
      this.toast.error('Ingresa un correo electrónico válido.');
      return;
    }
    if (email !== originalEmail && cfg.sender_rules.some((r) => r.email === email)) {
      this.toast.error('Ya existe otro remitente con ese correo.');
      return;
    }

    const [kind, id] = this.editSenderTarget ? this.editSenderTarget.split(':') : ['', ''];
    const updatedRule: EmailSenderRule = {
      email,
      label: this.editSenderLabel.trim() || null,
      account_id: kind === 'account' && id ? id : null,
      card_id: kind === 'card' && id ? id : null,
    };

    const nextRules = cfg.sender_rules.map((r) => (r.email === originalEmail ? updatedRule : r));
    this.persistSenders(nextRules, 'Remitente actualizado', () => {
      this.closeEditSender();
    });
  }

  openAddSender(): void {
    this.newSenderEmail = '';
    this.newSenderLabel = '';
    this.selectedBankId.set('');
    this.newSenderTarget = '';
    this.addSenderOpen.set(true);
  }

  closeAddSender(): void {
    this.addSenderOpen.set(false);
  }

  addSender(): void {
    const cfg = this.config();
    if (!cfg || this.savingSenders()) return;

    const email = this.newSenderEmail.trim().toLowerCase();
    if (!EMAIL_RE.test(email)) {
      this.toast.error('Ingresa un correo electrónico válido (ej. notificaciones@banco.com).');
      return;
    }

    if (cfg.sender_rules.some((r) => r.email === email)) {
      this.toast.error('Ese remitente ya está en tu lista.');
      return;
    }

    const [kind, id] = this.newSenderTarget ? this.newSenderTarget.split(':') : ['', ''];
    const nextRule: EmailSenderRule = {
      email,
      label: this.newSenderLabel.trim() || null,
      account_id: kind === 'account' && id ? id : null,
      card_id: kind === 'card' && id ? id : null,
    };

    this.persistSenders([...cfg.sender_rules, nextRule], 'Remitente agregado', () => {
      this.newSenderEmail = '';
      this.newSenderLabel = '';
      this.newSenderTarget = '';
      this.addSenderOpen.set(false);
    });
  }

  updateRuleTarget(email: string, targetValue: string): void {
    const cfg = this.config();
    if (!cfg || this.savingSenders()) return;

    const [kind, id] = targetValue ? targetValue.split(':') : ['', ''];
    const nextRules = cfg.sender_rules.map((rule) =>
      rule.email === email
        ? {
            ...rule,
            account_id: kind === 'account' && id ? id : null,
            card_id: kind === 'card' && id ? id : null,
          }
        : rule,
    );

    this.persistSenders(nextRules, 'Destino actualizado');
  }

  async removeSender(email: string): Promise<void> {
    const cfg = this.config();
    if (!cfg || this.savingSenders()) return;

    const ok = await this.confirmService.confirm({
      title: 'Eliminar remitente',
      message: `¿Eliminar "${email}" de tus remitentes monitoreados? Los movimientos ya guardados no se borrarán.`,
      confirmLabel: 'Eliminar',
      destructive: true,
    });
    if (!ok) return;

    const nextRules = cfg.sender_rules.filter((r) => r.email !== email);
    this.persistSenders(nextRules, 'Remitente eliminado');
  }

  private persistSenders(
    rules: EmailSenderRule[],
    successMsg: string,
    onSuccess?: () => void,
  ): void {
    this.savingSenders.set(true);
    this.api.updateEmailSyncSenders(rules).subscribe({
      next: (updated) => {
        const prevEmails = new Set((this.config()?.sender_rules ?? []).map((r) => r.email));
        const validEmails = new Set(updated.sender_rules.map((r) => r.email));
        this.config.set(updated);
        this.selectedSyncSenders.update((prev) => {
          const next = new Set<string>();
          for (const email of validEmails) {
            // Conserva selección previa y marca automáticamente cualquier remitente recién agregado
            if (prev.has(email) || !prevEmails.has(email)) {
              next.add(email);
            }
          }
          return next;
        });
        this.savingSenders.set(false);
        onSuccess?.();
        this.toast.success(successMsg);
      },
      error: (err) => {
        this.savingSenders.set(false);
        this.toast.error(errorDetail(err, 'No se pudieron guardar los remitentes'));
      },
    });
  }
}
