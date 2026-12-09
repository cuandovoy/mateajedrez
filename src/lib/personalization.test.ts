import { describe, expect, it } from 'vitest'
import { buildEngravingInquiryMessage, isPersonalizedCategoryName } from './personalization'

describe('isPersonalizedCategoryName', () => {
  it('detecta "Personalizados a láser"', () => {
    expect(isPersonalizedCategoryName('Personalizados a láser')).toBe(true)
  })
  it('detecta "Personalizado en cuero" ignorando mayúsculas y espacios', () => {
    expect(isPersonalizedCategoryName('  PERSONALIZADO en cuero ')).toBe(true)
  })
  it('rechaza categorías no personalizadas', () => {
    expect(isPersonalizedCategoryName('Mates')).toBe(false)
  })
  it('rechaza cuando "personalizado" no está al inicio del nombre', () => {
    expect(isPersonalizedCategoryName('Regalos personalizados')).toBe(false)
  })
  it('detecta "Personalizádos" con tilde mal puesta (se ignoran acentos)', () => {
    expect(isPersonalizedCategoryName('Personalizádos')).toBe(true)
  })
  it('rechaza "Personalizar" (no empieza con "personalizado")', () => {
    expect(isPersonalizedCategoryName('Personalizar')).toBe(false)
  })
  it('rechaza prefijos parciales como "personal" y "Personas"', () => {
    expect(isPersonalizedCategoryName('personal')).toBe(false)
    expect(isPersonalizedCategoryName('Personas')).toBe(false)
  })
  it('rechaza un nombre de solo espacios', () => {
    expect(isPersonalizedCategoryName('   ')).toBe(false)
  })
  it('retorna false para null, undefined y vacío', () => {
    expect(isPersonalizedCategoryName(null)).toBe(false)
    expect(isPersonalizedCategoryName(undefined)).toBe(false)
    expect(isPersonalizedCategoryName('')).toBe(false)
  })
})

describe('buildEngravingInquiryMessage', () => {
  it('incluye el nombre del producto y el link', () => {
    const msg = buildEngravingInquiryMessage('Mate pampa', 'https://x.test/p/1')
    expect(msg).toContain('grabado')
    expect(msg).toContain('"Mate pampa"')
    expect(msg).toContain('https://x.test/p/1')
  })
  it('conserva comillas y caracteres especiales del nombre sin escapar', () => {
    const msg = buildEngravingInquiryMessage('Mate "Pampa" & Co. ñandú', 'https://x.test/p/1?a=1&b=2')
    expect(msg).toContain('"Mate "Pampa" & Co. ñandú"')
    expect(msg).toContain('(https://x.test/p/1?a=1&b=2)')
  })
  it('no falla con nombre vacío', () => {
    expect(buildEngravingInquiryMessage('', 'https://x.test')).toBe('Hola! Quiero consultar por un grabado para "" (https://x.test)')
  })
})
