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

export class PichinchaVisaCardParser implements StatementParser {
  readonly name = 'Banco Pichincha (Tarjeta Visa)';

  canParse(lines: string[]): boolean {
    const joined = lines.slice(0, 80).join(' ').toUpperCase();
    return (
      joined.includes('PICHINCHA') &&
      (joined.includes('TARJETA VISA') || joined.includes('SERVICIOSTARJETAS@PICHINCHA.COM'))
    );
  }

  parse(lines: string[], fileHash: string): ParsedStatement {
    const { year, cutoffMonth, period } = this.extractCutoff(lines);
    const summary = this.extractSummary(lines);
    const transactions: ParsedTransaction[] = [];

    let inDetail = false;

    // Acepta separadores ' | ' (pdf.js) o espacios múltiples:
    // Pago: 23/11 | 75940 | SU PAGO "MUCHAS GRACIAS" | 624,91-
    // Consumo: 27/11 | 6736715 | LA COSTA SEA FOOD Q | CONSUMO EC | 35,98
    // IVA Digital: 02/12 | 7364439 | RET IVA SERV DIGITAL 100% | N/D | 1,50
    const rowRegex =
      /^(\d{2})\/(\d{2})(?:\s*\|\s*|\s+)(\d{4,9})(?:\s*\|\s*|\s+)(.+?)(?:\s*\|\s*|\s+)([\d.]+,\d{2})(-?)$/;

    for (const line of lines) {
      const upper = line.toUpperCase();

      if (upper.includes('DETALLE DE MOVIMIENTOS')) {
        inDetail = true;
        continue;
      }
      if (
        inDetail &&
        (upper.startsWith('SUBTOTAL') ||
          upper.startsWith('TOTAL CONSUMOS') ||
          upper.startsWith('TOTAL A PAGAR') ||
          upper.includes('DATO INFORMATIVO'))
      ) {
        inDetail = false;
        continue;
      }

      if (!inDetail) continue;

      const match = line.match(rowRegex);
      if (!match) continue;

      const [, dayStr, monthStr, refNum, rawMiddle, amountStr, minusSign] = match;
      const month = Number(monthStr);
      if (month < 1 || month > 12) continue;

      const txYear = cutoffMonth < month ? year - 1 : year;
      const txDate = `${txYear}-${monthStr}-${dayStr}`;

      const amount = parseCommaAmount(amountStr);
      if (amount <= 0) continue;

      // Limpia columnas operativas ("| CONSUMO EC", "| CONSUMO US", "| N/D", letra de ciudad Q/C)
      const cleanedMiddle = rawMiddle
        .replace(/\|/g, ' ')
        .replace(/\b(?:CONSUMO\s+(?:EC|US)|N\/D|N\/C)\b/gi, '')
        .replace(/\s+[A-Z]\s*$/, '')
        .replace(/\s{2,}/g, ' ')
        .trim();

      const isPayment =
        minusSign === '-' || cleanedMiddle.toUpperCase().includes('SU PAGO');

      transactions.push({
        transaction_date: txDate,
        description: cleanedMiddle || (isPayment ? 'SU PAGO "MUCHAS GRACIAS"' : 'Consumo Visa'),
        amount,
        transaction_type: isPayment ? 'card_payment' : 'expense',
        reference_number: refNum,
        installment_current: null,
        installment_total: null,
        selected: true,
      });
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
              message: `Cuadre PDF verificado: total a pagar $${summary.closingBalance.toFixed(2)}`,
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
      periodStart: summary.periodStart,
      periodEnd: summary.periodEnd,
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
    for (const line of lines.slice(0, 80)) {
      const upper = line.toUpperCase();
      if (upper.includes('FECHA DE EMISIÓN') || upper.includes('FECHA DE EMISION')) {
        const m = upper.match(/(\d{2})\s+([A-Z]{3})\s+(\d{4})/);
        if (m && MONTHS_ES[m[2]]) {
          const mm = MONTHS_ES[m[2]];
          return {
            year: Number(m[3]),
            cutoffMonth: mm,
            period: `${m[3]}-${String(mm).padStart(2, '0')}`,
          };
        }
      }
      // Fallback: PERÍODO HASTA: 13/12/2026
      const dmy = upper.match(/(\d{2})\/(\d{2})\/(\d{4})/);
      if (dmy && (upper.includes('PERÍODO') || upper.includes('PERIODO'))) {
        const mm = Number(dmy[2]);
        return {
          year: Number(dmy[3]),
          cutoffMonth: mm,
          period: `${dmy[3]}-${dmy[2]}`,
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
    periodStart: string | null;
    periodEnd: string | null;
    openingBalance: number | null;
    closingBalance: number | null;
    minimumPayment: number | null;
    paymentDueDate: string | null;
  } {
    let periodStart: string | null = null;
    let periodEnd: string | null = null;
    let openingBalance: number | null = null;
    let closingBalance: number | null = null;
    let minimumPayment: number | null = null;
    let paymentDueDate: string | null = null;

    for (const line of lines) {
      const upper = line.toUpperCase();

      const allDates = [...upper.matchAll(/(\d{2})\/(\d{2})\/(\d{4})/g)];
      if (allDates.length >= 2 && periodStart === null) {
        periodStart = `${allDates[0][3]}-${allDates[0][2]}-${allDates[0][1]}`;
        periodEnd = `${allDates[1][3]}-${allDates[1][2]}-${allDates[1][1]}`;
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

      const numMatch = line.match(/([\d.]+,\d{2})\s*$/);
      if (numMatch) {
        const val = parseCommaAmount(numMatch[1]);
        if (!Number.isNaN(val)) {
          if (upper.includes('SALDO ANTERIOR') && openingBalance === null) {
            openingBalance = val;
          } else if (upper.includes('TOTAL A PAGAR') && closingBalance === null) {
            closingBalance = val;
          } else if (
            (upper.includes('PAGO MINIMO') ||
              upper.includes('PAGO MÍNIMO') ||
              upper.includes('MÍNIMO A PAGAR') ||
              upper.includes('MINIMO A PAGAR')) &&
            minimumPayment === null
          ) {
            minimumPayment = val;
          }
        }
      }
    }

    return {
      periodStart,
      periodEnd,
      openingBalance,
      closingBalance,
      minimumPayment,
      paymentDueDate,
    };
  }
}
