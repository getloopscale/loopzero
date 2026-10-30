# LoopZero Conventions

## Imports

- Use `loopzero/server/define` for `route()`, `action()`, `websocket()`, `tool()`
- Use `loopzero/client` for loopZeroFetch, createAppClient
- Use `loopzero/server/auth` for session/auth APIs
- NEVER import from `loopzero/dist/...` or `loopzero/src/...`
- NEVER import internal modules: `loopzero/core`, `loopzero/vite-plugin`, `loopzero/adapters/*`

## Validation

- Zod is the single source of truth for types and validation
- Define schema ONCE with `z.object(...)`, derive types with `z.infer<>`
- NEVER duplicate a Zod schema as a manual TypeScript interface
- NEVER parse request body manually — use `.body(z.object({ … }))` on the `route()` chain

## Routes

- File at `server/routes/tasks/[id].ts` maps to `/api/tasks/:id`
- Export HTTP method handlers: `export const GET = route().policy('public').handler(…).build()`
- Every method declares `policy` — who may call it. `'public'` is a valid answer and an explicit one;
  omitting it fails the build with the file named
- Use `params: z.object({...})` for URL params, `body:` for request body
- Use `status: 201` for creation responses, not manual `res.status()`

## Types

- No `any` in production code
- No `@ts-ignore` or `@ts-expect-error`
- No `as` type assertions — use Zod schemas or type guards

## Database

- Schema lives in `src/server/db/schema.ts` (Drizzle ORM; paths follow `serverDir` in `loopzero.config.ts`)
- Connection in `src/server/db/index.ts`
- Seeds in `src/server/db/seed.ts` (`npx loopzero db seed`)
- `npx loopzero db push` for dev; `npx loopzero db generate` + `npx loopzero db migrate` for prod migrations
