import { NgTemplateOutlet } from '@angular/common';
import { Component, TemplateRef, computed, contentChild, input, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { EmptyStateComponent } from '../empty-state/empty-state.component';
import { SkeletonComponent } from '../skeleton/skeleton.component';

export interface TableColumn {
  key: string;
  label: string;
  align?: 'left' | 'right';
  /** Oculta la etiqueta de la columna en la vista de tarjetas (móvil). */
  hideLabelOnCard?: boolean;
}

export interface TableFilter<T> {
  key: string;
  label: string;
  options: { value: string; label: string }[];
  predicate: (row: T, value: string) => boolean;
}

export interface CellContext<T> {
  $implicit: T;
  key: string;
}

@Component({
  selector: 'app-data-table',
  imports: [FormsModule, NgTemplateOutlet, EmptyStateComponent, SkeletonComponent],
  templateUrl: './data-table.component.html',
})
export class DataTableComponent<T> {
  readonly rows = input.required<T[]>();
  readonly columns = input.required<TableColumn[]>();
  readonly searchText = input<((row: T) => string) | null>(null);
  readonly filters = input<TableFilter<T>[]>([]);
  readonly dateField = input<((row: T) => string) | null>(null);
  readonly pageSizes = input<number[]>([10, 25, 50]);
  readonly loading = input(false);
  readonly emptyTitle = input('Sin resultados');
  readonly emptyDescription = input('');

  readonly cell = contentChild<TemplateRef<CellContext<T>>>('cell');

  readonly query = signal('');
  readonly filterValues = signal<Record<string, string | undefined>>({});
  readonly dateFrom = signal('');
  readonly dateTo = signal('');
  readonly pageSize = signal(10);
  private readonly page = signal(1);

  readonly filtered = computed(() => {
    const q = this.query().trim().toLowerCase();
    const textFn = this.searchText();
    const values = this.filterValues();
    const filters = this.filters();
    const dateFn = this.dateField();
    const from = this.dateFrom();
    const to = this.dateTo();

    return this.rows().filter((row) => {
      if (q && textFn && !textFn(row).toLowerCase().includes(q)) return false;
      for (const f of filters) {
        const v = values[f.key];
        if (v && !f.predicate(row, v)) return false;
      }
      if (dateFn) {
        const d = dateFn(row);
        if (from && d < from) return false;
        if (to && d > to) return false;
      }
      return true;
    });
  });

  readonly totalPages = computed(() => Math.max(1, Math.ceil(this.filtered().length / this.pageSize())));
  readonly currentPage = computed(() => Math.min(this.page(), this.totalPages()));
  readonly pageRows = computed(() => {
    const start = (this.currentPage() - 1) * this.pageSize();
    return this.filtered().slice(start, start + this.pageSize());
  });
  readonly rangeStart = computed(() => (this.filtered().length === 0 ? 0 : (this.currentPage() - 1) * this.pageSize() + 1));
  readonly rangeEnd = computed(() => Math.min(this.currentPage() * this.pageSize(), this.filtered().length));

  setQuery(value: string): void {
    this.query.set(value);
    this.page.set(1);
  }

  setFilter(key: string, value: string): void {
    this.filterValues.update((v) => ({ ...v, [key]: value }));
    this.page.set(1);
  }

  setDate(kind: 'from' | 'to', value: string): void {
    (kind === 'from' ? this.dateFrom : this.dateTo).set(value);
    this.page.set(1);
  }

  setPageSize(size: number | string): void {
    this.pageSize.set(Number(size));
    this.page.set(1);
  }

  prev(): void {
    this.page.set(Math.max(1, this.currentPage() - 1));
  }

  next(): void {
    this.page.set(Math.min(this.totalPages(), this.currentPage() + 1));
  }
}
