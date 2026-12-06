import { NgTemplateOutlet } from '@angular/common';
import { Component, computed, inject, signal } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { NavigationEnd, Router, RouterLink, RouterLinkActive, RouterOutlet } from '@angular/router';
import { filter, map } from 'rxjs';
import { AuthService } from '../core/auth/auth.service';
import { ThemeService } from '../core/ui/theme.service';
import { ConfirmDialogComponent } from '../shared/components/confirm-dialog/confirm-dialog.component';
import { ToastContainerComponent } from '../shared/components/toast-container/toast-container.component';

interface NavItem {
  path: string;
  label: string;
  icon: string;
  ai?: boolean;
}

@Component({
  selector: 'app-shell',
  imports: [NgTemplateOutlet, RouterOutlet, RouterLink, RouterLinkActive, ConfirmDialogComponent, ToastContainerComponent],
  templateUrl: './shell.component.html',
})
export class ShellComponent {
  protected readonly auth = inject(AuthService);
  protected readonly theme = inject(ThemeService);
  private readonly router = inject(Router);

  readonly collapsed = signal(false);
  readonly drawerOpen = signal(false);

  readonly nav: NavItem[] = [
    { path: '/dashboard', label: 'Dashboard', icon: 'M3 12l9-9 9 9M5 10v10h5v-6h4v6h5V10' },
    { path: '/cuentas', label: 'Cuentas y tarjetas', icon: 'M3 7h18v12H3zM3 11h18M7 15h3' },
    { path: '/movimientos', label: 'Movimientos', icon: 'M7 4v16m0 0l-3-3m3 3l3-3M17 20V4m0 0l-3 3m3-3l3 3' },
    { path: '/presupuestos', label: 'Presupuestos', icon: 'M12 3v9h9A9 9 0 1112 3z' },
    { path: '/metas', label: 'Metas', icon: 'M12 21a9 9 0 100-18 9 9 0 000 18zm0-5a4 4 0 100-8 4 4 0 000 8zm0-3a1 1 0 100-2 1 1 0 000 2z' },
    { path: '/importar', label: 'Importar PDF', icon: 'M12 16V4m0 0l-4 4m4-4l4 4M4 16v4h16v-4' },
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
  readonly userName = computed(() => this.auth.account()?.name ?? 'Usuario');
  readonly initials = computed(() =>
    this.userName()
      .split(/\s+/)
      .slice(0, 2)
      .map((p) => p.charAt(0).toUpperCase())
      .join(''),
  );

  closeDrawer(): void {
    this.drawerOpen.set(false);
  }
}
