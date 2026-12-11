import { Component, ElementRef, OnDestroy, computed, inject, input, output, signal } from '@angular/core';
import { IconComponent, IconName } from '../icon/icon.component';

export interface ActionMenuItem {
  id: string;
  label: string;
  icon?: IconName;
  danger?: boolean;
  disabled?: boolean;
}

let nextActionMenuId = 0;
/** Solo permite un menú contextual abierto a la vez en toda la aplicación. */
const activeActionMenuId = signal<string | null>(null);

/** Menú contextual compacto de 3 puntos (posicionado fixed para evitar recortes en tablas/cards). */
@Component({
  selector: 'app-action-menu',
  imports: [IconComponent],
  templateUrl: './action-menu.component.html',
  host: {
    class: 'relative inline-flex',
    '(document:click)': 'onDocumentClick($event)',
    '(document:keydown.escape)': 'close()',
    '(window:scroll)': 'close()',
    '(window:resize)': 'close()',
  },
})
export class ActionMenuComponent implements OnDestroy {
  private readonly hostEl = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly menuId = `action-menu-${++nextActionMenuId}`;

  readonly items = input.required<ActionMenuItem[]>();
  readonly ariaLabel = input('Más opciones');
  readonly disabled = input(false);
  readonly selected = output<string>();

  readonly open = computed(() => activeActionMenuId() === this.menuId);
  readonly menuTop = signal(0);
  readonly menuLeft = signal(0);

  toggle(event: MouseEvent): void {
    event.stopPropagation();
    if (this.disabled()) return;

    if (this.open()) {
      activeActionMenuId.set(null);
      return;
    }

    const trigger = event.currentTarget as HTMLElement | null;
    if (trigger) {
      const rect = trigger.getBoundingClientRect();
      const menuWidth = 152;
      const estimatedHeight = this.items().length * 36 + 12;
      const openUpward = rect.bottom + estimatedHeight + 8 > window.innerHeight;
      const top = openUpward
        ? Math.max(8, rect.top - estimatedHeight - 4)
        : rect.bottom + 4;
      const left = Math.max(8, Math.min(rect.right - menuWidth, window.innerWidth - menuWidth - 8));
      this.menuTop.set(top);
      this.menuLeft.set(left);
    }

    activeActionMenuId.set(this.menuId);
  }

  choose(event: MouseEvent, item: ActionMenuItem): void {
    event.stopPropagation();
    if (item.disabled) return;
    activeActionMenuId.set(null);
    this.selected.emit(item.id);
  }

  close(): void {
    if (this.open()) activeActionMenuId.set(null);
  }

  onDocumentClick(event: MouseEvent): void {
    if (!this.open()) return;
    const target = event.target as Node | null;
    if (target && !this.hostEl.nativeElement.contains(target)) {
      activeActionMenuId.set(null);
    }
  }

  ngOnDestroy(): void {
    if (this.open()) activeActionMenuId.set(null);
  }
}
