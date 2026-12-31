import { describe, it, expect, vi } from 'vitest'
import {
  buildFunctionUrl,
  countUrls,
  fetchAndWriteSitemap,
  isSitemapBody,
  parseProjectRef,
  resolveProjectRef,
  shouldRunSitemap,
  type SitemapDeps,
} from './sitemap'

describe('countUrls', () => {
  it('cuenta las entradas <url>', () => {
    expect(countUrls('<urlset><url><loc>a</loc></url><url><loc>b</loc></url></urlset>')).toBe(2)
  })
  it('retorna 0 para un urlset vacío', () => {
    expect(countUrls('<urlset></urlset>')).toBe(0)
  })
  it('retorna 0 para texto vacío', () => {
    expect(countUrls('')).toBe(0)
  })
})

describe('isSitemapBody', () => {
  it('acepta un cuerpo con <urlset', () => {
    expect(isSitemapBody('<?xml version="1.0"?><urlset xmlns="x"></urlset>')).toBe(true)
  })
  it('rechaza una página HTML de error', () => {
    expect(isSitemapBody('<html><body>502</body></html>')).toBe(false)
  })
  it('rechaza un cuerpo vacío', () => {
    expect(isSitemapBody('')).toBe(false)
  })
})

describe('parseProjectRef', () => {
  it('extrae el ref de una URL de Supabase', () => {
    expect(parseProjectRef('https://abc123.supabase.co')).toBe('abc123')
  })
  it('tolera barra final', () => {
    expect(parseProjectRef('https://abc123.supabase.co/')).toBe('abc123')
  })
  it('retorna null para URL no supabase.co (ej. local)', () => {
    expect(parseProjectRef('http://127.0.0.1:54321')).toBeNull()
  })
  it('retorna null para undefined, null y vacío', () => {
    expect(parseProjectRef(undefined)).toBeNull()
    expect(parseProjectRef(null)).toBeNull()
    expect(parseProjectRef('')).toBeNull()
  })
})

describe('buildFunctionUrl', () => {
  it('arma la URL de la edge function sin credenciales', () => {
    expect(buildFunctionUrl('abc123')).toBe('https://abc123.supabase.co/functions/v1/mateajedrez-sitemap')
  })
})

describe('shouldRunSitemap', () => {
  it('corre cuando el slug es mate-ajedrez', () => {
    expect(shouldRunSitemap('mate-ajedrez')).toBe(true)
  })
  it('no corre con otro slug (ej. la-boutique)', () => {
    expect(shouldRunSitemap('la-boutique')).toBe(false)
  })
  it('no corre en un modo distinto de production aunque el slug herede mate-ajedrez de .env (ej. laboutique)', () => {
    expect(shouldRunSitemap('mate-ajedrez', 'laboutique')).toBe(false)
  })
  it('no corre si el slug falta o está vacío', () => {
    expect(shouldRunSitemap(undefined)).toBe(false)
    expect(shouldRunSitemap('')).toBe(false)
  })
})

describe('resolveProjectRef', () => {
  it('prefiere el ref de VITE_SUPABASE_URL sobre el linkeado por la CLI', () => {
    const linked = vi.fn(() => 'other')
    expect(resolveProjectRef('https://abc123.supabase.co', linked)).toBe('abc123')
    expect(linked).not.toHaveBeenCalled()
  })
  it('usa el ref linkeado solo cuando VITE_SUPABASE_URL falta', () => {
    expect(resolveProjectRef(undefined, () => 'linked')).toBe('linked')
    expect(resolveProjectRef('', () => 'linked')).toBe('linked')
  })
  it('no cae al ref linkeado si VITE_SUPABASE_URL existe pero no es supabase.co', () => {
    const linked = vi.fn(() => 'linked')
    expect(resolveProjectRef('http://127.0.0.1:54321', linked)).toBeNull()
    expect(linked).not.toHaveBeenCalled()
  })
  it('retorna null si falta la URL y no hay ref linkeado', () => {
    expect(resolveProjectRef(undefined, () => null)).toBeNull()
  })
})

describe('fetchAndWriteSitemap', () => {
  const url = 'https://abc123.supabase.co/functions/v1/mateajedrez-sitemap'
  const xml = '<urlset><url><loc>a</loc></url><url><loc>b</loc></url></urlset>'
  function setup(fetchImpl: SitemapDeps['fetch'], writeImpl?: SitemapDeps['writeFile']) {
    const deps = {
      fetch: vi.fn(fetchImpl),
      writeFile: vi.fn(writeImpl ?? (() => {})),
      warn: vi.fn(),
      info: vi.fn(),
    }
    return deps
  }

  it('escribe el archivo y loguea la cantidad de URLs con 200 y <urlset', async () => {
    const deps = setup(async () => ({ ok: true, status: 200, text: async () => xml }))
    await fetchAndWriteSitemap(url, deps)
    expect(deps.writeFile).toHaveBeenCalledWith(xml)
    expect(deps.info).toHaveBeenCalledWith('sitemap.xml written (2 URLs)')
    expect(deps.warn).not.toHaveBeenCalled()
  })
  it('avisa y no escribe con respuesta no 200 (ej. 404 función sin deployar)', async () => {
    const deps = setup(async () => ({ ok: false, status: 404, text: async () => 'nope' }))
    await fetchAndWriteSitemap(url, deps)
    expect(deps.warn).toHaveBeenCalledWith(expect.stringContaining('responded 404'))
    expect(deps.writeFile).not.toHaveBeenCalled()
    expect(deps.info).not.toHaveBeenCalled()
  })
  it('avisa y no escribe si el cuerpo no tiene <urlset', async () => {
    const deps = setup(async () => ({ ok: true, status: 200, text: async () => '<html>502</html>' }))
    await fetchAndWriteSitemap(url, deps)
    expect(deps.warn).toHaveBeenCalledWith(expect.stringContaining('without <urlset>'))
    expect(deps.writeFile).not.toHaveBeenCalled()
  })
  it('avisa y no escribe si fetch rechaza', async () => {
    const deps = setup(async () => {
      throw new Error('network down')
    })
    await fetchAndWriteSitemap(url, deps)
    expect(deps.warn).toHaveBeenCalledWith(expect.stringContaining('network down'))
    expect(deps.writeFile).not.toHaveBeenCalled()
  })
  it('avisa y no escribe si el fetch se aborta por timeout', async () => {
    const deps = setup(
      (_u, init) =>
        new Promise((_res, rej) => {
          init.signal.addEventListener('abort', () => rej(new Error('aborted')))
        }),
    )
    await fetchAndWriteSitemap(url, { ...deps, timeoutMs: 5 })
    expect(deps.warn).toHaveBeenCalledWith(expect.stringContaining('aborted'))
    expect(deps.writeFile).not.toHaveBeenCalled()
  })
  it('avisa y nunca lanza si writeFile falla', async () => {
    const deps = setup(
      async () => ({ ok: true, status: 200, text: async () => xml }),
      () => {
        throw new Error('EACCES')
      },
    )
    await expect(fetchAndWriteSitemap(url, deps)).resolves.toBeUndefined()
    expect(deps.warn).toHaveBeenCalledWith(expect.stringContaining('EACCES'))
    expect(deps.info).not.toHaveBeenCalled()
  })
})
