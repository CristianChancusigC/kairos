import { HttpClient } from '@angular/common/http';
import { Component, inject, signal } from '@angular/core';
import { environment } from '../environments/environment';
import { AuthService } from './core/auth/auth.service';
import { FinanceWorkspaceComponent } from './features/finance/finance-workspace.component';

@Component({
  selector: 'app-root',
  template: `
    <main style="padding: 2rem; font-family: sans-serif;">
      <h1>Kairos</h1>

      @if (auth.isAuthenticated()) {
        <p>
          Sesión iniciada como: <strong>{{ auth.account()?.name }}</strong>
        </p>
        <button (click)="loadProfile()">Probar GET /api/v1/me</button>
        <button (click)="auth.logout()" style="margin-left: 0.5rem;">Cerrar sesión</button>
        <app-finance-workspace />

        @if (profile()) {
          <pre style="margin-top: 1rem; background: #f4f4f4; padding: 1rem;">{{ profile() }}</pre>
        }
      } @else {
        <button (click)="auth.login()">Iniciar sesión con Microsoft Entra</button>
      }
    </main>
  `,
  imports: [FinanceWorkspaceComponent],
})
export class App {
  readonly auth = inject(AuthService);
  private readonly http = inject(HttpClient);
  readonly profile = signal<string | null>(null);

  loadProfile(): void {
    this.http.get(`${environment.apiUrl}/api/v1/me`).subscribe({
      next: (data) => this.profile.set(JSON.stringify(data, null, 2)),
      error: (err) => this.profile.set(`Error ${err.status}: ${JSON.stringify(err.error)}`),
    });
  }
}
