import { CommonModule } from '@angular/common';
import { Component, OnInit, inject, input, output, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import type { Category, DashboardSummary, GoalPriority } from '../../core/models/financial.models';
import { FinancialApiService } from '../../core/services/financial-api.service';

@Component({
  selector: 'app-planning-dashboard',
  standalone: true,
  imports: [CommonModule, FormsModule],
  template: `
    <section style="border:1px solid #e5e7eb; padding:16px; border-radius:8px; margin-bottom:20px;">
      <div
        style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:8px;"
      >
        <h3 style="margin:0;">Dashboard y Planificación</h3>
        <label style="font-size:14px;">
          Mes:
          <input type="month" [ngModel]="selectedMonth()" (ngModelChange)="onMonthChange($event)" />
        </label>
      </div>

      @if (errorMsg()) {
        <div
          style="background:#fee2e2; color:#991b1b; padding:10px; border-radius:6px; margin-top:12px;"
        >
          {{ errorMsg() }}
        </div>
      }

      @if (summary(); as s) {
        <!-- ALERTAS -->
        @if (s.alerts.length > 0) {
          <div style="margin-top:12px; display:flex; flex-direction:column; gap:8px;">
            @for (alert of s.alerts; track $index) {
              <div
                [style.background]="alert.severity === 'critical' ? '#fee2e2' : '#fef3c7'"
                [style.color]="alert.severity === 'critical' ? '#991b1b' : '#92400e'"
                style="padding:10px; border-radius:6px; font-size:14px;"
              >
                <strong>{{ alert.title }}:</strong> {{ alert.message }}
              </div>
            }
          </div>
        }

        <!-- KPIs -->
        <div
          style="display:grid; grid-template-columns:repeat(auto-fit, minmax(160px, 1fr)); gap:10px; margin-top:14px;"
        >
          <div style="background:#f9fafb; padding:12px; border-radius:6px;">
            <div style="font-size:12px; color:#6b7280;">Saldo Total Cuentas</div>
            <strong style="font-size:18px;">\${{ s.total_accounts_balance }}</strong>
          </div>
          <div style="background:#f0fdf4; padding:12px; border-radius:6px;">
            <div style="font-size:12px; color:#166534;">Ingresos ({{ s.month_year }})</div>
            <strong style="font-size:18px; color:#166534;">\${{ s.monthly_income }}</strong>
          </div>
          <div style="background:#fef2f2; padding:12px; border-radius:6px;">
            <div style="font-size:12px; color:#991b1b;">Gastos ({{ s.month_year }})</div>
            <strong style="font-size:18px; color:#991b1b;">\${{ s.monthly_expenses }}</strong>
          </div>
          <div style="background:#f9fafb; padding:12px; border-radius:6px;">
            <div style="font-size:12px; color:#6b7280;">Flujo Neto</div>
            <strong style="font-size:18px;">\${{ s.net_cash_flow }}</strong>
          </div>
          <div style="background:#eff6ff; padding:12px; border-radius:6px;">
            <div style="font-size:12px; color:#1e40af;">Proyección Cierre Mes</div>
            <strong style="font-size:18px; color:#1e40af;"
              >\${{ s.projected_monthly_expenses }}</strong
            >
            <div style="font-size:11px; color:#4b5563;">
              Día {{ s.days_elapsed }} de {{ s.days_in_month }}
            </div>
          </div>
        </div>

        <!-- GASTOS POR CATEGORÍA (INDEPENDIENTE DE PRESUPUESTOS) -->
        <div style="margin-top:20px; border-top:1px solid #e5e7eb; padding-top:14px;">
          <h4>Distribución de Gastos por Categoría ({{ s.month_year }})</h4>
          @if (s.expenses_by_category.length === 0) {
            <p style="font-size:13px; color:#6b7280;">No hay gastos registrados en este mes.</p>
          } @else {
            @for (item of s.expenses_by_category; track item.category_id ?? 'uncat') {
              <div style="margin-bottom:8px;">
                <div style="display:flex; justify-content:space-between; font-size:14px;">
                  <span
                    ><strong>{{ item.category_name }}</strong></span
                  >
                  <span
                    >\${{ item.spent_amount }} ({{ item.percentage_of_expenses }}% de tus
                    gastos)</span
                  >
                </div>
                <div
                  style="height:8px; background:#e5e7eb; border-radius:4px; overflow:hidden; margin-top:4px;"
                >
                  <div
                    [style.width.%]="+item.percentage_of_expenses"
                    [style.background]="item.category_id ? '#4f46e5' : '#9ca3af'"
                    style="height:100%;"
                  ></div>
                </div>
              </div>
            }
          }
        </div>

        <!-- CATEGORÍAS + PRESUPUESTOS -->
        <div style="margin-top:20px; border-top:1px solid #e5e7eb; padding-top:14px;">
          <h4>Categorías y Presupuestos ({{ s.month_year }})</h4>

          <form
            (ngSubmit)="addCategory()"
            style="display:flex; gap:8px; flex-wrap:wrap; margin-bottom:10px;"
          >
            <input
              [(ngModel)]="newCatName"
              name="catName"
              placeholder="Nueva categoría (Ej: Alimentación)"
              required
            />
            <button type="submit">Crear Categoría</button>
          </form>

          @if (categories().length > 0) {
            <div style="display:flex; gap:8px; flex-wrap:wrap; margin-bottom:14px;">
              @for (cat of categories(); track cat.id) {
                <div
                  style="display:flex; align-items:center; gap:4px; background:#f3f4f6; padding:4px 8px; border-radius:6px; font-size:13px;"
                >
                  @if (editingCatId() === cat.id) {
                    <input
                      [(ngModel)]="editingCatName"
                      [name]="'editCat_' + cat.id"
                      style="width:130px;"
                    />
                    <button type="button" (click)="saveCategoryEdit(cat.id)">Guardar</button>
                    <button type="button" (click)="cancelCategoryEdit()">Cancelar</button>
                  } @else {
                    <span>{{ cat.name }}</span>
                    <button type="button" (click)="startCategoryEdit(cat)" style="font-size:11px;">
                      Editar
                    </button>
                    <button
                      type="button"
                      (click)="startCategoryDelete(cat)"
                      style="font-size:11px; color:#991b1b;"
                    >
                      Eliminar
                    </button>
                  }
                </div>
              }
            </div>
          }

          @if (deletingCat(); as target) {
            <div
              style="background:#fef2f2; border:1px solid #fecaca; padding:10px; border-radius:6px; margin-bottom:14px; font-size:13px;"
            >
              <p style="margin:0 0 8px 0; color:#991b1b;">
                ¿Seguro que deseas eliminar la categoría <strong>{{ target.name }}</strong>?
              </p>
              <div style="display:flex; gap:8px; align-items:center; flex-wrap:wrap;">
                <label>
                  Si está en uso, mover sus movimientos a:
                  <select
                    [(ngModel)]="replacementCatId"
                    name="replacementCatId"
                    style="margin-left:4px;"
                  >
                    <option value="">Dejar sin categoría</option>
                    @for (other of categories(); track other.id) {
                      @if (other.id !== target.id) {
                        <option [value]="other.id">{{ other.name }}</option>
                      }
                    }
                  </select>
                </label>
                <button
                  type="button"
                  (click)="confirmCategoryDelete()"
                  style="background:#dc2626; color:white; border:none; padding:4px 10px; border-radius:4px;"
                >
                  Confirmar eliminación
                </button>
                <button type="button" (click)="cancelCategoryDelete()">Cancelar</button>
              </div>
            </div>
          }

          <form
            (ngSubmit)="addBudget()"
            style="display:flex; gap:8px; flex-wrap:wrap; margin-bottom:12px;"
          >
            <select [(ngModel)]="newBudgetCategoryId" name="bCat" required>
              <option value="">Selecciona categoría...</option>
              @for (cat of categories(); track cat.id) {
                <option [value]="cat.id">{{ cat.name }}</option>
              }
            </select>
            <input
              type="number"
              step="0.01"
              [(ngModel)]="newBudgetLimit"
              name="bLimit"
              placeholder="Límite mensual ($)"
              required
              style="width:140px;"
            />
            <button type="submit">Definir Presupuesto</button>
          </form>

          @for (b of s.budgets; track b.budget_id) {
            <div style="margin-bottom:10px; padding:10px; background:#f9fafb; border-radius:6px;">
              <div style="display:flex; justify-content:space-between; font-size:14px;">
                <strong>{{ b.category_name }}</strong>
                <span>
                  \${{ b.spent_amount }} / \${{ b.limit_amount }} ({{ b.percentage_used }}%)
                  <button (click)="removeBudget(b.budget_id)" style="margin-left:8px;">
                    Eliminar
                  </button>
                </span>
              </div>
              <div
                style="height:8px; background:#e5e7eb; border-radius:4px; overflow:hidden; margin-top:6px;"
              >
                <div
                  [style.width.%]="+b.percentage_used > 100 ? 100 : +b.percentage_used"
                  [style.background]="
                    b.status === 'exceeded'
                      ? '#dc2626'
                      : b.status === 'warning'
                        ? '#f59e0b'
                        : '#16a34a'
                  "
                  style="height:100%;"
                ></div>
              </div>
            </div>
          }
        </div>

        <!-- OBJETIVOS FINANCIEROS -->
        <div style="margin-top:20px; border-top:1px solid #e5e7eb; padding-top:14px;">
          <h4>Objetivos Financieros ({{ s.goals.length }})</h4>

          <form
            (ngSubmit)="addGoal()"
            style="display:flex; gap:8px; flex-wrap:wrap; margin-bottom:12px;"
          >
            <input
              [(ngModel)]="newGoalName"
              name="gName"
              placeholder="Ej: Fondo de emergencia"
              required
            />
            <input
              type="number"
              step="0.01"
              [(ngModel)]="newGoalTarget"
              name="gTarget"
              placeholder="Meta ($)"
              required
              style="width:100px;"
            />
            <input
              type="number"
              step="0.01"
              [(ngModel)]="newGoalCurrent"
              name="gCurrent"
              placeholder="Inicial ($)"
              style="width:100px;"
            />
            <input type="date" [(ngModel)]="newGoalDeadline" name="gDeadline" required />
            <select [(ngModel)]="newGoalPriority" name="gPriority">
              <option value="high">Prioridad Alta</option>
              <option value="medium">Prioridad Media</option>
              <option value="low">Prioridad Baja</option>
            </select>
            <button type="submit">Crear Meta</button>
          </form>

          @for (g of s.goals; track g.goal_id) {
            <div style="margin-bottom:10px; padding:10px; background:#f9fafb; border-radius:6px;">
              <div
                style="display:flex; justify-content:space-between; flex-wrap:wrap; gap:8px; font-size:14px;"
              >
                <div>
                  <strong>{{ g.name }}</strong>
                  <span style="margin-left:6px; font-size:12px; color:#4b5563;">
                    [{{ g.priority }} · {{ g.status }} · Fecha límite: {{ g.deadline }}]
                  </span>
                </div>
                <div>
                  \${{ g.current_amount }} / \${{ g.target_amount }} ({{ g.percentage_completed }}%)
                  <button (click)="contributeToGoal(g.goal_id)" style="margin-left:8px;">
                    + Aportar $50
                  </button>
                  <button (click)="removeGoal(g.goal_id)" style="margin-left:4px;">Eliminar</button>
                </div>
              </div>
              <div
                style="height:8px; background:#e5e7eb; border-radius:4px; overflow:hidden; margin-top:6px;"
              >
                <div
                  [style.width.%]="+g.percentage_completed"
                  style="height:100%; background:#2563eb;"
                ></div>
              </div>
            </div>
          }
        </div>
      }
    </section>
  `,
})
export class PlanningDashboardComponent implements OnInit {
  private readonly api = inject(FinancialApiService);

  readonly categories = input<Category[]>([]);
  readonly changed = output<void>();

  readonly selectedMonth = signal(new Date().toISOString().slice(0, 7));
  readonly summary = signal<DashboardSummary | null>(null);
  readonly errorMsg = signal<string | null>(null);
  readonly editingCatId = signal<string | null>(null);
  readonly deletingCat = signal<Category | null>(null);

  replacementCatId = '';
  newCatName = '';
  newBudgetCategoryId = '';
  editingCatName = '';
  newBudgetLimit = 0;

  newGoalName = '';
  newGoalTarget = 0;
  newGoalCurrent = 0;
  newGoalDeadline = new Date(new Date().setMonth(new Date().getMonth() + 6))
    .toISOString()
    .slice(0, 10);
  newGoalPriority: GoalPriority = 'high';

  ngOnInit(): void {
    this.loadSummary();
  }

  loadSummary(): void {
    this.errorMsg.set(null);
    this.api.getDashboardSummary(this.selectedMonth()).subscribe({
      next: (res) => this.summary.set(res),
      error: (err) => this.errorMsg.set(err?.error?.detail ?? 'Error al cargar dashboard'),
    });
  }

  onMonthChange(month: string): void {
    this.selectedMonth.set(month);
    this.loadSummary();
  }

  addCategory(): void {
    if (!this.newCatName.trim()) return;
    this.api.createCategory({ name: this.newCatName }).subscribe({
      next: () => {
        this.newCatName = '';
        this.changed.emit();
        this.loadSummary();
      },
      error: (err) => this.errorMsg.set(err?.error?.detail ?? 'Error al crear categoría'),
    });
  }

  startCategoryEdit(cat: Category): void {
    this.editingCatId.set(cat.id);
    this.editingCatName = cat.name;
  }

  cancelCategoryEdit(): void {
    this.editingCatId.set(null);
    this.editingCatName = '';
  }

  saveCategoryEdit(catId: string): void {
    if (!this.editingCatName.trim()) return;
    this.api.updateCategory(catId, { name: this.editingCatName }).subscribe({
      next: () => {
        this.cancelCategoryEdit();
        this.changed.emit();
        this.loadSummary();
      },
      error: (err) => this.errorMsg.set(err?.error?.detail ?? 'Error al editar categoría'),
    });
  }

  addBudget(): void {
    if (!this.newBudgetCategoryId || this.newBudgetLimit <= 0) return;
    this.api
      .createBudget({
        category_id: this.newBudgetCategoryId,
        month_year: this.selectedMonth(),
        limit_amount: Number(this.newBudgetLimit),
      })
      .subscribe({
        next: () => {
          this.newBudgetLimit = 0;
          this.loadSummary();
        },
        error: (err) => this.errorMsg.set(err?.error?.detail ?? 'Error al crear presupuesto'),
      });
  }

  removeBudget(id: string): void {
    this.api.deleteBudget(id).subscribe({
      next: () => this.loadSummary(),
      error: (err) => this.errorMsg.set(err?.error?.detail ?? 'Error al eliminar presupuesto'),
    });
  }

  addGoal(): void {
    if (!this.newGoalName.trim() || this.newGoalTarget <= 0) return;
    this.api
      .createGoal({
        name: this.newGoalName,
        target_amount: Number(this.newGoalTarget),
        current_amount: Number(this.newGoalCurrent || 0),
        deadline: this.newGoalDeadline,
        priority: this.newGoalPriority,
      })
      .subscribe({
        next: () => {
          this.newGoalName = '';
          this.newGoalTarget = 0;
          this.newGoalCurrent = 0;
          this.loadSummary();
        },
        error: (err) => this.errorMsg.set(err?.error?.detail ?? 'Error al crear objetivo'),
      });
  }

  contributeToGoal(goalId: string): void {
    this.api
      .addGoalContribution(goalId, {
        amount: 50,
        contribution_date: new Date().toISOString().slice(0, 10),
        notes: 'Aporte rápido',
      })
      .subscribe({
        next: () => this.loadSummary(),
        error: (err) => this.errorMsg.set(err?.error?.detail ?? 'Error al registrar aporte'),
      });
  }

  removeGoal(id: string): void {
    this.api.deleteGoal(id).subscribe({
      next: () => this.loadSummary(),
      error: (err) => this.errorMsg.set(err?.error?.detail ?? 'Error al eliminar objetivo'),
    });
  }

  startCategoryDelete(cat: Category): void {
    this.deletingCat.set(cat);
    this.replacementCatId = '';
  }

  cancelCategoryDelete(): void {
    this.deletingCat.set(null);
    this.replacementCatId = '';
  }

  confirmCategoryDelete(): void {
    const cat = this.deletingCat();
    if (!cat) return;

    this.api.deleteCategory(cat.id, this.replacementCatId || null).subscribe({
      next: () => {
        this.cancelCategoryDelete();
        this.changed.emit();
        this.loadSummary();
      },
      error: (err) => this.errorMsg.set(err?.error?.detail ?? 'Error al eliminar categoría'),
    });
  }
}
