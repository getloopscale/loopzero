/**
 * The command a coding agent opens its pull request with, from the branch of its job:
 *
 *   open-pull-request "<title>" "<description>"
 *
 * It is copied into the container by itself, so it imports nothing but Node.
 */
import { execFileSync } from 'node:child_process'

// eslint-disable-next-line sonarjs/no-os-command-from-path -- the image decides where git is.
const git = (...args: string[]) => execFileSync('git', args, { encoding: 'utf8' }).trim()

const [title = '', body = ''] = process.argv.slice(2)
if (title === '') {
  console.error('usage: open-pull-request "<title>" "<description>"')
  process.exit(1)
}
const repository = new URL(git('remote', 'get-url', 'origin')).pathname.replace(/^\/|\.git$/g, '')
const answer = await fetch(`https://api.github.com/repos/${repository}/pulls`, {
  method: 'POST',
  headers: {
    accept: 'application/vnd.github+json',
    authorization: `Bearer ${process.env.GITHUB_BEARER ?? ''}`,
    'user-agent': 'loopzero',
  },
  body: JSON.stringify({
    title,
    body,
    head: git('branch', '--show-current'),
    base: git('rev-parse', '--abbrev-ref', 'origin/HEAD').replace(/^origin\//, ''),
  }),
})
const text = await answer.text()
if (!answer.ok) {
  console.error(`GitHub answered ${String(answer.status)}: ${text}`)
  process.exit(1)
}
process.stdout.write(`${(JSON.parse(text) as { html_url: string }).html_url}\n`)
