import { TestBed } from '@angular/core/testing';
import { BalanceVisibilityService } from './balance-visibility.service';

describe('BalanceVisibilityService', () => {
  let service: BalanceVisibilityService;

  beforeEach(() => {
    localStorage.removeItem('kairos-hide-balances');
    TestBed.configureTestingModule({});
    service = TestBed.inject(BalanceVisibilityService);
  });

  afterEach(() => {
    localStorage.removeItem('kairos-hide-balances');
  });

  it('muestra los montos normalmente cuando no está oculto', () => {
    expect(service.hidden()).toBe(false);
    expect(service.format(123.45)).toBe('$123.45');
    expect(service.format(1234.56)).toBe('$1,234.56');
  });

  it('reemplaza solo los dígitos por asteriscos al ocultar', () => {
    service.toggle();
    expect(service.hidden()).toBe(true);
    expect(service.format(123.45)).toBe('$***.**');
    expect(service.format(1234.56)).toBe('$*,***.**');
    expect(service.format(-45)).toBe('-$**.**');
  });
});
