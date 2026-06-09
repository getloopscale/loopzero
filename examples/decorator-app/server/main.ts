/**
 * server/main.ts — Application bootstrap (Spring Boot style)
 *
 * NestJS:     const app = await NestFactory.create(AppModule); app.listen(3000)
 * Spring:     SpringApplication.run(AppClass.class)
 * LoopZero:    const app = await LoopZeroApp.create(AppModule); app.listen(3000)
 *
 * That's it. No manual Container, no createDecoratorServer, no wiring.
 */
import 'reflect-metadata'
import { LoopZeroApp, Module } from '@getloopscale/loopzero-http-decorators'

import { TasksController } from './controllers/tasks.controller.js'
import { HealthController } from './controllers/health.controller.js'
import { TaskService } from './services/task.service.js'

@Module({
  controllers: [TasksController, HealthController],
  providers: [TaskService],
})
class AppModule {}

async function bootstrap() {
  const app = await LoopZeroApp.create(AppModule)
  await app.listen(3000)
}

bootstrap()
