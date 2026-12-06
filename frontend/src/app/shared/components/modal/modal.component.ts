import { Component, ElementRef, effect, input, output, viewChild } from '@angular/core';

@Component({
  selector: 'app-modal',
  templateUrl: './modal.component.html',
})
export class ModalComponent {
  readonly open = input(false);
  readonly title = input('');
  readonly size = input<'sm' | 'md' | 'lg'>('md');
  readonly closed = output<void>();

  private readonly panel = viewChild<ElementRef<HTMLElement>>('panel');

  constructor() {
    effect(() => {
      if (this.open()) queueMicrotask(() => this.panel()?.nativeElement.focus());
    });
  }

  widthClass(): string {
    return { sm: 'max-w-sm', md: 'max-w-lg', lg: 'max-w-3xl' }[this.size()];
  }

  close(): void {
    this.closed.emit();
  }
}
