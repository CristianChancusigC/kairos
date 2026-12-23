import { NgTemplateOutlet } from '@angular/common';
import { Component, TemplateRef, computed, contentChild, effect, input, model, signal } from '@angular/core';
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

export type FilterValues = Record<string, string | undefined>;
export type FilterOption = { value: string; label: string; group?: string };

export interface FilterOptionGroup {
  label: string;
  options: FilterOption[];
}

export interface TableFilter<T> {
  key: string;
  label: string;
  /** Puede depender de los valores de otros filtros (p. ej. cuentas del banco elegido). */
  options: FilterOption[] | ((values: FilterValues) => FilterOption[]);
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
  readonly initialDateFrom = input('');
  readonly initialDateTo = input('');
  readonly pageSizes = input<number[]>([10, 25, 50]);
  readonly loading = input(false);
  readonly emptyTitle = input('Sin resultados');
  readonly emptyDescription = input('');
  /** Activa la columna de casillas; requiere `rowId`. */
  readonly selectable = input(false);
  readonly rowId = input<((row: T) => string) | null>(null);
  readonly selectedIds = model<string[]>([]);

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

  readonly selectedSet = computed(() => new Set(this.selectedIds()));
  readonly selectedCount = computed(() => this.selectedIds().length);
  readonly pageAllSelected = computed(() => {
    const rows = this.pageRows();
    const set = this.selectedSet();
    return rows.length > 0 && rows.every((r) => set.has(this.idOf(r)));
  });
  readonly pageSomeSelected = computed(() => !this.pageAllSelected() && this.pageRows().some((r) => this.selectedSet().has(this.idOf(r))));
  readonly allFilteredSelected = computed(() => this.filtered().length > 0 && this.filtered().every((r) => this.selectedSet().has(this.idOf(r))));

  private datesInitialized = false;

  constructor() {
    // Inicializa el rango de fechas por defecto una sola vez cuando el padre provee initialDateFrom/To.
    effect(() => {
      const initFrom = this.initialDateFrom();
      const initTo = this.initialDateTo();
      if (!this.datesInitialized && (initFrom || initTo)) {
        this.datesInitialized = true;
        if (initFrom) this.dateFrom.set(initFrom);
        if (initTo) this.dateTo.set(initTo);
      }
    });

    // Descarta ids que ya no existen (p. ej. tras eliminar o recargar).
    effect(() => {
      const fn = this.rowId();
      const current = this.selectedIds();
      if (!fn || current.length === 0) return;
      const existing = new Set(this.rows().map(fn));
      const kept = current.filter((id) => existing.has(id));
      if (kept.length !== current.length) this.selectedIds.set(kept);
    });
  }

  idOf(row: T): string {
    return this.rowId()?.(row) ?? '';
  }

  isSelected(row: T): boolean {
    return this.selectedSet().has(this.idOf(row));
  }

  toggleRow(row: T): void {
    const id = this.idOf(row);
    this.selectedIds.update((ids) => (ids.includes(id) ? ids.filter((i) => i !== id) : [...ids, id]));
  }

  togglePage(): void {
    const pageIds = this.pageRows().map((r) => this.idOf(r));
    if (this.pageAllSelected()) {
      const drop = new Set(pageIds);
      this.selectedIds.update((ids) => ids.filter((i) => !drop.has(i)));
    } else {
      this.selectedIds.update((ids) => [...new Set([...ids, ...pageIds])]);
    }
  }

  selectAllFiltered(): void {
    this.selectedIds.set(this.filtered().map((r) => this.idOf(r)));
  }

  clearSelection(): void {
    this.selectedIds.set([]);
  }

  setQuery(value: string): void {
    this.query.set(value);
    this.page.set(1);
  }

  readonly resolvedFilters = computed(() => {
    const values = this.filterValues();
    return this.filters().map((f) => {
      const options = typeof f.options === 'function' ? f.options(values) : f.options;
      const groups: FilterOptionGroup[] = [];
      const hasGroups = options.some((o) => Boolean(o.group));
      if (hasGroups) {
        const byGroup = new Map<string, FilterOption[]>();
        for (const o of options) {
          const g = o.group ?? 'Otros';
          const list = byGroup.get(g) ?? [];
          list.push(o);
          byGroup.set(g, list);
        }
        for (const [label, opts] of byGroup.entries()) {
          groups.push({ label, options: opts });
        }
      }
      return {
        key: f.key,
        label: f.label,
        options,
        groups,
      };
    });
  });

  readonly hasActiveDropdownFilters = computed(() =>
    Object.values(this.filterValues()).some((v) => Boolean(v)),
  );

  clearDropdownFilters(): void {
    this.filterValues.set({});
    this.page.set(1);
  }

  setFilter(key: string, value: string): void {
    this.filterValues.update((v) => ({ ...v, [key]: value }));
    // Limpia filtros dependientes cuyo valor dejó de ser una opción válida.
    const next = { ...this.filterValues() };
    for (const f of this.resolvedFilters()) {
      const current = next[f.key];
      if (current && !f.options.some((o) => o.value === current)) next[f.key] = '';
    }
    this.filterValues.set(next);
    this.page.set(1);
  }

  setDate(kind: 'from' | 'to', value: string): void {
    (kind === 'from' ? this.dateFrom : this.dateTo).set(value);
    this.page.set(1);
  }

  clearDates(): void {
    this.dateFrom.set('');
    this.dateTo.set('');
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
