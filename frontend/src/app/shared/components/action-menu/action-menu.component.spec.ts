import { Component } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { ActionMenuComponent, ActionMenuItem } from './action-menu.component';

@Component({
  imports: [ActionMenuComponent],
  template: `
    <app-action-menu id="m1" [items]="items" ariaLabel="Menú 1" />
    <app-action-menu id="m2" [items]="items" ariaLabel="Menú 2" />
  `,
})
class TwoMenusHostComponent {
  items: ActionMenuItem[] = [
    { id: 'edit', label: 'Editar' },
    { id: 'delete', label: 'Eliminar', danger: true },
  ];
}

describe('ActionMenuComponent', () => {
  it('cierra el menú anterior automáticamente al abrir otro menú de 3 puntos', () => {
    const fixture = TestBed.createComponent(TwoMenusHostComponent);
    fixture.detectChanges();

    const btn1 = fixture.nativeElement.querySelector('#m1 button') as HTMLButtonElement;
    const btn2 = fixture.nativeElement.querySelector('#m2 button') as HTMLButtonElement;

    btn1.click();
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelectorAll('[role="menu"]').length).toBe(1);
    expect(btn1.getAttribute('aria-expanded')).toBe('true');

    btn2.click();
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelectorAll('[role="menu"]').length).toBe(1);
    expect(btn1.getAttribute('aria-expanded')).toBe('false');
    expect(btn2.getAttribute('aria-expanded')).toBe('true');
  });
});
