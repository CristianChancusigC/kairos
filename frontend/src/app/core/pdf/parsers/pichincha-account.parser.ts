import type {
  ParsedStatement,
  ParsedTransaction,
  StatementParser,
} from '../statement-parser.models';

const MONTHS_ES: Record<string, number> = {
  ene: 1, feb: 2, mar: 3, abr: 4, may: 5, jun: 6,
  jul: 7, ago: 8, sep: 9, oct: 10, nov: 11, dic: 12,
};

export class PichinchaAccountParser implements StatementParser {
  readonly name = 'Banco Pichincha (Cuenta)';

  canParse(lines: string[]): boolean {
    const joined = lines.slice(0, 40).join(' ').toUpperCase();
    return joined.includes('PICHINCHA') && joined.includes('ESTADO DE CUENTA');
  }

  parse(lines: string[], fileHash: string): ParsedStatement {
    const { year, cutoffMonth, period } = this.extractCutoff(lines);
    const transactions: ParsedTransaction[] = [];

    // Patrón de fila: 09-nov. | 12 | 42477587 | DESCRIPCION | 12.00 | 0.00 | 202.30
    const rowRegex =
      /^(\d{2})-([a-z]{3})\.?\s*\|\s*\d+\s*\|\s*(\d+)\s*\|\s*(.+?)\s*\|\s*([\d,]+\.\d{2})\s*\|\s*([\d,]+\.\d{2})\s*\|\s*[\d,]+\.\d{2}$/i;

    for (const line of lines) {
      const match = line.match(rowRegex);
      if (!match) continue;

      const [, dayStr, monthStr, docNum, rawDesc, debitStr, creditStr] = match;
      const month = MONTHS_ES[monthStr.toLowerCase()];
      if (!month) continue;

      // Si el corte es en enero y el movimiento es de diciembre, pertenece al año anterior
      const txYear = cutoffMonth < month ? year - 1 : year;
      const txDate = `${txYear}-${String(month).padStart(2, '0')}-${dayStr}`;

      const debit = parseFloat(debitStr.replace(/,/g, ''));
      const credit = parseFloat(creditStr.replace(/,/g, ''));
      const isIncome = credit > 0 && debit === 0;
      const amount = isIncome ? credit : debit;

      if (amount <= 0) continue;

      transactions.push({
        transaction_date: txDate,
        description: rawDesc.replace(/^\*+/, '').trim(),
        amount,
        transaction_type: isIncome ? 'income' : 'expense',
        reference_number: docNum,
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
    for (const line of lines.slice(0, 40)) {
      if (line.toUpperCase().includes('FECHA ESTE CORTE')) {
        const m = line.match(/(\d{2})-(\d{2})-(\d{4})/);
        if (m) {
          return { year: Number(m[3]), cutoffMonth: Number(m[2]), period: `${m[3]}-${m[2]}` };
        }
      }
    }
    const now = new Date();
    const mm = String(now.getMonth() + 1).padStart(2, '0');
    return { year: now.getFullYear(), cutoffMonth: now.getMonth() + 1, period: `${now.getFullYear()}-${mm}` };
  }
}