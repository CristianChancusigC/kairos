import { Component, computed, inject } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';
import { FinanceStore } from '../../core/state/finance.store';
import { formatMoney } from '../../core/utils/format';
import { EmptyStateComponent } from '../../shared/components/empty-state/empty-state.component';
import { SkeletonComponent } from '../../shared/components/skeleton/skeleton.component';
import { StatCardComponent } from '../../shared/components/stat-card/stat-card.component';

@Component({
  selector: 'app-dashboard',
  imports: [FormsModule, RouterLink, StatCardComponent, EmptyStateComponent, SkeletonComponent],
  templateUrl: './dashboard.component.html',
})
export class DashboardComponent {
  protected readonly store = inject(FinanceStore);
  protected readonly money = formatMoney;

  readonly summary = this.store.summary;
  readonly net = computed(() => Number(this.summary()?.net_cash_flow ?? 0));

  constructor() {
    this.store.ensureLoaded();
  }

  barWidth(pct: string): number {
    return Math.min(100, Math.max(0, Number(pct)));
  }

  budgetColor(status: string): string {
    return status === 'exceeded' ? 'bg-loss' : status === 'warning' ? 'bg-caution' : 'bg-gain';
  }
}
