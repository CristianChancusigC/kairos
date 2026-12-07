import { Component, computed, input } from '@angular/core';

export type IconName = 'edit' | 'trash';

const PATHS: Record<IconName, string> = {
  edit: 'M12 20h9M16.5 3.5a2.1 2.1 0 013 3L7 19l-4 1 1-4 12.5-12.5z',
  trash: 'M3 6h18M8 6V4h8v2M19 6l-1 14H6L5 6M10 11v6M14 11v6',
};

@Component({
  selector: 'app-icon',
  templateUrl: './icon.component.html',
  host: { class: 'inline-flex', 'aria-hidden': 'true' },
})
export class IconComponent {
  readonly name = input.required<IconName>();
  readonly path = computed(() => PATHS[this.name()]);
}
