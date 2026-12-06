import { Component, input } from '@angular/core';

@Component({
  selector: 'app-stat-card',
  templateUrl: './stat-card.component.html',
})
export class StatCardComponent {
  readonly label = input.required<string>();
  readonly value = input.required<string>();
  readonly hint = input<string | null>(null);
  readonly tone = input<'default' | 'income' | 'expense' | 'warning' | 'ai'>('default');

  toneClass(): string {
    return {
      default: 'text-fg',
      income: 'text-gain',
      expense: 'text-loss',
      warning: 'text-caution',
      ai: 'text-assistant',
    }[this.tone()];
  }
}
