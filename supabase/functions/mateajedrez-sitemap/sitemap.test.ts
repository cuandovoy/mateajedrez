import { describe, it, expect } from 'vitest'
import {
  STATIC_ROUTES,
  buildEntries,
  escapeXml,
  normalizeBaseUrl,
  renderSitemapXml,
  toSitemapDate,
} from './sitemap'

describe('escapeXml', () => {
  it('escapa & < > " y \'', () => {
    expect(escapeXml(`a&b<c>d"e'f`)).toBe('a&amp;b&lt;c&gt;d&quot;e&apos;f')
  })
  it('no doble-escapa el ampersand de una entidad ya generada', () => {
    expect(escapeXml('&lt;')).toBe('&amp;lt;')
  })
  it('deja intacto un texto sin caracteres especiales', () => {
    expect(escapeXml('https://mateajedrez.uy/products')).toBe('https://mateajedrez.uy/products')
  })
  it('retorna string vacío para vacío', () => {
    expect(escapeXml('')).toBe('')
  })
})

describe('toSitemapDate', () => {
  it('formatea un timestamp ISO a YYYY-MM-DD', () => {
    expect(toSitemapDate('2026-03-05T14:22:11.000Z')).toBe('2026-03-05')
  })
  it('usa UTC (no el timezone local) cerca de medianoche', () => {
    expect(toSitemapDate('2026-03-05T23:59:59Z')).toBe('2026-03-05')
  })
  it('retorna undefined para null', () => {
    expect(toSitemapDate(null)).toBeUndefined()
  })
  it('retorna undefined para undefined y string vacío', () => {
    expect(toSitemapDate(undefined)).toBeUndefined()
    expect(toSitemapDate('')).toBeUndefined()
  })
  it('retorna undefined para fecha inválida', () => {
    expect(toSitemapDate('no-es-fecha')).toBeUndefined()
  })
})

describe('normalizeBaseUrl', () => {
  it('agrega https:// cuando falta', () => {
    expect(normalizeBaseUrl('mateajedrez.uy')).toBe('https://mateajedrez.uy')
  })
  it('quita barras finales', () => {
    expect(normalizeBaseUrl('https://mateajedrez.uy///')).toBe('https://mateajedrez.uy')
  })
  it('respeta http:// explícito', () => {
    expect(normalizeBaseUrl('http://mateajedrez.uy')).toBe('http://mateajedrez.uy')
  })
  it('recorta espacios', () => {
    expect(normalizeBaseUrl('  mateajedrez.uy/ ')).toBe('https://mateajedrez.uy')
  })
  it('retorna null para null, undefined, vacío y solo espacios', () => {
    expect(normalizeBaseUrl(null)).toBeNull()
    expect(normalizeBaseUrl(undefined)).toBeNull()
    expect(normalizeBaseUrl('')).toBeNull()
    expect(normalizeBaseUrl('   ')).toBeNull()
  })
  it('retorna null cuando solo hay esquema sin host', () => {
    expect(normalizeBaseUrl('https://')).toBeNull()
  })
})

describe('buildEntries', () => {
  const base = 'https://mateajedrez.uy'

  it('con catálogo vacío devuelve solo las páginas estáticas', () => {
    const entries = buildEntries(base, [], [])
    expect(entries).toHaveLength(STATIC_ROUTES.length)
    expect(entries.map((e) => e.loc)).toEqual([
      `${base}/`,
      `${base}/products`,
      `${base}/visitanos`,
      `${base}/legal/privacidad`,
      `${base}/legal/terminos`,
    ])
  })

  it('arma rutas de categoría y producto como en App.tsx', () => {
    const entries = buildEntries(
      base,
      [{ id: 'p1', updated_at: '2026-01-02T00:00:00Z' }],
      [{ slug: 'mates', updated_at: '2026-01-03T00:00:00Z' }],
    )
    const locs = entries.map((e) => e.loc)
    expect(locs).toContain(`${base}/categories/mates`)
    expect(locs).toContain(`${base}/product/p1`)
    expect(entries.find((e) => e.loc.endsWith('/product/p1'))?.lastmod).toBe('2026-01-02')
  })

  it('omite lastmod cuando updated_at es null o inválido', () => {
    const entries = buildEntries(
      base,
      [{ id: 'p1', updated_at: null }],
      [{ slug: 'x', updated_at: 'basura' }],
    )
    expect(entries.find((e) => e.loc.endsWith('/product/p1'))?.lastmod).toBeUndefined()
    expect(entries.find((e) => e.loc.endsWith('/categories/x'))?.lastmod).toBeUndefined()
  })

  it('deduplica slugs de categoría repetidos', () => {
    const entries = buildEntries(
      base,
      [],
      [
        { slug: 'mates', updated_at: null },
        { slug: 'mates', updated_at: null },
      ],
    )
    expect(entries.filter((e) => e.loc.endsWith('/categories/mates'))).toHaveLength(1)
  })

  it('deduplica ids de producto repetidos', () => {
    const entries = buildEntries(
      base,
      [
        { id: 'p1', updated_at: null },
        { id: 'p1', updated_at: null },
      ],
      [],
    )
    expect(entries.filter((e) => e.loc.endsWith('/product/p1'))).toHaveLength(1)
  })

  it('ignora categorías con slug null o vacío y productos sin id', () => {
    const entries = buildEntries(
      base,
      [{ id: null, updated_at: null }],
      [
        { slug: null, updated_at: null },
        { slug: '  ', updated_at: null },
      ],
    )
    expect(entries).toHaveLength(STATIC_ROUTES.length)
  })

  it('codifica caracteres especiales del slug en la URL', () => {
    const entries = buildEntries(base, [], [{ slug: 'a b&c', updated_at: null }])
    expect(entries.some((e) => e.loc === `${base}/categories/a%20b%26c`)).toBe(true)
  })
})

describe('renderSitemapXml', () => {
  it('genera un urlset válido con declaración XML', () => {
    const xml = renderSitemapXml(buildEntries('https://mateajedrez.uy', [], []))
    expect(xml.startsWith('<?xml version="1.0" encoding="UTF-8"?>')).toBe(true)
    expect(xml).toContain('<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">')
    expect(xml.match(/<url>/g)).toHaveLength(STATIC_ROUTES.length)
    expect(xml.trimEnd().endsWith('</urlset>')).toBe(true)
  })

  it('escapa caracteres especiales en <loc>', () => {
    const xml = renderSitemapXml([{ loc: 'https://x.uy/?a=1&b=2' }])
    expect(xml).toContain('<loc>https://x.uy/?a=1&amp;b=2</loc>')
  })

  it('omite lastmod/changefreq/priority cuando no están', () => {
    const xml = renderSitemapXml([{ loc: 'https://x.uy/' }])
    expect(xml).not.toContain('<lastmod>')
    expect(xml).not.toContain('<changefreq>')
    expect(xml).not.toContain('<priority>')
  })

  it('formatea priority con un decimal', () => {
    const xml = renderSitemapXml([{ loc: 'https://x.uy/', priority: 1 }])
    expect(xml).toContain('<priority>1.0</priority>')
  })

  it('con lista vacía devuelve un urlset sin <url>', () => {
    const xml = renderSitemapXml([])
    expect(xml).toContain('<urlset')
    expect(xml).not.toContain('<url>')
  })
})
