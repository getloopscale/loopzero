import { deliveryText, listResearchJobs, type ResearchJob } from 'loopzero-agents/tools'

import { UsageError } from '../cli-args.js'
import { commandWorkspace, type WorkspaceCommandIo } from './knowledge-command.js'
import { researchJobsDirectory } from './research-settings.js'

const USAGE_TEXT = 'loopclaw research: expected list | show <id>'

/** One line per job: id, status, when it was asked, the question. */
function jobLine(job: ResearchJob): string {
  const delivery = job.delivery === undefined ? '' : ` (report ${job.delivery.status})`
  return `${job.id}  ${job.status.padEnd(9)}  ${new Date(job.createdAt).toISOString()}  ${job.question}${delivery}`
}

/**
 * `loopclaw research list|show <id>` (OC-122): the research jobs kept under the workspace, newest
 * first, and one job's report, its error, or where it stands. It reads the job files and never
 * runs a job, so it works whether the instance runs or not. An id prefix is enough.
 */
export function researchCommand(args: readonly string[], io: WorkspaceCommandIo): number {
  const [verb, ...rest] = args
  const jobs = listResearchJobs(researchJobsDirectory(commandWorkspace(io)))
  if (verb === 'list' && rest.length === 0) {
    for (const job of jobs) io.stdout.write(`${jobLine(job)}\n`)
    if (jobs.length === 0) io.stdout.write('no research jobs\n')
    return 0
  }
  if (verb === 'show' && rest.length === 1) {
    const prefix = rest[0] as string
    const matched = jobs.filter((job) => job.id.startsWith(prefix))
    if (matched.length !== 1) throw new UsageError(`loopclaw research: "${prefix}" matches ${String(matched.length)} jobs`)
    const job = matched[0] as ResearchJob
    if (job.status === 'completed' || job.status === 'failed') {
      io.stdout.write(`${deliveryText(job)}\n`)
      return 0
    }
    io.stdout.write(`${jobLine(job)}\n`)
    for (const step of job.progress) io.stdout.write(`  ${new Date(step.at).toISOString()}  ${step.event.type}\n`)
    return 0
  }
  throw new UsageError(USAGE_TEXT)
}
