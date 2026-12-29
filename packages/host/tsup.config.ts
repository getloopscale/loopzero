import { defineConfig } from 'tsup'

// The declaration build bundles all entries in one worker and peaked at 4.6 GB with 37 entries on
// 2026-12-03, past Node's default heap. package.json's build script runs tsup with a 6 GB heap so the
// result does not depend on the machine's memory. Splitting the entries into two builds would
// duplicate shared classes with private fields and make their types incompatible across entries.
export default defineConfig({
  entry: {
    index: 'src/index.ts',
    'app-host/index': 'src/app-host/index.ts',
    'backup/index': 'src/backup/index.ts',
    'browser/index': 'src/browser/index.ts',
    'browser-approvals/index': 'src/browser-approvals/index.ts',
    'browser-access/index': 'src/browser-access/index.ts',
    'channel-assistant/index': 'src/channel-assistant/index.ts',
    'channel-accounts/index': 'src/channel-accounts/index.ts',
    'channel-access/index': 'src/channel-access/index.ts',
    'chat-commands/index': 'src/chat-commands/index.ts',
    'sessions/index': 'src/sessions/index.ts',
    'browser/proxy-entry': 'src/browser/proxy-entry.ts',
    'discovery/index': 'src/discovery/index.ts',
    'discovery-bonjour/index': 'src/discovery-bonjour/index.ts',
    'instance-config/index': 'src/instance-config/index.ts',
    'web-chat/index': 'src/web-chat/index.ts',
    'talk/index': 'src/talk/index.ts',
    'talk-capture/index': 'src/talk-capture/index.ts',
    'talk-wake/index': 'src/talk-wake/index.ts',
    'talk/wake-cli': 'src/talk/wake-cli-entry.ts',
    'portals/index': 'src/portals/index.ts',
    'models/index': 'src/models/index.ts',
    'model-connection/index': 'src/model-connection/index.ts',
    'infer/index': 'src/infer/index.ts',
    'synthetic-channel/index': 'src/synthetic-channel/index.ts',
    'qa-lab/index': 'src/qa-lab/index.ts',
    'workspace-uri/index': 'src/workspace-uri/index.ts',
    'admin-rpc/index': 'src/admin-rpc/index.ts',
    'operator-console/index': 'src/operator-console/index.ts',
    'geolocation/index': 'src/geolocation/index.ts',
    'visitor-access/index': 'src/visitor-access/index.ts',
    'session-share/index': 'src/session-share/index.ts',
    'team-reports/index': 'src/team-reports/index.ts',
    'reply-output/index': 'src/reply-output/index.ts',
    'event-bridge/index': 'src/event-bridge/index.ts',
    'remote-access/index': 'src/remote-access/index.ts',
    'web-push/index': 'src/web-push/index.ts',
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
