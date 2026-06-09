import { Controller, Get } from '@getloopscale/loopzero-http-decorators'

/**
 * HealthController — simple health check endpoint.
 */
@Controller('health')
export class HealthController {
  @Get()
  check() {
    return {
      status: 'ok',
      uptime: process.uptime(),
      app: 'LoopZero Decorator App',
      version: '1.0.0',
      framework: {
        name: 'LoopZero',
        decorators: '@getloopscale/loopzero-http-decorators v0.1.0',
        di: '@getloopscale/loopzero-di v0.1.0',
      },
    }
  }
}
