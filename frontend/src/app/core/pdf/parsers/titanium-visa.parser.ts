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

function parseCommaAmount(raw: string): number {
  return parseFloat(raw.replace(/\./g, '').replace(',', '.'));
}

export class TitaniumVisaParser implements StatementParser {
  readonly name = 'Titanium Visa (Diners Club)';

  canParse(lines: string[]): boolean {
    const joined = lines.slice(0, 100).join(' ').toUpperCase();
    return joined.includes('DINERS CLUB') && joined.includes('TITANIUM');
  }

  parse(lines: string[], fileHash: string): ParsedStatement {
    const { year, cutoffMonth, period } = this.extractCutoff(lines);
    const summary = this.extractSummary(lines);
    const transactions: ParsedTransaction[] = [];

    let section: 'none' | 'consumos' | 'pagos' = 'none';

    // Ej: 30/10 | 1203990 | CINE PLANET SCALA | Q | 14,00
    // Ej: 06/11 | 1590311 | PTP - TELEFONICA ANDINA | 35,00
    const rowRegex =
      /(\d{2})\/(\d{2})\s*\|\s*(\d{4,8})\s*\|\s*(.+?)(?:\s*\|\s*[A-Z0-9])?\s*\|\s*([\d.]+,\d{2})(-?)$/;

    // Ej IVA digital sin descripción en el medio: 15/11 | 1884733 | 2,18
    const ivaOnlyRowRegex = /^(\d{2})\/(\d{2})\s*\|\s*(\d{4,8})\s*\|\s*([\d.]+,\d{2})$/;

    // Ej pago: 30/10 | 5120 | SU PAGO "MUCHAS GRACIAS" | 312,60-  o  30/10 | 5120 | 312,60-
    const paymentRowRegex =
      /(\d{2})\/(\d{2})\s*\|\s*(\d{3,8})(?:\s*\|\s*(.+?))?\s*\|\s*([\d.]+,\d{2})-$/;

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
        upper.includes('TOTAL PAGOS Y CREDITOS') ||
        upper.includes('CONSUMO EN EL EXTERIOR')
      ) {
        section = 'none';
        continue;
      }

      if (section === 'none') continue;

      if (section === 'pagos') {
        const payMatch = line.match(paymentRowRegex) ?? line.match(rowRegex);
        if (!payMatch) continue;
        const dayStr = payMatch[1];
        const monthStr = payMatch[2];
        const valeNum = payMatch[3];
        const rawDesc = (payMatch[4] ?? 'SU PAGO "MUCHAS GRACIAS"').trim();
        const amount = parseCommaAmount(payMatch[5]);
        if (amount <= 0) continue;

        const month = Number(monthStr);
        const txYear = cutoffMonth < month ? year - 1 : year;
        transactions.push({
          transaction_date: `${txYear}-${monthStr}-${dayStr}`,
          description: rawDesc || 'SU PAGO "MUCHAS GRACIAS"',
          amount,
          transaction_type: 'card_payment',
          reference_number: valeNum,
          installment_current: null,
          installment_total: null,
          selected: true,
        });
        continue;
      }

      const match = line.match(rowRegex);
      if (match) {
        const [, dayStr, monthStr, valeNum, rawDesc, amountStr, minusSign] = match;
        const month = Number(monthStr);
        const txYear = cutoffMonth < month ? year - 1 : year;
        const txDate = `${txYear}-${monthStr}-${dayStr}`;

        const amount = parseCommaAmount(amountStr);
        if (amount <= 0) continue;

        const isPayment =
          minusSign === '-' || rawDesc.toUpperCase().includes('SU PAGO');

        transactions.push({
          transaction_date: txDate,
          description: rawDesc.replace(/\s+[QU8]$/, '').trim(),
          amount,
          transaction_type: isPayment ? 'card_payment' : 'expense',
          reference_number: valeNum,
          installment_current: null,
          installment_total: null,
          selected: true,
        });
        continue;
      }

      // Fila de RET IVA SERV DIGITAL sin texto intermedio (ej: 15/11 | 1884733 | 2,18)
      const ivaMatch = line.match(ivaOnlyRowRegex);
      if (ivaMatch) {
        const [, dayStr, monthStr, valeNum, amountStr] = ivaMatch;
        const month = Number(monthStr);
        const txYear = cutoffMonth < month ? year - 1 : year;
        const amount = parseCommaAmount(amountStr);
        if (amount > 0) {
          transactions.push({
            transaction_date: `${txYear}-${monthStr}-${dayStr}`,
            description: 'RET IVA SERV DIGITAL 100%',
            amount,
            transaction_type: 'expense',
            reference_number: valeNum,
            installment_current: null,
            installment_total: null,
            selected: true,
          });
        }
      }
    }

    const expensesSum =
      Math.round(
        transactions
          .filter((t) => t.transaction_type === 'expense')
          .reduce((acc, t) => acc + t.amount, 0) * 100,
      ) / 100;

    let arithmeticCheck: { ok: boolean; message: string } | undefined;
    if (summary.closingBalance !== null && transactions.length > 0) {
      const diff = Math.round((expensesSum - summary.closingBalance) * 100) / 100;
      arithmeticCheck =
        Math.abs(diff) <= 0.02
          ? {
              ok: true,
              message: `Cuadre PDF verificado: consumos $${expensesSum.toFixed(2)}`,
            }
          : {
              ok: false,
              message: `Diferencia de consumos: extraído $${expensesSum.toFixed(2)} vs. total PDF $${summary.closingBalance.toFixed(2)}`,
            };
    }

    return {
      parserName: this.name,
      fileHash,
      statementPeriod: period,
      openingBalance: summary.openingBalance,
      closingBalance: summary.closingBalance,
      minimumPayment: summary.minimumPayment,
      paymentDueDate: summary.paymentDueDate,
      arithmeticCheck,
      transactions,
      rawLinesPreview: lines.slice(0, 60),
    };
  }

  private extractCutoff(lines: string[]): { year: number; cutoffMonth: number; period: string } {
    for (const line of lines.slice(0, 45)) {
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

  private extractSummary(lines: string[]): {
    openingBalance: number | null;
    closingBalance: number | null;
    minimumPayment: number | null;
    paymentDueDate: string | null;
  } {
    let openingBalance: number | null = null;
    let closingBalance: number | null = null;
    let minimumPayment: number | null = null;
    let paymentDueDate: string | null = null;

    for (const line of lines) {
      const upper = line.toUpperCase();
      const numMatch = line.match(/([\d.]+,\d{2})\s*$/);
      if (numMatch) {
        const val = parseCommaAmount(numMatch[1]);
        if (!Number.isNaN(val)) {
          if (upper.includes('SALDO ANTERIOR') && openingBalance === null) {
            openingBalance = val;
          } else if (upper.includes('TOTAL A PAGAR') && closingBalance === null) {
            closingBalance = val;
          } else if (
            (upper.includes('MÍNIMO A PAGAR') || upper.includes('MINIMO A PAGAR')) &&
            minimumPayment === null
          ) {
            minimumPayment = val;
          }
        }
      }
      if (
        paymentDueDate === null &&
        (upper.includes('FECHA MÁXIMA DE PAGO') || upper.includes('FECHA MAXIMA DE PAGO'))
      ) {
        const dm = upper.match(/(\d{2})\s+([A-Z]{3})\s+(\d{4})/);
        if (dm && MONTHS_ES[dm[2]]) {
          paymentDueDate = `${dm[3]}-${String(MONTHS_ES[dm[2]]).padStart(2, '0')}-${dm[1]}`;
        }
      }
    }

    return { openingBalance, closingBalance, minimumPayment, paymentDueDate };
  }
}
