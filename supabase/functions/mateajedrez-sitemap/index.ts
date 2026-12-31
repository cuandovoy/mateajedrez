// Supabase Edge Function: mateajedrez-sitemap
// Public, read-only sitemap.xml for the Mate Ajedrez store. Takes no input.

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'
import {
  buildEntries,
  normalizeBaseUrl,
  renderSitemapXml,
  type CategoryRow,
  type ProductRow,
} from './sitemap.ts'

const STORE_SLUG = 'mate-ajedrez'
const SUPABASE_URL = Deno.env.get('SUPABASE_URL') ?? ''
const SUPABASE_SERVICE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? ''

function text(status: number, body: string, extra: Record<string, string> = {}): Response {
  return new Response(body, {
    status,
    headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store', ...extra },
  })
}

Deno.serve(async (req: Request) => {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    return text(405, 'Method not allowed', { Allow: 'GET, HEAD' })
  }

  try {
    const supabase = createClient(SUPABASE_URL, SUPABASE_SERVICE_KEY)

    const { data: orgData, error: orgError } = await supabase.rpc('get_org_by_slug', { p_slug: STORE_SLUG })
    if (orgError) {
      console.error('[mateajedrez-sitemap] get_org_by_slug failed:', orgError.message)
      return text(500, 'Internal error')
    }
    const org = (Array.isArray(orgData) ? orgData[0] : orgData) as { id?: string } | null | undefined
    if (!org?.id) return text(404, 'Organization not found')
    const orgId = org.id

    const [domainResult, productsResult, categoriesResult] = await Promise.all([
      supabase.from('organizations').select('custom_domain').eq('id', orgId).maybeSingle(),
      supabase
        .from('products')
        .select('id, updated_at')
        .eq('organization_id', orgId)
        .eq('is_active', true)
        .eq('visible_in_store', true),
      supabase.from('categories').select('slug, updated_at').eq('organization_id', orgId).not('slug', 'is', null),
    ])

    const queryError = domainResult.error ?? productsResult.error ?? categoriesResult.error
    if (queryError) {
      // Never serve a partial sitemap.
      console.error('[mateajedrez-sitemap] query failed:', queryError.message)
      return text(500, 'Internal error')
    }

    const baseUrl = normalizeBaseUrl((domainResult.data as { custom_domain?: string | null } | null)?.custom_domain)
    if (!baseUrl) return text(422, 'Organization has no custom_domain configured')

    const xml = renderSitemapXml(
      buildEntries(baseUrl, (productsResult.data ?? []) as ProductRow[], (categoriesResult.data ?? []) as CategoryRow[]),
    )

    return new Response(req.method === 'HEAD' ? null : xml, {
      status: 200,
      headers: {
        'Content-Type': 'application/xml; charset=utf-8',
        'Cache-Control': 'public, max-age=3600',
      },
    })
  } catch (err) {
    console.error('[mateajedrez-sitemap] unexpected error:', err)
    return text(500, 'Internal error')
  }
})
