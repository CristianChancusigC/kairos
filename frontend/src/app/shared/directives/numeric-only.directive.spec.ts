import { Component } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { NumericOnlyDirective } from './numeric-only.directive';

@Component({
  imports: [NumericOnlyDirective],
  template: `
    <input id="decimal" type="number" appNumericOnly />
    <input id="integer" type="number" appNumericOnly [allowDecimal]="false" />
    <input id="signed" type="number" appNumericOnly [allowNegative]="true" />
  `,
})
class TestHostComponent {}

describe('NumericOnlyDirective', () => {
  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [TestHostComponent],
    }).compileComponents();
  });

  function createInput(id: string): HTMLInputElement {
    const fixture = TestBed.createComponent(TestHostComponent);
    fixture.detectChanges();
    return fixture.nativeElement.querySelector(`#${id}`) as HTMLInputElement;
  }

  function pressKey(input: HTMLInputElement, key: string): KeyboardEvent {
    const event = new KeyboardEvent('keydown', { key, cancelable: true });
    input.dispatchEvent(event);
    return event;
  }

  it('bloquea letras, notación científica y signos en campos decimales positivos', () => {
    const input = createInput('decimal');
    expect(input.getAttribute('inputmode')).toBe('decimal');

    for (const key of ['a', 'Z', 'e', 'E', '+', '-', ',', '$']) {
      expect(pressKey(input, key).defaultPrevented).toBe(true);
    }

    for (const key of ['0', '5', '9', '.', 'Backspace', 'Tab', 'ArrowLeft']) {
      expect(pressKey(input, key).defaultPrevented).toBe(false);
    }
  });

  it('bloquea decimales en campos de enteros (cuotas)', () => {
    const input = createInput('integer');
    expect(input.getAttribute('inputmode')).toBe('numeric');
    expect(pressKey(input, '.').defaultPrevented).toBe(true);
    expect(pressKey(input, 'e').defaultPrevented).toBe(true);
    expect(pressKey(input, '3').defaultPrevented).toBe(false);
  });

  it('permite signo negativo solo cuando allowNegative es true', () => {
    const input = createInput('signed');
    expect(pressKey(input, '-').defaultPrevented).toBe(false);
    expect(pressKey(input, 'e').defaultPrevented).toBe(true);
    expect(pressKey(input, '+').defaultPrevented).toBe(true);
  });

  it('bloquea pegado de texto con letras o notación científica', () => {
    const input = createInput('decimal');

    const badPaste = new Event('paste', { cancelable: true }) as ClipboardEvent;
    Object.defineProperty(badPaste, 'clipboardData', {
      value: { getData: () => '12abc' },
    });
    input.dispatchEvent(badPaste);
    expect(badPaste.defaultPrevented).toBe(true);

    const sciPaste = new Event('paste', { cancelable: true }) as ClipboardEvent;
    Object.defineProperty(sciPaste, 'clipboardData', {
      value: { getData: () => '1e5' },
    });
    input.dispatchEvent(sciPaste);
    expect(sciPaste.defaultPrevented).toBe(true);

    const goodPaste = new Event('paste', { cancelable: true }) as ClipboardEvent;
    Object.defineProperty(goodPaste, 'clipboardData', {
      value: { getData: () => '123.45' },
    });
    input.dispatchEvent(goodPaste);
    expect(goodPaste.defaultPrevented).toBe(false);
  });
});
