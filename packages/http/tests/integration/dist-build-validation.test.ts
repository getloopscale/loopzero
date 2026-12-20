import 'reflect-metadata'
import { describe, it, expect } from 'vitest'
import { resolve } from 'node:path'
import { z } from 'zod'
import http from 'node:http'
import { Public } from '../../src/decorators/public.js'

// Bun lacks emitDecoratorMetadata support (same as esbuild). Tests using
// decorator syntax require SWC compilation provided by vitest. Skip on Bun.
const isVitest = typeof process !== 'undefined' && !!process.env.VITEST

const PKG_ROOT = resolve(__dirname, '../..')
const DIST = resolve(PKG_ROOT, 'dist')

describe.skipIf(!isVitest)('dist build validation', () => {
  // dist/ is built once by tests/global-setup.ts.

  describe('dist runtime — decorators + HTTP roundtrip', () => {
    it('should create a controller from dist decorators and serve HTTP', async () => {
      const { Controller, Get, Post, Body, Param, walkControllerMetadata } = await import(
        resolve(DIST, 'index.js')
      )
      const { httpDecoratorsPlugin } = await import(resolve(DIST, 'loopzero-plugin.js'))

      const schema = z.object({ title: z.string().min(1) })

      @Public()
      @Controller('items')
      class ItemCtrl {
        @Get()
        list() {
          return [{ id: 1, title: 'from-dist' }]
        }

        @Post()
        create(@Body(schema) body: z.infer<typeof schema>) {
          return { id: 2, ...body }
        }

        @Get(':id')
        find(@Param('id') id: string) {
          return { id }
        }
      }

      // Verify metadata walks correctly
      const routes = walkControllerMetadata(ItemCtrl)
      expect(routes.length).toBe(3)
      expect(routes.find((r: { verb: string }) => r.verb === 'POST')?.bodySchema).toBeDefined()

      // HTTP roundtrip via plugin
      const plugin = httpDecoratorsPlugin({ controllers: [ItemCtrl] })
      const hooks: Function[] = []
      plugin.register({
        addHook(_: string, fn: Function) {
          hooks.push(fn)
        },
      })

      const server = http.createServer(async (req, res) => {
        await hooks[0]({ request: req, response: res, ctx: {} })
        if (!res.writableEnded) {
          res.writeHead(404)
          res.end('{}')
        }
      })
      await new Promise<void>((r) => server.listen(0, r))
      const port = (server.address() as { port: number }).port

      try {
        // GET
        const r1 = await fetch(`http://localhost:${port}/items`)
        expect(r1.status).toBe(200)
        const items = (await r1.json()) as { id: number; title: string }[]
        expect(items[0].title).toBe('from-dist')

        // POST valid
        const r2 = await fetch(`http://localhost:${port}/items`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ title: 'new-item' }),
        })
        expect(r2.status).toBe(201)
        expect(((await r2.json()) as { title: string }).title).toBe('new-item')

        // POST invalid (Zod validation via @Body(schema))
        const r3 = await fetch(`http://localhost:${port}/items`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ title: '' }),
        })
        expect(r3.status).toBe(422)

        // GET :id
        const r4 = await fetch(`http://localhost:${port}/items/42`)
        expect(r4.status).toBe(200)
        expect(((await r4.json()) as { id: string }).id).toBe('42')
      } finally {
        server.close()
      }
    })
  })
})
