import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import type { Plugin } from 'vite'

const FUNCTION_NAME = 'mateajedrez-sitemap'
const FETCH_TIMEOUT_MS = 15_000
export const TARGET_STORE_SLUG = 'mate-ajedrez'

export function countUrls(xml: string): number {
  return (xml.match(/<url>/g) ?? []).length
}

export function isSitemapBody(xml: string): boolean {
  return xml.includes('<urlset')
}

// Accepts "https://<ref>.supabase.co" and returns "<ref>"; null for anything else (e.g. custom/local URLs).
export function parseProjectRef(supabaseUrl: string | undefined | null): string | null {
  const match = /^https?:\/\/([a-z0-9]+)\.supabase\.co\/?/i.exec((supabaseUrl ?? '').trim())
  return match ? match[1] : null
}

export function buildFunctionUrl(projectRef: string): string {
  return `https://${projectRef}.supabase.co/functions/v1/${FUNCTION_NAME}`
}

// Vite cascades .env into every mode, so VITE_STORE_SLUG=mate-ajedrez leaks into
// `--mode laboutique` (whose .env.laboutique points to another Supabase project).
// Hence the slug alone is not enough: only the default production build qualifies.
export function shouldRunSitemap(storeSlug: string | undefined | null, mode: string = 'production'): boolean {
  return mode === 'production' && (storeSlug ?? '').trim() === TARGET_STORE_SLUG
}

// The ref in VITE_SUPABASE_URL always wins. The CLI-linked ref is only a fallback when the URL is absent.
export function resolveProjectRef(
  supabaseUrl: string | undefined | null,
  readLinkedRef: () => string | null,
): string | null {
  const fromUrl = parseProjectRef(supabaseUrl)
  if (fromUrl) return fromUrl
  if ((supabaseUrl ?? '').trim()) return null
  return readLinkedRef()
}

export interface SitemapDeps {
  fetch: (url: string, init: { signal: AbortSignal }) => Promise<{ ok: boolean; status: number; text: () => Promise<string> }>
  writeFile: (body: string) => void
  warn: (msg: string) => void
  info: (msg: string) => void
  timeoutMs?: number
}

// Never throws — any failure becomes a warning and the committed public/sitemap.xml stays as fallback.
export async function fetchAndWriteSitemap(url: string, deps: SitemapDeps): Promise<void> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), deps.timeoutMs ?? FETCH_TIMEOUT_MS)
  try {
    const res = await deps.fetch(url, { signal: controller.signal })
    if (!res.ok) {
      deps.warn(`[sitemap] ${url} responded ${res.status}; keeping fallback sitemap.xml`)
      return
    }
    const body = await res.text()
    if (!isSitemapBody(body)) {
      deps.warn(`[sitemap] ${url} returned a body without <urlset>; keeping fallback sitemap.xml`)
      return
    }
    deps.writeFile(body)
    deps.info(`sitemap.xml written (${countUrls(body)} URLs)`)
  } catch (err) {
    deps.warn(`[sitemap] could not fetch dynamic sitemap (${err instanceof Error ? err.message : String(err)}); keeping fallback sitemap.xml`)
  } finally {
    clearTimeout(timer)
  }
}

interface SitemapPluginOptions {
  supabaseUrl?: string
  rootDir: string
}

// Build-only thin wrapper; register it only when shouldRunSitemap(VITE_STORE_SLUG) is true.
export function dynamicSitemapPlugin({ supabaseUrl, rootDir }: SitemapPluginOptions): Plugin {
  let outDir = 'dist'
  return {
    name: 'dynamic-sitemap',
    apply: 'build',
    configResolved(config) {
      outDir = path.resolve(config.root, config.build.outDir)
    },
    async closeBundle() {
      const ref = resolveProjectRef(supabaseUrl, () => {
        try {
          return readFileSync(path.join(rootDir, 'supabase/.temp/project-ref'), 'utf-8').trim() || null
        } catch {
          return null
        }
      })
      if (!ref) {
        this.warn('[sitemap] could not resolve the Supabase project ref; keeping fallback sitemap.xml')
        return
      }
      await fetchAndWriteSitemap(buildFunctionUrl(ref), {
        fetch: (url, init) => fetch(url, init),
        writeFile: (body) => {
          mkdirSync(outDir, { recursive: true })
          writeFileSync(path.join(outDir, 'sitemap.xml'), body, 'utf-8')
        },
        warn: (msg) => this.warn(msg),
        info: (msg) => console.log(msg),
      })
    },
  }
}
