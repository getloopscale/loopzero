import { defineConfig } from 'tsup'

export default defineConfig({
  entry: {
    index: 'src/index.ts',
    'app-host/index': 'src/app-host/index.ts',
    'backup/index': 'src/backup/index.ts',
    'browser/index': 'src/browser/index.ts',
    'browser-access/index': 'src/browser-access/index.ts',
    'channel-assistant/index': 'src/channel-assistant/index.ts',
    'chat-commands/index': 'src/chat-commands/index.ts',
    'sessions/index': 'src/sessions/index.ts',
    'browser/proxy-entry': 'src/browser/proxy-entry.ts',
    'discovery/index': 'src/discovery/index.ts',
    'discovery-bonjour/index': 'src/discovery-bonjour/index.ts',
    'instance-config/index': 'src/instance-config/index.ts',
    'web-chat/index': 'src/web-chat/index.ts',
    service: 'src/service-entry.ts',
  },
  format: ['esm'],
  dts: true,
  sourcemap: true,
  // loopzero#154 — keep the mapping, drop the embedded sources.
  esbuildOptions(options) {
    options.sourcesContent = false
  },
  clean: true,
})
