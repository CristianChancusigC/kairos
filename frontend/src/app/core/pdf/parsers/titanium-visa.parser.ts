import type {
  ParsedStatement,
  ParsedTransaction,
  StatementParser,
} from '../statement-parser.models';

const MONTHS_ES: Record<string, number> = {
  ENE: 1,
  FEB: 2,
  MAR: 3,
  ABR: 4,
  MAY: 5,
  JUN: 6,
  JUL: 7,
  AGO: 8,
  SEP: 9,
  OCT: 10,
  NOV: 11,
  DIC: 12,
};

export class TitaniumVisaParser implements StatementParser {
  readonly name = 'Titanium Visa (Diners Club)';

  canParse(lines: string[]): boolean {
    const joined = lines.slice(0, 100).join(' ').toUpperCase();
    return joined.includes('DINERS CLUB') && joined.includes('TITANIUM');
  }

  parse(lines: string[], fileHash: string): ParsedStatement {
    const { year, cutoffMonth, period } = this.extractCutoff(lines);
    const transactions: ParsedTransaction[] = [];

    let section: 'none' | 'consumos' | 'pagos' = 'none';

    // Ej: 30/10 | 1203990 | CINE PLANET SCALA | Q | 14,00
    // Ej: 06/11 | 1590311 | PTP - TELEFONICA ANDINA | 35,00
    const rowRegex =
      /(\d{2})\/(\d{2})\s*\|\s*(\d{4,8})\s*\|\s*(.+?)(?:\s*\|\s*[A-Z0-9])?\s*\|\s*([\d.]+,\d{2})(-?)$/;

    for (const line of lines) {
      const upper = line.toUpperCase();

      if (upper.includes('CONSUMO PERÍODO ACTUAL') || upper.includes('CONSUMO PERIODO ACTUAL')) {
        section = 'consumos';
        continue;
      }
      if (
        upper.includes('DETALLE DE PAGOS Y CRÉDITOS') ||
        upper.includes('DETALLE DE PAGOS Y CREDITOS')
      ) {
        section = 'pagos';
        continue;
      }
      if (
        upper.includes('SUBTOTAL DE CONSUMOS') ||
        upper.includes('TOTAL PAGOS Y CRÉDITOS') ||
        upper.includes('CONSUMO EN EL EXTERIOR')
      ) {
        section = 'none';
        continue;
      }

      if (section === 'none') continue;

      const match = line.match(rowRegex);
      if (!match) continue;

      const [, dayStr, monthStr, valeNum, rawDesc, amountStr, minusSign] = match;
      const month = Number(monthStr);
      const txYear = cutoffMonth < month ? year - 1 : year;
      const txDate = `${txYear}-${monthStr}-${dayStr}`;

      // Convierte "1.234,56" -> 1234.56
      const amount = parseFloat(amountStr.replace(/\./g, '').replace(',', '.'));
      if (amount <= 0) continue;

      const isPayment = section === 'pagos' || minusSign === '-';

      transactions.push({
        transaction_date: txDate,
        description: rawDesc.replace(/\s+[QU8]$/, '').trim(),
        amount,
        transaction_type: isPayment ? 'income' : 'expense',
        reference_number: valeNum,
        installment_current: null,
        installment_total: null,
        selected: true,
      });
    }

    return {
      parserName: this.name,
      fileHash,
      statementPeriod: period,
      transactions,
      rawLinesPreview: lines.slice(0, 60),
    };
  }

  private extractCutoff(lines: string[]): { year: number; cutoffMonth: number; period: string } {
    for (const line of lines.slice(0, 35)) {
      const m = line.toUpperCase().match(/(\d{2})\/([A-Z]{3})\/(\d{4})/);
      if (m && MONTHS_ES[m[2]]) {
        const mm = MONTHS_ES[m[2]];
        return {
          year: Number(m[3]),
          cutoffMonth: mm,
          period: `${m[3]}-${String(mm).padStart(2, '0')}`,
        };
      }
    }
    const now = new Date();
    const mm = String(now.getMonth() + 1).padStart(2, '0');
    return {
      year: now.getFullYear(),
      cutoffMonth: now.getMonth() + 1,
      period: `${now.getFullYear()}-${mm}`,
    };
  }
}
