import { PichinchaAccountParser } from './pichincha-account.parser';
import { PichinchaVisaCardParser } from './pichincha-visa-card.parser';
import { TitaniumVisaParser } from './titanium-visa.parser';

describe('PDF Statement Parsers', () => {
  it('PichinchaAccountParser detecta pagos VISA BP, glosas genéricas y cuadre aritmético', () => {
    const parser = new PichinchaAccountParser();
    const lines = [
      'BANCO PICHINCHA C.A. | ESTADO DE CUENTA',
      'FECHA ÚLTIMO CORTE (FACTURA) | 06-11-2026',
      'FECHA ESTE CORTE (FACTURA) | 04-12-2026',
      'SALDO ANTERIOR | 214.30',
      'SALDO ACTUAL | 552.30',
      '09-nov. | 12 | 42477587 | TRANSFERENCIA INTERNET | 12.00 | 0.00 | 202.30',
      '09-nov. | 12 | 78745506 | TRANSFERENCIA INTERNET | 0.00 | 1000.00 | 1202.30',
      '16-nov. | 12 | 78201612 | 40596127-VISA BP -5K-27413908855 | 650.00 | 0.00 | 552.30',
    ];

    expect(parser.canParse(lines)).toBe(true);
    const res = parser.parse(lines, 'h'.repeat(64));
    expect(res.statementPeriod).toBe('2026-12');
    expect(res.openingBalance).toBe(214.3);
    expect(res.closingBalance).toBe(552.3);
    expect(res.arithmeticCheck?.ok).toBe(true);
    expect(res.transactions.length).toBe(3);
    expect(res.transactions[0].isGenericGloss).toBe(true);
    expect(res.transactions[2].transaction_type).toBe('card_payment');
  });

  it('TitaniumVisaParser marca pagos como card_payment y captura IVA digital sin descripción', () => {
    const parser = new TitaniumVisaParser();
    const lines = [
      'BANCO DINERS CLUB DEL ECUADOR S.A. | TITANIUM',
      'FECHA DE CORTE: 18/NOV/2026',
      'SALDO ANTERIOR: 312,60',
      'TOTAL A PAGAR: 51,68',
      'Consumo período actual',
      '06/11 | 1590311 | PTP - TELEFONICA ANDINA | 35,00',
      '15/11 | 1884733 | CLOUDBOX *ALMACENAMIENTO | 8 | 14,50',
      '15/11 | 1884733 | 2,18',
      'SUBTOTAL DE CONSUMOS: 51,68',
      'DETALLE DE PAGOS Y CRÉDITOS',
      '30/10 | 5120 | SU PAGO "MUCHAS GRACIAS" | 312,60-',
      'TOTAL PAGOS Y CRÉDITOS: 312,60-',
    ];

    expect(parser.canParse(lines)).toBe(true);
    const res = parser.parse(lines, 't'.repeat(64));
    expect(res.statementPeriod).toBe('2026-11');
    expect(res.transactions.length).toBe(4);
    expect(res.transactions[2].description).toBe('RET IVA SERV DIGITAL 100%');
    expect(res.transactions[2].amount).toBe(2.18);
    expect(res.transactions[2].transaction_type).toBe('expense');
    expect(res.transactions[3].transaction_type).toBe('card_payment');
    expect(res.arithmeticCheck?.ok).toBe(true);
  });

  it('PichinchaVisaCardParser parsea consumos repetidos, IVA digital y SU PAGO como card_payment', () => {
    const parser = new PichinchaVisaCardParser();
    const lines = [
      'BANCO PICHINCHA C.A. | TARJETA VISA',
      'FECHA DE EMISIÓN: 13 DIC 2026',
      'SALDO ANTERIOR | 624,91',
      'TOTAL A PAGAR USD | 58,98',
      'DETALLE DE MOVIMIENTOS',
      '23/11 | 75940 | SU PAGO "MUCHAS GRACIAS" | 624,91-',
      '27/11 | 6736715 | LA COSTA SEA FOOD Q | CONSUMO EC | 35,98',
      '02/12 | 7364439 | SP CERTIPROF C | CONSUMO US | 10,00',
      '02/12 | 7364439 | RET IVA SERV DIGITAL 100% | N/D | 1,50',
      '02/12 | 7364440 | SP CERTIPROF C | CONSUMO US | 10,00',
      '02/12 | 7364440 | RET IVA SERV DIGITAL 100% | N/D | 1,50',
      'SUBTOTAL : 58,98',
    ];

    expect(parser.canParse(lines)).toBe(true);
    const res = parser.parse(lines, 'v'.repeat(64));
    expect(res.statementPeriod).toBe('2026-12');
    expect(res.transactions.length).toBe(6);
    expect(res.transactions[0].transaction_type).toBe('card_payment');
    expect(res.transactions[0].amount).toBe(624.91);
    expect(res.transactions[2].reference_number).toBe('7364439');
    expect(res.transactions[4].reference_number).toBe('7364440');
    expect(res.arithmeticCheck?.ok).toBe(true);
  });
});
