// Pure helpers for the mateajedrez-sitemap edge function.
// No Deno or npm imports on purpose: vitest imports this file directly.

export interface SitemapEntry {
  loc: string
  lastmod?: string
  changefreq?: 'always' | 'hourly' | 'daily' | 'weekly' | 'monthly' | 'yearly' | 'never'
  priority?: number
}

export interface ProductRow {
  id: string | null
  updated_at: string | null
}

export interface CategoryRow {
  slug: string | null
  updated_at: string | null
}

// Mirrors the public routes declared in src/App.tsx.
export const STATIC_ROUTES: ReadonlyArray<{
  path: string
  changefreq: NonNullable<SitemapEntry['changefreq']>
  priority: number
}> = [
  { path: '/', changefreq: 'daily', priority: 1.0 },
  { path: '/products', changefreq: 'daily', priority: 0.9 },
  { path: '/visitanos', changefreq: 'monthly', priority: 0.5 },
  { path: '/legal/privacidad', changefreq: 'yearly', priority: 0.2 },
  { path: '/legal/terminos', changefreq: 'yearly', priority: 0.2 },
]

export function escapeXml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;')
}

// Returns YYYY-MM-DD (UTC) or undefined when the input is null/empty/unparseable.
export function toSitemapDate(value: string | null | undefined): string | undefined {
  if (!value) return undefined
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return undefined
  return date.toISOString().slice(0, 10)
}

// Accepts "mateajedrez.uy", "https://mateajedrez.uy/" etc. Returns null when empty.
export function normalizeBaseUrl(raw: string | null | undefined): string | null {
  const trimmed = (raw ?? '').trim()
  if (!trimmed) return null
  const withScheme = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`
  const base = withScheme.replace(/\/+$/, '')
  // Nothing after the scheme means there was no host.
  if (/^https?:$/i.test(base)) return null
  return base
}

export function buildEntries(
  baseUrl: string,
  products: ReadonlyArray<ProductRow>,
  categories: ReadonlyArray<CategoryRow>,
): SitemapEntry[] {
  const entries: SitemapEntry[] = STATIC_ROUTES.map((r) => ({
    loc: `${baseUrl}${r.path}`,
    changefreq: r.changefreq,
    priority: r.priority,
  }))

  const seenSlugs = new Set<string>()
  for (const c of categories) {
    const slug = c.slug?.trim()
    if (!slug || seenSlugs.has(slug)) continue
    seenSlugs.add(slug)
    entries.push({
      loc: `${baseUrl}/categories/${encodeURIComponent(slug)}`,
      lastmod: toSitemapDate(c.updated_at),
      changefreq: 'weekly',
      priority: 0.7,
    })
  }

  const seenIds = new Set<string>()
  for (const p of products) {
    const id = p.id?.trim()
    if (!id || seenIds.has(id)) continue
    seenIds.add(id)
    entries.push({
      loc: `${baseUrl}/product/${encodeURIComponent(id)}`,
      lastmod: toSitemapDate(p.updated_at),
      changefreq: 'weekly',
      priority: 0.6,
    })
  }

  return entries
}

export function renderSitemapXml(entries: ReadonlyArray<SitemapEntry>): string {
  const urls = entries.map((e) => {
    const lines = [`    <loc>${escapeXml(e.loc)}</loc>`]
    if (e.lastmod) lines.push(`    <lastmod>${escapeXml(e.lastmod)}</lastmod>`)
    if (e.changefreq) lines.push(`    <changefreq>${e.changefreq}</changefreq>`)
    if (e.priority !== undefined) lines.push(`    <priority>${e.priority.toFixed(1)}</priority>`)
    return `  <url>\n${lines.join('\n')}\n  </url>`
  })
  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls.join('\n')}\n</urlset>\n`
}
