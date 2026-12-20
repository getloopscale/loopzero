/**
 * Convention Naming E2E — validates Rails-style class name → route inference.
 * Real HTTP requests against LoopZeroApp with convention-named controllers.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import 'reflect-metadata'
import { z } from 'zod'
import { Controller, Get, Post, Put, Delete, Body, Param, HttpCode } from '../../src/index.js'
import { LoopZeroApp } from '../../src/app.js'
import { Public } from '../../src/decorators/public.js'

// Bun lacks emitDecoratorMetadata support (same as esbuild). Tests using
// decorator syntax require SWC compilation provided by vitest. Skip on Bun.
const isVitest = typeof process !== 'undefined' && !!process.env.VITEST

// ── Convention controllers (NO explicit path) ──

@Public()
@Controller()
class UsersController {
  @Get() list() {
    return [{ id: 1, name: 'Alice' }]
  }
  @Get(':id') find(@Param('id') id: string) {
    return { id: Number(id), name: 'Alice' }
  }
  @Post() create(@Body(z.object({ name: z.string() })) b: { name: string }) {
    return { id: 2, ...b }
  }
  @Put(':id') update(
    @Param('id') id: string,
    @Body(z.object({ name: z.string() })) b: { name: string },
  ) {
    return { id: Number(id), ...b }
  }
  @Delete(':id') @HttpCode(204) remove() {
    return undefined
  }
}

@Public()
@Controller()
class OrderItemsController {
  @Get() list() {
    return [{ id: 1, orderId: 1, product: 'Widget' }]
  }
}

@Public()
@Controller()
class HealthCheckController {
  @Get() check() {
    return { status: 'ok' }
  }
}

// ── Explicit override controller ──
@Public()
@Controller('api/v2/legacy')
class LegacyController {
  @Get() list() {
    return [{ legacy: true }]
  }
}

describe.skipIf(!isVitest)('Convention Naming E2E', () => {
  let app: LoopZeroApp
  let base: string

  beforeAll(async () => {
    app = await LoopZeroApp.create({
      controllers: [UsersController, OrderItemsController, HealthCheckController, LegacyController],
    })
    const h = app.getServerHandle()
    await new Promise<void>((r) => h.listen(0, r))
    base = `http://localhost:${h.address()?.port}`
  })

  afterAll(async () => {
    await app.close()
  })

  const json = async (path: string, init?: RequestInit) => {
    const res = await fetch(`${base}${path}`, init)
    return { status: res.status, body: await res.json().catch(() => null) }
  }

  // ── UsersController → /api/users ──

  it('GET /api/users → list', async () => {
    const { status, body } = await json('/api/users')
    expect(status).toBe(200)
    expect(body).toHaveLength(1)
  })

  it('GET /api/users/1 → find', async () => {
    const { status, body } = await json('/api/users/1')
    expect(status).toBe(200)
    expect((body as { name: string }).name).toBe('Alice')
  })

  // ── OrderItemsController → /api/order-items (PascalCase → kebab-case) ──

  it('GET /api/order-items → kebab-case convention', async () => {
    const { status, body } = await json('/api/order-items')
    expect(status).toBe(200)
    expect(body).toHaveLength(1)
  })

  // ── HealthCheckController → /api/health-check ──

  it('GET /api/health-check → multi-word convention', async () => {
    const { status, body } = await json('/api/health-check')
    expect(status).toBe(200)
    expect((body as { status: string }).status).toBe('ok')
  })

  // ── LegacyController → /api/v2/legacy (explicit override) ──

  it('GET /api/v2/legacy → explicit override works', async () => {
    const { status, body } = await json('/api/v2/legacy')
    expect(status).toBe(200)
    expect(body).toBeDefined()
  })

  // ── 404 on wrong paths ──

  it('GET /users (no /api prefix) → 404', async () => {
    const { status } = await json('/users')
    expect(status).toBe(404)
  })
})
