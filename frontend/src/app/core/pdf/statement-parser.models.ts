export type ParsedTransactionType =
  | 'income'
  | 'expense'
  | 'transfer_out'
  | 'transfer_in'
  | 'card_payment';

export interface ParsedTransaction {
  transaction_date: string; // YYYY-MM-DD
  description: string;
  amount: number;
  transaction_type: ParsedTransactionType;
  reference_number: string | null;
  installment_current: number | null;
  installment_total: number | null;
  selected: boolean; // Para permitir desmarcar filas en la vista previa
  counterpart_account_id?: string | null; // Para traspasos internos (ej. hacia Cuenta Flexible)
  isGenericGloss?: boolean; // Ej. TRANSFERENCIA INTERNET para resaltar revisión rápida
  needs_review?: boolean;
}

export interface StatementArithmeticCheck {
  ok: boolean;
  message: string;
}

export interface ParsedStatement {
  parserName: string;
  fileHash: string;
  statementPeriod: string; // Ej: 2026-11
  periodStart?: string | null;
  periodEnd?: string | null;
  openingBalance?: number | null;
  closingBalance?: number | null;
  minimumPayment?: number | null;
  paymentDueDate?: string | null;
  arithmeticCheck?: StatementArithmeticCheck;
  transactions: ParsedTransaction[];
  rawLinesPreview: string[]; // Útil para depurar plantillas nuevas
  sanitizedLines?: string[]; // Líneas anonimizadas completas para fallback IA si no coincide plantilla
}

export interface StatementParser {
  readonly name: string;
  canParse(lines: string[]): boolean;
  parse(lines: string[], fileHash: string): ParsedStatement;
}

const GENERIC_GLOSS_RE =
  /^(transferencia\s+internet|transferencia\s+interbancaria|transferencia\s+local|cobro\s+interbancario)/i;

export function isGenericStatementGloss(description: string): boolean {
  return GENERIC_GLOSS_RE.test(description.trim());
}
