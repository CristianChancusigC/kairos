import { Injectable, effect, signal } from '@angular/core';
import { formatMoney } from '../utils/format';

const STORAGE_KEY = 'kairos-hide-balances';

@Injectable({ providedIn: 'root' })
export class BalanceVisibilityService {
  readonly hidden = signal<boolean>(this.initialState());

  constructor() {
    effect(() => {
      const hidden = this.hidden();
      try {
        localStorage.setItem(STORAGE_KEY, String(hidden));
      } catch {
        // almacenamiento no disponible: se ignora
      }
    });
  }

  toggle(): void {
    this.hidden.update((v) => !v);
  }

  /** Formatea montos; si está oculto reemplaza cada dígito por `*` (ej. `$123.45` -> `$***.**`). */
  format(value: string | number | null | undefined): string {
    const formatted = formatMoney(value);
    return this.hidden() ? formatted.replace(/\d/g, '*') : formatted;
  }

  private initialState(): boolean {
    try {
      return localStorage.getItem(STORAGE_KEY) === 'true';
    } catch {
      return false;
    }
  }
}
