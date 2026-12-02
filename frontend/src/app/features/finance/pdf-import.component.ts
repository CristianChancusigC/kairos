import { CommonModule } from '@angular/common';
import { Component, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import type { ParsedStatement } from '../../core/pdf/statement-parser.models';
import { StatementParserService } from '../../core/pdf/statement-parser.service';

@Component({
  selector: 'app-pdf-import',
  standalone: true,
  imports: [CommonModule, FormsModule],
  template: `
    <section style="border:1px solid #e5e7eb; padding:16px; border-radius:8px; margin-bottom:20px;">
      <h3>Importar Estado de Cuenta (PDF Local)</h3>
      <p style="font-size:13px; color:#4b5563;">
        El PDF se procesa y anonimiza localmente en tu navegador. Nunca se sube el archivo original.
      </p>

      <input type="file" accept="application/pdf" (change)="onFileSelected($event)" />

      @if (loading()) {
        <p>Procesando PDF localmente...</p>
      }

      @if (errorMsg()) {
        <div
          style="background:#fee2e2; color:#991b1b; padding:10px; border-radius:6px; margin-top:12px;"
        >
          {{ errorMsg() }}
        </div>
      }

      @if (parsed(); as data) {
        <div style="margin-top:16px; padding:12px; background:#f9fafb; border-radius:6px;">
          <strong>Archivo:</strong> {{ fileName() }} · <strong>Plantilla detectada:</strong>
          {{ data.parserName }} · <strong>Período:</strong> {{ data.statementPeriod }} ·
          <strong>Movimientos:</strong> {{ data.transactions.length }} · <strong>Hash:</strong>
          <code>{{ data.fileHash.slice(0, 12) }}...</code>
        </div>

        @if (data.transactions.length > 0) {
          <table style="width:100%; border-collapse:collapse; margin-top:12px; font-size:14px;">
            <thead>
              <tr style="text-align:left; border-bottom:1px solid #d1d5db;">
                <th>Incluir</th>
                <th>Fecha</th>
                <th>Descripción (anonimizada)</th>
                <th>Tipo</th>
                <th>Monto</th>
              </tr>
            </thead>
            <tbody>
              @for (tx of data.transactions; track $index) {
                <tr style="border-bottom:1px solid #f3f4f6;">
                  <td><input type="checkbox" [(ngModel)]="tx.selected" /></td>
                  <td>{{ tx.transaction_date }}</td>
                  <td><input [(ngModel)]="tx.description" style="width:95%;" /></td>
                  <td>{{ tx.transaction_type }}</td>
                  <td>
                    <strong>\${{ tx.amount | number: '1.2-2' }}</strong>
                  </td>
                </tr>
              }
            </tbody>
          </table>
        } @else {
          <p style="color:#b45309; margin-top:12px;">
            No se extrajeron movimientos. Revisa las líneas detectadas abajo para ajustar el patrón:
          </p>
          <pre
            style="max-height:200px; overflow:auto; font-size:11px; background:#111827; color:#e5e7eb; padding:8px;"
            >{{
              data.rawLinesPreview.join(
                '
'
              )
            }}</pre>
        }
      }
    </section>
  `,
})
export class PdfImportComponent {
  private readonly parserService = inject(StatementParserService);
  readonly fileName = signal<string | null>(null);

  readonly loading = signal(false);
  readonly errorMsg = signal<string | null>(null);
  readonly parsed = signal<ParsedStatement | null>(null);

  async onFileSelected(event: Event): Promise<void> {
    const input = event.target as HTMLInputElement;
    const file = input.files?.[0];
    if (!file) return;

    this.fileName.set(file.name);
    this.loading.set(true);
    this.errorMsg.set(null);
    this.parsed.set(null);

    try {
      const result = await this.parserService.parsePdf(file);
      this.parsed.set(result);
    } catch (err) {
      this.errorMsg.set('Error al leer el PDF: ' + String(err));
    } finally {
      this.loading.set(false);
      input.value = '';
    }
  }
}
