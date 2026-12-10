import { Injectable } from '@angular/core';
import type { TextItem } from 'pdfjs-dist/types/src/display/api';

export interface ExtractedPdfContent {
  fileHash: string;
  pageCount: number;
  lines: string[];
}

@Injectable({ providedIn: 'root' })
export class PdfTextExtractorService {
  async extract(file: File): Promise<ExtractedPdfContent> {
    const pdfjsLib = await import('pdfjs-dist');
    pdfjsLib.GlobalWorkerOptions.workerSrc = '/assets/pdf.worker.min.mjs';

    const buffer = await file.arrayBuffer();
    const fileHash = await this.computeSha256(buffer);

    const loadingTask = pdfjsLib.getDocument({ data: new Uint8Array(buffer) });
    const pdf = await loadingTask.promise;

    const allLines: string[] = [];
    let pageCount = 0;

    try {
      pageCount = pdf.numPages;
      for (let pageNum = 1; pageNum <= pdf.numPages; pageNum++) {
        const page = await pdf.getPage(pageNum);
        const textContent = await page.getTextContent();

        // Agrupar fragmentos por coordenada Y (tolerancia de 2px)
        const rows = new Map<number, { x: number; text: string }[]>();

        for (const item of textContent.items) {
          if (!('str' in item)) continue;
          const textItem = item as TextItem;
          const cleaned = textItem.str.trim();
          if (!cleaned) continue;

          const y = Math.round(textItem.transform[5] / 2) * 2;
          const x = textItem.transform[4];

          const row = rows.get(y) ?? [];
          row.push({ x, text: cleaned });
          rows.set(y, row);
        }

        // Ordenar filas de arriba hacia abajo (Y descendente) y columnas de izquierda a derecha (X ascendente)
        const sortedYs = Array.from(rows.keys()).sort((a, b) => b - a);
        for (const y of sortedYs) {
          const line = rows
            .get(y)!
            .sort((a, b) => a.x - b.x)
            .map((col) => col.text)
            .join(' | ');
          allLines.push(line);
        }
      }
    } finally {
      await pdf.destroy();
    }

    return {
      fileHash,
      pageCount,
      lines: allLines,
    };
  }

  private async computeSha256(buffer: ArrayBuffer): Promise<string> {
    const hashBuffer = await crypto.subtle.digest('SHA-256', buffer);
    return Array.from(new Uint8Array(hashBuffer))
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('');
  }
}