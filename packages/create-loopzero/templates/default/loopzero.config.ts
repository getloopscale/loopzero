import { defineConfig } from 'loopzero'
import { httpDecoratorsPlugin } from '@getloopscale/loopzero-http/loopzero-plugin'

export default defineConfig({
  port: 3000,
  plugins: [
    httpDecoratorsPlugin({
      controllersGlob: 'server/controllers/**/*.controller.ts',
    }),
  ],
})
