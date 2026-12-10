import { Directive, ElementRef, inject, input } from '@angular/core';

const CONTROL_KEYS = new Set([
  'Backspace',
  'Delete',
  'Tab',
  'Escape',
  'Enter',
  'ArrowLeft',
  'ArrowRight',
  'ArrowUp',
  'ArrowDown',
  'Home',
  'End',
]);

/**
 * Restringe un input numérico para impedir letras (incluyendo `e`, `E`, `+`)
 * y caracteres no permitidos tanto al teclear como al pegar o arrastrar texto.
 */
@Directive({
  selector: 'input[appNumericOnly]',
  host: {
    '[attr.inputmode]': "allowDecimal() ? 'decimal' : 'numeric'",
    '(keydown)': 'onKeyDown($event)',
    '(beforeinput)': 'onBeforeInput($event)',
    '(paste)': 'onPaste($event)',
    '(drop)': 'onDrop($event)',
  },
})
export class NumericOnlyDirective {
  private readonly el = inject<ElementRef<HTMLInputElement>>(ElementRef);

  readonly allowDecimal = input(true);
  readonly allowNegative = input(false);

  onKeyDown(event: KeyboardEvent): void {
    if (event.ctrlKey || event.metaKey || event.altKey || CONTROL_KEYS.has(event.key)) {
      return;
    }

    // Teclas compuestas o móviles sin tecla concreta se filtran en `beforeinput`.
    if (event.key === 'Unidentified' || event.key === 'Process' || event.key === 'Dead') {
      return;
    }

    if (/^\d$/.test(event.key)) {
      return;
    }

    const currentValue = this.el.nativeElement.value ?? '';

    if (event.key === '.' && this.allowDecimal() && !currentValue.includes('.')) {
      return;
    }

    if (event.key === '-' && this.allowNegative() && !currentValue.includes('-')) {
      return;
    }

    event.preventDefault();
  }

  onBeforeInput(event: InputEvent): void {
    if (!event.inputType?.startsWith('insert') || event.data == null) {
      return;
    }

    if (!this.isValidInsertion(event.data)) {
      event.preventDefault();
    }
  }

  onPaste(event: ClipboardEvent): void {
    const pasted = event.clipboardData?.getData('text') ?? '';
    if (!this.isValidFullNumber(pasted.trim())) {
      event.preventDefault();
    }
  }

  onDrop(event: DragEvent): void {
    const dropped = event.dataTransfer?.getData('text') ?? '';
    if (!this.isValidFullNumber(dropped.trim())) {
      event.preventDefault();
    }
  }

  private isValidInsertion(data: string): boolean {
    if (data.length === 0) return true;
    const allowedPattern = this.buildCharPattern();
    if (!allowedPattern.test(data)) {
      return false;
    }

    const currentValue = this.el.nativeElement.value ?? '';
    if (data.includes('.') && currentValue.includes('.')) {
      return false;
    }
    if ((data.match(/\./g) ?? []).length > 1) {
      return false;
    }
    if (data.includes('-') && currentValue.includes('-')) {
      return false;
    }
    if ((data.match(/-/g) ?? []).length > 1) {
      return false;
    }
    return true;
  }

  private isValidFullNumber(text: string): boolean {
    if (!text) return false;
    const sign = this.allowNegative() ? '-?' : '';
    const decimal = this.allowDecimal() ? '(\\.\\d+)?' : '';
    const regex = new RegExp(`^${sign}\\d+${decimal}$`);
    return regex.test(text);
  }

  private buildCharPattern(): RegExp {
    const extras = `${this.allowDecimal() ? '\\.' : ''}${this.allowNegative() ? '-' : ''}`;
    return new RegExp(`^[0-9${extras}]+$`);
  }
}
