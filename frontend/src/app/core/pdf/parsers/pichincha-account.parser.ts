import {
  isGenericStatementGloss,
  type ParsedStatement,
  type ParsedTransaction,
  type ParsedTransactionType,
  type StatementParser,
} from '../statement-parser.models';

const MONTHS_ES: Record<string, number> = {
  ene: 1,
  feb: 2,
  mar: 3,
  abr: 4,
  may: 5,
  jun: 6,
  jul: 7,
  ago: 8,
  sep: 9,
  oct: 10,
  nov: 11,
  dic: 12,
};

const CARD_PAYMENT_RE =
  /\b\d+-(?:VISA|MASTERCARD|DINERS|TITANIUM|DISCOVER)\s+BP\b|PAGO\s+(?:DE\s+)?TARJETA/i;

export class PichinchaAccountParser implements StatementParser {
  readonly name = 'Banco Pichincha (Cuenta)';

  canParse(lines: string[]): boolean {
    const joined = lines.slice(0, 40).join(' ').toUpperCase();
    return (
      joined.includes('PICHINCHA') &&
      joined.includes('ESTADO DE CUENTA') &&
      !joined.includes('TARJETA VISA')
    );
  }

  parse(lines: string[], fileHash: string): ParsedStatement {
    const { year, cutoffMonth, period, periodStart, periodEnd } = this.extractDates(lines);
    const { openingBalance, closingBalance: headerClosing } = this.extractSummaryBalances(lines);
    const transactions: ParsedTransaction[] = [];

    // Patrón de fila: 09-nov. | 12 | 42477587 | DESCRIPCION | 12.00 | 0.00 | 202.30
    const rowRegex =
      /^(\d{2})-([a-z]{3})\.?\s*\|\s*\d+\s*\|\s*(\d+)\s*\|\s*(.+?)\s*\|\s*([\d,]+\.\d{2})\s*\|\s*([\d,]+\.\d{2})\s*\|\s*([\d,]+\.\d{2})$/i;

    let lastRowBalance: number | null = null;
    let totalDebits = 0;
    let totalCredits = 0;

    for (const line of lines) {
      const match = line.match(rowRegex);
      if (!match) continue;

      const [, dayStr, monthStr, docNum, rawDesc, debitStr, creditStr, balanceStr] = match;
      const month = MONTHS_ES[monthStr.toLowerCase()];
      if (!month) continue;

      // Si el corte es en enero y el movimiento es de diciembre, pertenece al año anterior
      const txYear = cutoffMonth < month ? year - 1 : year;
      const txDate = `${txYear}-${String(month).padStart(2, '0')}-${dayStr}`;

      const debit = parseFloat(debitStr.replace(/,/g, ''));
      const credit = parseFloat(creditStr.replace(/,/g, ''));
      lastRowBalance = parseFloat(balanceStr.replace(/,/g, ''));

      const isIncome = credit > 0 && debit === 0;
      const amount = isIncome ? credit : debit;
      if (amount <= 0) continue;

      if (isIncome) totalCredits += amount;
      else totalDebits += amount;

      const description = rawDesc.replace(/^\*+/, '').trim();
      let txType: ParsedTransactionType = isIncome ? 'income' : 'expense';
      if (!isIncome && CARD_PAYMENT_RE.test(description)) {
        txType = 'card_payment';
      }

      const generic = txType !== 'card_payment' && isGenericStatementGloss(description);

      transactions.push({
        transaction_date: txDate,
        description,
        amount,
        transaction_type: txType,
        reference_number: docNum,
        installment_current: null,
        installment_total: null,
        selected: true,
        isGenericGloss: generic,
        needs_review: generic,
      });
    }

    const closingBalance = headerClosing ?? lastRowBalance;
    let arithmeticCheck: { ok: boolean; message: string } | undefined;
    if (openingBalance !== null && closingBalance !== null && transactions.length > 0) {
      const computed = Math.round((openingBalance + totalCredits - totalDebits) * 100) / 100;
      const diff = Math.round((computed - closingBalance) * 100) / 100;
      arithmeticCheck =
        Math.abs(diff) <= 0.02
          ? {
              ok: true,
              message: `Cuadre PDF verificado: saldo final $${closingBalance.toFixed(2)}`,
            }
          : {
              ok: false,
              message: `Diferencia de lectura PDF: calculado $${computed.toFixed(2)} vs. oficial $${closingBalance.toFixed(2)}`,
            };
    }

    return {
      parserName: this.name,
      fileHash,
      statementPeriod: period,
      periodStart,
      periodEnd,
      openingBalance,
      closingBalance,
      arithmeticCheck,
      transactions,
      rawLinesPreview: lines.slice(0, 60),
    };
  }

  private extractDates(lines: string[]): {
    year: number;
    cutoffMonth: number;
    period: string;
    periodStart: string | null;
    periodEnd: string | null;
  } {
    let periodStart: string | null = null;
    let periodEnd: string | null = null;
    let year: number | null = null;
    let cutoffMonth: number | null = null;

    for (const line of lines.slice(0, 45)) {
      const upper = line.toUpperCase();
      const m = line.match(/(\d{2})-(\d{2})-(\d{4})/);
      if (!m) continue;
      const iso = `${m[3]}-${m[2]}-${m[1]}`;
      if (upper.includes('FECHA ÚLTIMO CORTE') || upper.includes('FECHA ULTIMO CORTE')) {
        if (!periodStart) periodStart = iso;
      } else if (upper.includes('FECHA ESTE CORTE')) {
        periodEnd = iso;
        year = Number(m[3]);
        cutoffMonth = Number(m[2]);
      }
    }

    if (year !== null && cutoffMonth !== null) {
      return {
        year,
        cutoffMonth,
        period: `${year}-${String(cutoffMonth).padStart(2, '0')}`,
        periodStart,
        periodEnd,
      };
    }

    const now = new Date();
    const mm = String(now.getMonth() + 1).padStart(2, '0');
    return {
      year: now.getFullYear(),
      cutoffMonth: now.getMonth() + 1,
      period: `${now.getFullYear()}-${mm}`,
      periodStart,
      periodEnd,
    };
  }

  private extractSummaryBalances(lines: string[]): {
    openingBalance: number | null;
    closingBalance: number | null;
  } {
    let openingBalance: number | null = null;
    let closingBalance: number | null = null;

    for (const line of lines.slice(0, 50)) {
      const upper = line.toUpperCase();
      const amountMatch = line.match(/([\d,]+\.\d{2})\s*$/);
      if (!amountMatch) continue;
      const value = parseFloat(amountMatch[1].replace(/,/g, ''));
      if (Number.isNaN(value)) continue;

      if (upper.includes('SALDO ANTERIOR')) {
        openingBalance = value;
      } else if (upper.includes('SALDO ACTUAL')) {
        closingBalance = value;
      }
    }

    return { openingBalance, closingBalance };
  }
}
