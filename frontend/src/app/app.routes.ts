import { Routes } from '@angular/router';
import { authGuard, guestGuard } from './core/auth/auth.guard';
import { ShellComponent } from './layout/shell.component';

export const routes: Routes = [
  {
    path: 'login',
    canActivate: [guestGuard],
    loadComponent: () => import('./features/login/login.component').then((m) => m.LoginComponent),
  },
  {
    path: '',
    component: ShellComponent,
    canActivate: [authGuard],
    children: [
      { path: '', pathMatch: 'full', redirectTo: 'dashboard' },
      {
        path: 'dashboard',
        loadComponent: () => import('./features/dashboard/dashboard.component').then((m) => m.DashboardComponent),
      },
      {
        path: 'cuentas',
        loadComponent: () => import('./features/accounts/accounts.component').then((m) => m.AccountsComponent),
      },
      {
        path: 'movimientos',
        loadComponent: () => import('./features/transactions/transactions.component').then((m) => m.TransactionsComponent),
      },
      {
        path: 'presupuestos',
        loadComponent: () => import('./features/budgets/budgets.component').then((m) => m.BudgetsComponent),
      },
      {
        path: 'metas',
        loadComponent: () => import('./features/goals/goals.component').then((m) => m.GoalsComponent),
      },
      {
        path: 'importar',
        loadComponent: () => import('./features/import/pdf-import.component').then((m) => m.PdfImportComponent),
      },
      {
        path: 'correo',
        loadComponent: () => import('./features/email-sync/email-sync.component').then((m) => m.EmailSyncComponent),
      },
      {
        path: 'asistente',
        loadComponent: () => import('./features/assistant/assistant.component').then((m) => m.AssistantComponent),
      },
    ],
  },
  { path: '**', redirectTo: '' },
];
