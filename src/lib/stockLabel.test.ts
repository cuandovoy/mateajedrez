import { describe, expect, it } from 'vitest'
import { getAvailableStockLabel, getLimitedStockMessage } from './stockLabel'

describe('getAvailableStockLabel', () => {
  it('retorna "Sin stock" con stock 0', () => {
    expect(getAvailableStockLabel(0)).toBe('Sin stock')
  })
  it('retorna "Sin stock" con stock negativo', () => {
    expect(getAvailableStockLabel(-3)).toBe('Sin stock')
  })
  it('retorna "Última unidad" con stock 1, ignorando la unidad', () => {
    expect(getAvailableStockLabel(1)).toBe('Última unidad')
    expect(getAvailableStockLabel(1, 'kg')).toBe('Última unidad')
  })
  it('retorna "2 unidades disponibles" con stock 2 y sin unidad', () => {
    expect(getAvailableStockLabel(2)).toBe('2 unidades disponibles')
  })
  it('usa "unidades" cuando la unidad es null, undefined o vacía', () => {
    expect(getAvailableStockLabel(5, null)).toBe('5 unidades disponibles')
    expect(getAvailableStockLabel(5, undefined)).toBe('5 unidades disponibles')
    expect(getAvailableStockLabel(5, '  ')).toBe('5 unidades disponibles')
  })
  it('pluraliza la unidad "unidad" por defecto', () => {
    expect(getAvailableStockLabel(3, 'Unidad')).toBe('3 unidades disponibles')
  })
  it('no re-pluraliza una unidad que ya viene en plural ("Unidades" se respeta tal cual)', () => {
    expect(getAvailableStockLabel(3, 'Unidades')).toBe('3 Unidades disponibles')
  })
  it('no redondea un stock no entero (se muestra tal cual)', () => {
    expect(getAvailableStockLabel(2.5)).toBe('2.5 unidades disponibles')
  })
  it('respeta una unidad personalizada tal cual', () => {
    expect(getAvailableStockLabel(10, 'kg')).toBe('10 kg disponibles')
  })
  it('soporta números grandes', () => {
    expect(getAvailableStockLabel(12345)).toBe('12345 unidades disponibles')
  })
})

describe('getLimitedStockMessage', () => {
  it('usa singular cuando queda 1 unidad', () => {
    expect(getLimitedStockMessage(1, 'Mate')).toBe('Solo queda 1 unidad disponible de "Mate"')
  })
  it('usa plural cuando quedan varias unidades', () => {
    expect(getLimitedStockMessage(4, 'Mate')).toBe('Solo hay 4 unidades disponibles de "Mate"')
  })
  it('con 0 disponibles usa el plural genérico (el caso sin stock lo cubre el estado "Sin stock" fuera del helper)', () => {
    expect(getLimitedStockMessage(0, 'Mate')).toBe('Solo hay 0 unidades disponibles de "Mate"')
  })
  it('con stock no entero usa el plural y no redondea', () => {
    expect(getLimitedStockMessage(1.5, 'Mate')).toBe('Solo hay 1.5 unidades disponibles de "Mate"')
  })
  it('conserva comillas del nombre del producto', () => {
    expect(getLimitedStockMessage(2, 'Mate "Pampa"')).toBe('Solo hay 2 unidades disponibles de "Mate "Pampa""')
  })
})
