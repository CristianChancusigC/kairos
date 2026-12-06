import { Component, input } from '@angular/core';

@Component({
  selector: 'app-skeleton',
  template: `
    <div class="flex flex-col gap-2" aria-hidden="true">
      @for (_ of rowsArray(); track $index) {
        <div class="animate-pulse rounded-xl bg-line/70" [style.height.px]="height()"></div>
      }
    </div>
  `,
})
export class SkeletonComponent {
  readonly rows = input(3);
  readonly height = input(48);

  rowsArray(): number[] {
    return Array.from({ length: this.rows() });
  }
}
