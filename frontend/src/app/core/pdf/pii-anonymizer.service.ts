import { Injectable } from '@angular/core';

@Injectable({ providedIn: 'root' })
export class PiiAnonymizerService {
  sanitizeLine(text: string): string {
    return text
      // Correos electrónicos
      .replace(/\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Z|a-z]{2,}\b/g, '[EMAIL]')
      // Tarjetas de crédito/débito (13 a 19 dígitos con o sin espacios/guiones)
      .replace(/\b(?:\d[ -]*?){13,19}\b/g, (match) => {
        const digits = match.replace(/\D/g, '');
        return `****${digits.slice(-4)}`;
      })
      // Cédula / RUC Ecuador o números de cuenta largos (10 a 13 dígitos seguidos)
      .replace(/\b\d{10,13}\b/g, (digits) => `[ID-***${digits.slice(-3)}]`)
      // Teléfonos ecuatorianos (09xxxxxxxx o +593...)
      .replace(/(?:\+593|09)\d{8}\b/g, '[TEL]')
      // Espacios duplicados
      .replace(/\s{2,}/g, ' ')
      .trim();
  }

  sanitizeDescription(description: string): string {
    return this.sanitizeLine(description);
  }
}