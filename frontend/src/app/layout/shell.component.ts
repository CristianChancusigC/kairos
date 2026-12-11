import { NgTemplateOutlet } from '@angular/common';
import { Component, computed, inject, signal } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { FormsModule } from '@angular/forms';
import { NavigationEnd, Router, RouterLink, RouterLinkActive, RouterOutlet } from '@angular/router';
import { filter, map } from 'rxjs';
import { AuthService } from '../core/auth/auth.service';
import { HealthService } from '../core/services/health.service';
import { FinanceStore } from '../core/state/finance.store';
import { BalanceVisibilityService } from '../core/ui/balance-visibility.service';
import { ThemeMode, ThemeService } from '../core/ui/theme.service';
import { ToastService } from '../core/ui/toast.service';
import { ConfirmDialogComponent } from '../shared/components/confirm-dialog/confirm-dialog.component';
import { IconComponent } from '../shared/components/icon/icon.component';
import { ModalComponent } from '../shared/components/modal/modal.component';
import { ToastContainerComponent } from '../shared/components/toast-container/toast-container.component';

interface NavItem {
  path: string;
  label: string;
  icon: string;
  ai?: boolean;
}

@Component({
  selector: 'app-shell',
  imports: [
    NgTemplateOutlet,
    FormsModule,
    RouterOutlet,
    RouterLink,
    RouterLinkActive,
    ConfirmDialogComponent,
    ToastContainerComponent,
    ModalComponent,
    IconComponent,
  ],
  templateUrl: './shell.component.html',
})
export class ShellComponent {
  protected readonly auth = inject(AuthService);
  protected readonly theme = inject(ThemeService);
  protected readonly balances = inject(BalanceVisibilityService);
  protected readonly health = inject(HealthService);
  protected readonly store = inject(FinanceStore);
  private readonly toast = inject(ToastService);
  private readonly router = inject(Router);

  constructor() {
    void this.initBackendConnection();
  }

  readonly collapsed = signal(false);
  readonly drawerOpen = signal(false);
  readonly settingsOpen = signal(false);
  readonly profileName = signal('');
  readonly savingProfile = signal(false);

  readonly themeOptions: { mode: ThemeMode; label: string; icon: string }[] = [
    {
      mode: 'light',
      label: 'Claro',
      icon: 'M12 8a4 4 0 100 8 4 4 0 000-8zM12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4',
    },
    { mode: 'dark', label: 'Oscuro', icon: 'M21 12.8A9 9 0 1111.2 3a7 7 0 009.8 9.8z' },
  ];

  readonly nav: NavItem[] = [
    { path: '/dashboard', label: 'Dashboard', icon: 'M3 12l9-9 9 9M5 10v10h5v-6h4v6h5V10' },
    { path: '/cuentas', label: 'Cuentas y tarjetas', icon: 'M3 7h18v12H3zM3 11h18M7 15h3' },
    { path: '/movimientos', label: 'Movimientos', icon: 'M7 4v16m0 0l-3-3m3 3l3-3M17 20V4m0 0l-3 3m3-3l3 3' },
    { path: '/presupuestos', label: 'Presupuestos', icon: 'M12 3v9h9A9 9 0 1112 3z' },
    { path: '/metas', label: 'Metas', icon: 'M12 21a9 9 0 100-18 9 9 0 000 18zm0-5a4 4 0 100-8 4 4 0 000 8zm0-3a1 1 0 100-2 1 1 0 000 2z' },
    { path: '/importar', label: 'Importar PDF', icon: 'M12 16V4m0 0l-4 4m4-4l4 4M4 16v4h16v-4' },
    { path: '/correo', label: 'Correo (Gmail)', icon: 'M4 6h16a2 2 0 012 2v8a2 2 0 01-2 2H4a2 2 0 01-2-2V8a2 2 0 012-2zm0 0l8 6 8-6' },
    { path: '/asistente', label: 'Asistente IA', icon: 'M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8zM19 16l.7 2.3L22 19l-2.3.7L19 22l-.7-2.3L16 19l2.3-.7z', ai: true },
  ];

  private readonly url = toSignal(
    this.router.events.pipe(
      filter((e): e is NavigationEnd => e instanceof NavigationEnd),
      map((e) => e.urlAfterRedirects),
    ),
    { initialValue: this.router.url },
  );

  readonly title = computed(() => this.nav.find((n) => this.url().startsWith(n.path))?.label ?? 'Kairos');
  readonly userName = this.store.displayName;
  readonly userEmail = this.store.userEmail;
  readonly initials = computed(() =>
    this.userName()
      .split(/\s+/)
      .filter(Boolean)
      .slice(0, 2)
      .map((p) => p.charAt(0).toUpperCase())
      .join('') || 'U',
  );
  readonly canSaveProfile = computed(() => {
    const trimmed = this.profileName().trim();
    return trimmed.length > 0 && trimmed !== this.userName().trim() && !this.savingProfile();
  });

  private async initBackendConnection(): Promise<void> {
    const ready = await this.health.waitUntilReady();
    if (ready) {
      this.store.loadUser();
    }
  }

  async retryConnection(): Promise<void> {
    const ready = await this.health.retry();
    if (ready) {
      this.store.loadUser();
    }
  }

  openSettings(): void {
    this.profileName.set(this.userName());
    this.settingsOpen.set(true);
  }

  saveProfileName(): void {
    if (!this.canSaveProfile()) return;
    this.savingProfile.set(true);
    this.store.updateUserName(this.profileName().trim()).subscribe({
      next: (updated) => {
        this.profileName.set(updated.full_name);
        this.savingProfile.set(false);
        this.toast.success('Nombre actualizado');
      },
      error: (err) => {
        this.savingProfile.set(false);
        this.toast.error(err?.error?.detail ?? 'No se pudo actualizar el nombre');
      },
    });
  }

  closeDrawer(): void {
    this.drawerOpen.set(false);
  }

  logout(): void {
    this.settingsOpen.set(false);
    void this.auth.logout();
  }
}
