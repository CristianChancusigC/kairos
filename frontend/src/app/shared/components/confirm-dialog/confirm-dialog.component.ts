import { Component, inject } from '@angular/core';
import { ConfirmService } from '../../../core/ui/confirm.service';

@Component({
  selector: 'app-confirm-dialog',
  templateUrl: './confirm-dialog.component.html',
})
export class ConfirmDialogComponent {
  protected readonly confirmService = inject(ConfirmService);
}
