export interface ParsedTransaction {
  transaction_date: string; // YYYY-MM-DD
  description: string;
  amount: number;
  transaction_type: 'income' | 'expense';
  reference_number: string | null;
  installment_current: number | null;
  installment_total: number | null;
  selected: boolean; // Para permitir desmarcar filas en la vista previa
}

export interface ParsedStatement {
  parserName: string;
  fileHash: string;
  statementPeriod: string; // Ej: 2026-11
  transactions: ParsedTransaction[];
  rawLinesPreview: string[]; // Útil para depurar plantillas nuevas
  sanitizedLines?: string[]; // Líneas anonimizadas completas para fallback IA si no coincide plantilla
}

export interface StatementParser {
  readonly name: string;
  canParse(lines: string[]): boolean;
  parse(lines: string[], fileHash: string): ParsedStatement;
}