import { type InlineSkill, Skill } from 'loopzero-sdk'

interface SkillSpec {
  readonly name: string
  readonly description: string
  /** Programs the instructions run. The SDK offers the skill only while all of them are on PATH. */
  readonly bins?: readonly string[]
  readonly instructions: string
}

const SPECS: readonly SkillSpec[] = [
  {
    name: 'github',
    description: 'Read and act on GitHub issues, pull requests, runs and releases with the gh CLI.',
    bins: ['gh'],
    instructions: [
      'Use `gh ` for anything on GitHub. Pass `--repo owner/name` when the working directory is not that repository.',
      '- Issues: `gh issue list --state open --limit 20`, `gh issue view <n> --comments`, `gh issue create --title <t> --body-file <path>`.',
      '- Pull requests: `gh pr list`, `gh pr view <n> --comments`, `gh pr diff <n>`, `gh pr checks <n>`.',
      '- CI: `gh run list --limit 10`, `gh run view <id> --log-failed` to read only the failing steps.',
      '- Anything else: `gh api <path>` with `--jq` to cut the answer down.',
      'Add `--json <fields>` when you need to read a result, and ask for a small `--limit`.',
      'Creating, commenting, merging and closing are visible to other people: say what you are about to do and wait for a yes unless the person already asked for exactly that.',
    ].join('\n'),
  },
  {
    name: 'git-helper',
    description: 'Inspect repository state and history with git before changing anything.',
    bins: ['git'],
    instructions: [
      'Start with `git status --short` and `git log --oneline -10` so you know the branch and what is uncommitted.',
      '- What changed: `git diff` (unstaged), `git diff --staged`, `git show <commit> --stat`.',
      '- Who and when: `git log --follow -p -- <path>`, `git blame -L <from>,<to> <path>`.',
      '- Finding a change: `git log -S<text> --oneline`, `git grep -n <text>`.',
      'Never rewrite history (`reset --hard`, `rebase`, `push --force`) and never discard uncommitted work unless the person asked for that in so many words.',
    ].join('\n'),
  },
  {
    name: 'tmux',
    description: 'Run and watch long-lived terminal programs in tmux sessions that outlive a turn.',
    bins: ['tmux'],
    instructions: [
      'Use `tmux ` when a program must keep running after your command returns, or needs keystrokes.',
      '- Start: `tmux new-session -d -s <name> -x 200 -y 50 "<command>"`.',
      '- Read the screen: `tmux capture-pane -p -t <name> -S -200` (the last 200 lines).',
      '- Type: `tmux send-keys -t <name> "<text>" Enter`. Send `C-c` to interrupt.',
      '- List and stop: `tmux list-sessions`, `tmux kill-session -t <name>`.',
      'Give each session a name that says what runs in it, read the pane again after sending keys, and kill the sessions you started when the work is done.',
    ].join('\n'),
  },
  {
    name: 'weather',
    description: 'Look up the current weather and a short forecast for a place, with no API key.',
    bins: ['curl'],
    instructions: [
      'Ask wttr.in with `curl `. Put `+` where the place name has a space.',
      '- One line: `curl -s "wttr.in/<place>?format=3"`.',
      '- Now, in detail: `curl -s "wttr.in/<place>?format=%l:+%C+%t+feels+%f+wind+%w+humidity+%h"`.',
      '- Three days: `curl -s "wttr.in/<place>?format=j1"` returns JSON with a `weather` list of days.',
      'Add `&m` for metric units or `&u` for US units when the person has a preference. If the answer is empty or an error page, say the lookup failed and name the place you asked for.',
    ].join('\n'),
  },
  {
    name: 'json-data',
    description: 'Query, filter and reshape JSON files and command output with jq.',
    bins: ['jq'],
    instructions: [
      'Use `jq ` in place of reading a large JSON file whole.',
      '- Shape first: `jq "keys" <file>`, `jq "type, length" <file>`, `jq ".[0]" <file>`.',
      '- Pick fields: `jq ".items[] | {id, name}" <file>`.',
      '- Filter: `jq ".items[] | select(.status == \\"open\\")" <file>`.',
      '- Count and group: `jq "group_by(.kind) | map({kind: .[0].kind, n: length})" <file>`.',
      '- Plain text out: add `-r`. Compact, one object per line: add `-c`.',
      'Look at the shape before writing a filter, and quote the filter so the shell leaves it alone.',
    ].join('\n'),
  },
  {
    name: 'pdf-text',
    description: 'Read the text of a PDF file, whole or by page range, with pdftotext.',
    bins: ['pdftotext'],
    instructions: [
      'Turn the PDF into text with `pdftotext ` and read the text, since a PDF read as bytes is noise.',
      '- Whole file to the terminal: `pdftotext -layout <file.pdf> -`.',
      '- Pages 3 to 5 only: `pdftotext -f 3 -l 5 -layout <file.pdf> -`.',
      '- To a file, for a long document: `pdftotext -layout <file.pdf> <out.txt>`, then search the text file.',
      'An empty result means the PDF holds scanned images with no text layer: say so, because the words would need OCR.',
    ].join('\n'),
  },
  {
    name: 'media-convert',
    description: 'Convert, trim and inspect audio and video files with ffmpeg and ffprobe.',
    bins: ['ffmpeg'],
    instructions: [
      'Use `ffmpeg ` to change a media file and `ffprobe` to read what it holds. Add `-hide_banner` to both.',
      '- What is in it: `ffprobe -hide_banner <file>`.',
      '- Another format: `ffmpeg -hide_banner -i <in> <out.mp3>` (the extension picks the format).',
      '- Cut from 00:01:00 for 30 seconds without re-encoding: `ffmpeg -hide_banner -ss 00:01:00 -t 30 -i <in> -c copy <out>`.',
      '- Audio only: `ffmpeg -hide_banner -i <in> -vn -c:a libmp3lame -q:a 2 <out.mp3>`.',
      '- One frame as a picture: `ffmpeg -hide_banner -ss 00:00:05 -i <in> -frames:v 1 <out.png>`.',
      'Write to a new file and leave the original alone. ffmpeg refuses to overwrite unless given `-y`; pass it only for a file you made.',
    ].join('\n'),
  },
  {
    name: 'code-search',
    description: 'Find text and files across a directory tree quickly with ripgrep.',
    bins: ['rg'],
    instructions: [
      'Use `rg ` to search a tree. It skips what `.gitignore` names and binary files.',
      '- Lines with a word: `rg -n "<pattern>" <dir>`.',
      '- Only in some files: `rg -n "<pattern>" -g "*.ts" -g "!*.test.ts"`.',
      '- A literal string with regex characters in it: `rg -n -F "<text>"`.',
      '- Which files match, or how many times: `rg -l "<pattern>"`, `rg -c "<pattern>"`.',
      '- Lines around a match: `rg -n -C 3 "<pattern>"`.',
      '- File names only: `rg --files | rg "<part of the name>"`.',
      'Start narrow, and widen the pattern only when nothing comes back.',
    ].join('\n'),
  },
  {
    name: 'one-password',
    description: 'Hand a secret from 1Password to a command without showing it in the chat.',
    bins: ['op'],
    instructions: [
      'Use `op ` to give a command the secret it needs. The value must never reach the conversation, a file or a log.',
      '- Find the item: `op item list --format json`, then `op item get <item> --format json` shows field names (values are masked unless revealed).',
      '- Run a command with the secret in its environment: `op run --env-file <file with op:// references> -- <command>`.',
      '- A single reference inside a command: `op read "op://<vault>/<item>/<field>"` in a command substitution, never on its own.',
      'Never run `op read` or `--reveal` so that the value prints, and never paste a value into a message. If the command says you are not signed in, ask the person to sign in; do not ask them for the secret.',
    ].join('\n'),
  },
  {
    name: 'transcribe-audio',
    description: 'Turn a recording of speech into text on this machine with the whisper CLI.',
    bins: ['whisper'],
    instructions: [
      'Use `whisper ` to transcribe an audio or video file locally.',
      '- Text file next to the recording: `whisper <file> --model base --output_format txt --output_dir <dir>`.',
      '- With times, for subtitles: `--output_format srt`.',
      '- Known language, which is faster and more accurate: `--language <code>`, such as `pt` or `en`.',
      '- Speech in another language written out in English: `--task translate`.',
      'Start with the `base` model and move to `small` or `medium` only when names and numbers come out wrong, since each step up is several times slower. Read the result before quoting it: a silent stretch can come out as repeated or invented words.',
    ].join('\n'),
  },
  {
    name: 'sqlite-data',
    description: 'Inspect and query a SQLite database file from the command line with sqlite3.',
    bins: ['sqlite3'],
    instructions: [
      'Use `sqlite3 ` to read a database file. Open it read-only unless the person asked for a change.',
      '- Tables: `sqlite3 -readonly <file.db> ".tables"`.',
      '- Columns of one: `sqlite3 -readonly <file.db> ".schema <table>"`.',
      '- A query, with headers: `sqlite3 -readonly -header -column <file.db> "SELECT ... LIMIT 20;"`.',
      '- As JSON, to feed another tool: `sqlite3 -readonly -json <file.db> "SELECT ...;"`.',
      'Always put a `LIMIT` on a first look at a table. Before any `UPDATE`, `DELETE` or `DROP`, copy the file and say which rows the statement touches.',
    ].join('\n'),
  },
  {
    name: 'summarize-text',
    description: 'Summarize a long text into a short list of points that keeps names and numbers.',
    instructions: [
      'Read the whole text before writing anything. Then answer with at most five points, most important first.',
      'Keep every name, date, amount and decision exactly as written, and leave out what the text itself treats as an aside.',
      'Say plainly when the text ends without a conclusion or contradicts itself. Add nothing the text does not say, and do not give an opinion of it unless asked.',
      'When the person asks for a length ("one line", "a paragraph"), that length wins over the five points.',
    ].join('\n'),
  },
  {
    name: 'obsidian-notes',
    description:
      'Find, read and add notes in an Obsidian vault, which is a folder of Markdown files.',
    instructions: [
      'A vault is a directory of `.md` files, so work on it with the file tools. Ask where the vault is when the person has not said; a `.obsidian` folder marks its root.',
      '- Find a note: search file names first, then file contents, for the words the person used.',
      '- Links are `[[Note name]]`, and `[[Note name|shown text]]`. A link points at the file `Note name.md` anywhere in the vault. Tags are `#tag` in the text or a `tags:` list in the frontmatter.',
      '- New note: one `.md` file named after its title, in the folder where its neighbours live. Keep a YAML frontmatter only if the other notes have one, with the same keys.',
      "- Daily notes are usually named `YYYY-MM-DD.md`. Add to the end of today's note; do not rewrite it.",
      'Never rename or move a note without fixing the `[[links]]` that point at it, and never touch the `.obsidian` folder.',
    ].join('\n'),
  },
  {
    name: 'notion',
    description: 'Search, read and add pages in a Notion workspace through its HTTP API with curl.',
    bins: ['curl'],
    instructions: [
      'Call the Notion API with `curl `. The token is in the `NOTION_API_KEY` environment variable: reference it as `$NOTION_API_KEY` and never print it. Without it, say the variable is missing.',
      'Every request carries `-H "Authorization: Bearer $NOTION_API_KEY" -H "Notion-Version: 2022-06-28" -H "Content-Type: application/json"`.',
      '- Search: `curl -s -X POST https://api.notion.com/v1/search` with the headers and `-d \'{"query":"<words>","page_size":10}\'`.',
      "- A page's properties: `GET https://api.notion.com/v1/pages/<page id>`. Its content: `GET https://api.notion.com/v1/blocks/<page id>/children?page_size=100`.",
      '- Rows of a database: `POST https://api.notion.com/v1/databases/<database id>/query`.',
      '- Add a paragraph: `PATCH https://api.notion.com/v1/blocks/<page id>/children` with a `children` list of blocks.',
      'A 404 on a page that exists means the integration was not shared with it: tell the person to share the page with the integration. Pipe answers through `jq` when it is installed, and confirm before writing.',
    ].join('\n'),
  },
  {
    name: 'docker-containers',
    description: 'Inspect, run and clean up containers and images with the docker CLI.',
    bins: ['docker'],
    instructions: [
      'Use `docker ` to look at and run containers.',
      '- What is running: `docker ps --format "table {{.Names}}\\t{{.Image}}\\t{{.Status}}\\t{{.Ports}}"`. Add `-a` for stopped ones.',
      '- Why it failed: `docker logs --tail 100 <name>`, `docker inspect <name> --format "{{.State.Status}} {{.State.ExitCode}}"`.',
      '- A shell inside: `docker exec -it <name> sh`. One command: `docker exec <name> <command>`.',
      '- A throwaway run: `docker run --rm --name <name> <image> <command>`. Bind a port to this machine only with `-p 127.0.0.1:<host>:<container>`.',
      '- Space: `docker system df`.',
      "Name every container you start and remove it when done. Do not run `docker system prune`, `docker rm -f` or `docker volume rm` on things you did not create without asking: a volume can hold the only copy of someone's data.",
    ].join('\n'),
  },
  {
    name: 'image-edit',
    description: 'Resize, crop, convert and read the size of pictures with ImageMagick.',
    bins: ['magick'],
    instructions: [
      'Use `magick ` to change a picture, and write the result to a new file.',
      '- Size and format: `magick identify <file>`.',
      '- Another format: `magick <in.png> <out.jpg>`. Smaller JPEG: add `-quality 82`.',
      '- Fit inside 1600 pixels, keeping the proportions and never enlarging: `magick <in> -resize "1600x1600>" <out>`.',
      '- Crop 800 by 600 from the point 100,50: `magick <in> -crop 800x600+100+50 +repage <out>`.',
      '- Drop the camera data, such as location: `magick <in> -strip <out>`.',
      '- Turn the way the camera held it: `magick <in> -auto-orient <out>`.',
      'Check the result with `magick identify` before saying it is done, and keep the original.',
    ].join('\n'),
  },
]

/**
 * Skills for a personal assistant: sixteen procedures for the command-line programs an assistant is
 * most often asked to drive (GitHub, git, tmux, weather, JSON, PDF, media, search, 1Password,
 * transcription, SQLite, Obsidian, Notion, Docker, pictures) and for summarizing.
 *
 * They are inline, so they travel inside a bundle with no `SKILL.md` files to ship. Each is gated on
 * the program its instructions run: the SDK offers one only while that program is on `PATH`. Pass
 * them as `skills.inline` to `Agent.create`; a skill folder of the same name should win, which is
 * the caller's merge to make.
 *
 * @example
 * ```ts
 * const agent = await Agent.create({ model, skills: { inline: assistantSkills() } })
 * ```
 */
export function assistantSkills(): InlineSkill[] {
  return SPECS.map(({ name, description, instructions, bins }) => ({
    ...Skill.create({ name, description, instructions }),
    ...(bins === undefined ? {} : { requiresBins: [...bins] }),
  }))
}
