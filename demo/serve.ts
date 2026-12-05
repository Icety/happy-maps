// Builds the demo and serves dist/ under /happy-maps/, the way GitHub Pages serves it. PORT sets the port (default 4350).
import { join, normalize } from 'node:path'
import { build } from './build'

const OUT = join(import.meta.dir, '..', 'dist')
const BASE = '/happy-maps/'

await build()

const server = Bun.serve({
  port: Number(process.env.PORT ?? 4350),
  async fetch(req) {
    const { pathname } = new URL(req.url)
    if (!pathname.startsWith(BASE)) return Response.redirect(BASE, 302)
    const rel = normalize(decodeURIComponent(pathname.slice(BASE.length)) || 'index.html')
    if (rel.startsWith('..')) return new Response('Not found', { status: 404 })
    const file = Bun.file(join(OUT, rel.endsWith('/') ? `${rel}index.html` : rel))
    if (!(await file.exists())) return new Response('Not found', { status: 404 })
    return new Response(file, rel.endsWith('.owt') ? { headers: { 'content-type': 'application/octet-stream' } } : undefined)
  }
})

console.log(`demo: http://localhost:${server.port}${BASE}`)
