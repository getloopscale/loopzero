// LoopClaw's place for the framework's schedule inbox: a file under the workspace's `.loopclaw/`.
import { join } from 'node:path'

export function inboxFile(workspace: string): string {
  return join(workspace, '.loopclaw', 'schedule-inbox.json')
}
