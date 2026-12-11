import { Component, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import type { Category } from '../../core/models/financial.models';
import { FinancialApiService } from '../../core/services/financial-api.service';
import { FinanceStore } from '../../core/state/finance.store';
import { ConfirmService } from '../../core/ui/confirm.service';
import { ToastService } from '../../core/ui/toast.service';
import { errorDetail, formatMoney } from '../../core/utils/format';
import { ActionMenuComponent, ActionMenuItem } from '../../shared/components/action-menu/action-menu.component';
import { EmptyStateComponent } from '../../shared/components/empty-state/empty-state.component';
import { ModalComponent } from '../../shared/components/modal/modal.component';
import { SkeletonComponent } from '../../shared/components/skeleton/skeleton.component';
import { NumericOnlyDirective } from '../../shared/directives/numeric-only.directive';

type Dialog = 'category' | 'budget' | 'edit-category' | 'delete-category' | null;

@Component({
  selector: 'app-budgets',
  imports: [FormsModule, ModalComponent, EmptyStateComponent, SkeletonComponent, ActionMenuComponent, NumericOnlyDirective],
  templateUrl: './budgets.component.html',
})
export class BudgetsComponent {
  private readonly api = inject(FinancialApiService);
  private readonly toast = inject(ToastService);
  private readonly confirmService = inject(ConfirmService);
  protected readonly store = inject(FinanceStore);
  protected readonly money = formatMoney;

  readonly dialog = signal<Dialog>(null);
  readonly saving = signal(false);
  readonly targetCat = signal<Category | null>(null);
  readonly categoryMenu: ActionMenuItem[] = [
    { id: 'edit', label: 'Editar', icon: 'edit' },
    { id: 'delete', label: 'Eliminar', icon: 'trash', danger: true },
  ];
  readonly budgetMenu: ActionMenuItem[] = [
    { id: 'delete', label: 'Eliminar', icon: 'trash', danger: true },
  ];

  catName = '';
  editName = '';
  replacementCatId = '';
  budgetCategoryId = '';
  budgetLimit = 0;

  constructor() {
    this.store.ensureLoaded();
  }

  onCategoryAction(action: string, cat: Category): void {
    if (action === 'edit') this.startEdit(cat);
    else if (action === 'delete') this.startDelete(cat);
  }

  onBudgetAction(action: string, budgetId: string, categoryName: string): void {
    if (action === 'delete') void this.removeBudget(budgetId, categoryName);
  }

  close(): void {
    this.dialog.set(null);
    this.targetCat.set(null);
  }

  barWidth(pct: string): number {
    return Math.min(100, Math.max(0, Number(pct)));
  }

  barColor(status: string): string {
    return status === 'exceeded' ? 'bg-loss' : status === 'warning' ? 'bg-caution' : 'bg-gain';
  }

  addCategory(): void {
    if (!this.catName.trim()) return;
    this.mutate(this.api.createCategory({ name: this.catName }), 'Categoría creada', 'Error al crear categoría', () => (this.catName = ''), true);
  }

  startEdit(cat: Category): void {
    this.targetCat.set(cat);
    this.editName = cat.name;
    this.dialog.set('edit-category');
  }

  saveEdit(): void {
    const cat = this.targetCat();
    if (!cat || !this.editName.trim()) return;
    this.mutate(this.api.updateCategory(cat.id, { name: this.editName }), 'Categoría actualizada', 'Error al editar categoría', () => undefined, true);
  }

  startDelete(cat: Category): void {
    this.targetCat.set(cat);
    this.replacementCatId = '';
    this.dialog.set('delete-category');
  }

  confirmDelete(): void {
    const cat = this.targetCat();
    if (!cat) return;
    this.mutate(
      this.api.deleteCategory(cat.id, this.replacementCatId || null),
      'Categoría eliminada',
      'Error al eliminar categoría',
      () => undefined,
      true,
    );
  }

  addBudget(): void {
    if (!this.budgetCategoryId || this.budgetLimit <= 0) return;
    this.mutate(
      this.api.createBudget({
        category_id: this.budgetCategoryId,
        month_year: this.store.selectedMonth(),
        limit_amount: Number(this.budgetLimit),
      }),
      'Presupuesto definido',
      'Error al crear presupuesto',
      () => (this.budgetLimit = 0),
      false,
    );
  }

  async removeBudget(id: string, name: string): Promise<void> {
    const ok = await this.confirmService.confirm({
      title: 'Eliminar presupuesto',
      message: `¿Seguro que deseas eliminar el presupuesto de "${name}"?`,
      confirmLabel: 'Eliminar',
      destructive: true,
    });
    if (!ok) return;
    this.api.deleteBudget(id).subscribe({
      next: () => {
        this.toast.success('Presupuesto eliminado');
        this.store.loadSummary();
      },
      error: (err) => this.toast.error(errorDetail(err, 'Error al eliminar presupuesto')),
    });
  }

  private mutate(
    request: { subscribe: (o: { next: () => void; error: (e: unknown) => void }) => unknown },
    okMsg: string,
    errMsg: string,
    reset: () => void,
    reloadAll: boolean,
  ): void {
    this.saving.set(true);
    request.subscribe({
      next: () => {
        reset();
        this.saving.set(false);
        this.close();
        this.toast.success(okMsg);
        if (reloadAll) this.store.loadAll();
        else this.store.loadSummary();
      },
      error: (err) => {
        this.saving.set(false);
        this.toast.error(errorDetail(err, errMsg));
      },
    });
  }
}
