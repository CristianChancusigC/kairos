import { Component, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import type { GoalPriority } from '../../core/models/financial.models';
import { FinancialApiService } from '../../core/services/financial-api.service';
import { FinanceStore } from '../../core/state/finance.store';
import { ConfirmService } from '../../core/ui/confirm.service';
import { ToastService } from '../../core/ui/toast.service';
import { errorDetail, formatMoney, localTodayIso } from '../../core/utils/format';
import { ActionMenuComponent, ActionMenuItem } from '../../shared/components/action-menu/action-menu.component';
import { EmptyStateComponent } from '../../shared/components/empty-state/empty-state.component';
import { ModalComponent } from '../../shared/components/modal/modal.component';
import { SkeletonComponent } from '../../shared/components/skeleton/skeleton.component';
import { NumericOnlyDirective } from '../../shared/directives/numeric-only.directive';

type Dialog = 'goal' | 'contribute' | null;

@Component({
  selector: 'app-goals',
  imports: [FormsModule, ModalComponent, EmptyStateComponent, SkeletonComponent, ActionMenuComponent, NumericOnlyDirective],
  templateUrl: './goals.component.html',
})
export class GoalsComponent {
  private readonly api = inject(FinancialApiService);
  private readonly toast = inject(ToastService);
  private readonly confirmService = inject(ConfirmService);
  protected readonly store = inject(FinanceStore);
  protected readonly money = formatMoney;

  readonly dialog = signal<Dialog>(null);
  readonly saving = signal(false);
  readonly contributeGoal = signal<{ id: string; name: string } | null>(null);
  readonly goalMenu: ActionMenuItem[] = [
    { id: 'delete', label: 'Eliminar', icon: 'trash', danger: true },
  ];

  goalName = '';
  goalTarget = 0;
  goalCurrent = 0;
  goalDeadline = localTodayIso(new Date(new Date().setMonth(new Date().getMonth() + 6)));
  goalPriority: GoalPriority = 'high';
  contributionAmount = 50;

  constructor() {
    this.store.ensureLoaded();
  }

  onGoalAction(action: string, goalId: string, name: string): void {
    if (action === 'delete') void this.remove(goalId, name);
  }

  close(): void {
    this.dialog.set(null);
    this.contributeGoal.set(null);
  }

  priorityLabel(p: GoalPriority): string {
    return { high: 'Alta', medium: 'Media', low: 'Baja' }[p];
  }

  statusLabel(status: string): string {
    return (
      {
        active: 'Activa',
        in_progress: 'En progreso',
        completed: 'Completada',
        paused: 'Pausada',
        cancelled: 'Cancelada',
      }[status] ?? status
    );
  }

  barWidth(pct: string): number {
    return Math.min(100, Math.max(0, Number(pct)));
  }

  addGoal(): void {
    if (!this.goalName.trim() || this.goalTarget <= 0) return;
    this.saving.set(true);
    this.api
      .createGoal({
        name: this.goalName,
        target_amount: Number(this.goalTarget),
        current_amount: Number(this.goalCurrent || 0),
        deadline: this.goalDeadline,
        priority: this.goalPriority,
      })
      .subscribe({
        next: () => {
          this.goalName = '';
          this.goalTarget = 0;
          this.goalCurrent = 0;
          this.done('Meta creada');
        },
        error: (err) => this.fail(err, 'Error al crear objetivo'),
      });
  }

  startContribution(goalId: string, name: string): void {
    this.contributeGoal.set({ id: goalId, name });
    this.contributionAmount = 50;
    this.dialog.set('contribute');
  }

  contribute(): void {
    const goal = this.contributeGoal();
    if (!goal || this.contributionAmount <= 0) return;
    this.saving.set(true);
    this.api
      .addGoalContribution(goal.id, {
        amount: Number(this.contributionAmount),
        contribution_date: localTodayIso(),
        notes: 'Aporte rápido',
      })
      .subscribe({
        next: () => this.done('Aporte registrado'),
        error: (err) => this.fail(err, 'Error al registrar aporte'),
      });
  }

  async remove(goalId: string, name: string): Promise<void> {
    const ok = await this.confirmService.confirm({
      title: 'Eliminar meta',
      message: `¿Seguro que deseas eliminar la meta "${name}"?`,
      confirmLabel: 'Eliminar',
      destructive: true,
    });
    if (!ok) return;
    this.api.deleteGoal(goalId).subscribe({
      next: () => {
        this.toast.success('Meta eliminada');
        this.store.loadSummary();
      },
      error: (err) => this.toast.error(errorDetail(err, 'Error al eliminar objetivo')),
    });
  }

  private done(msg: string): void {
    this.saving.set(false);
    this.close();
    this.toast.success(msg);
    this.store.loadSummary();
  }

  private fail(err: unknown, fallback: string): void {
    this.saving.set(false);
    this.toast.error(errorDetail(err, fallback));
  }
}
