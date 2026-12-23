import { Injectable, inject } from '@angular/core';
import { PdfTextExtractorService } from './pdf-text-extractor.service';
import { PiiAnonymizerService } from './pii-anonymizer.service';
import { PichinchaAccountParser } from './parsers/pichincha-account.parser';
import { PichinchaVisaCardParser } from './parsers/pichincha-visa-card.parser';
import { TitaniumVisaParser } from './parsers/titanium-visa.parser';
import type { ParsedStatement, StatementParser } from './statement-parser.models';

@Injectable({ providedIn: 'root' })
export class StatementParserService {
  private readonly extractor = inject(PdfTextExtractorService);
  private readonly anonymizer = inject(PiiAnonymizerService);

  private readonly parsers: StatementParser[] = [
    new PichinchaVisaCardParser(),
    new PichinchaAccountParser(),
    new TitaniumVisaParser(),
  ];

  async parsePdf(file: File): Promise<ParsedStatement> {
    const { fileHash, lines } = await this.extractor.extract(file);
    const parser = this.parsers.find((p) => p.canParse(lines));

    if (!parser) {
      const sanitizedAll = lines.slice(0, 300).map((l) => this.anonymizer.sanitizeLine(l));
      return {
        parserName: 'No reconocido',
        fileHash,
        statementPeriod: new Date().toISOString().slice(0, 7),
        transactions: [],
        rawLinesPreview: sanitizedAll.slice(0, 60),
        sanitizedLines: sanitizedAll,
      };
    }

    const parsed = parser.parse(lines, fileHash);

    // Anonimización transversal obligatoria sobre todas las descripciones
    parsed.transactions = parsed.transactions.map((tx) => ({
      ...tx,
      description: this.anonymizer.sanitizeDescription(tx.description),
    }));

    if (parsed.transactions.length === 0) {
      parsed.sanitizedLines = lines.slice(0, 300).map((l) => this.anonymizer.sanitizeLine(l));
    }

    return parsed;
  }
}