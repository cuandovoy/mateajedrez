import { defineConfig, loadEnv } from 'vite'
import react from '@vitejs/plugin-react'
import path from 'path'
import { fileURLToPath } from 'url'
import { dynamicSitemapPlugin, shouldRunSitemap } from './vite-plugins/sitemap'

const __filename = fileURLToPath(import.meta.url)
const __dirname = path.dirname(__filename)

// https://vitejs.dev/config/
export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, __dirname, '')
  return {
    plugins: [
      react(),
      ...(shouldRunSitemap(env.VITE_STORE_SLUG, mode)
        ? [dynamicSitemapPlugin({ supabaseUrl: env.VITE_SUPABASE_URL, rootDir: __dirname })]
        : []),
    ],
    resolve: {
      alias: {
        '@': path.resolve(__dirname, './src'),
      },
    },
    build: {
      outDir: 'dist',
      sourcemap: false,
      minify: 'terser',
      rollupOptions: {
        output: {
          manualChunks: {
            'vendor': ['react', 'react-dom', 'react-router-dom'],
            'supabase': ['@supabase/supabase-js'],
            'tanstack': ['@tanstack/react-query'],
          },
        },
      },
    },
    server: {
      headers: {
        'Service-Worker-Allowed': '/',
      },
    },
  }
})
