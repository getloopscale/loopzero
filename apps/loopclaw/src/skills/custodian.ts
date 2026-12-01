import { createCustodianSkillSet, defineCustodianPlaybook, type CustodianPlaybook } from 'loopzero-agents/custodian'
import type { InlineSkill } from 'loopzero-sdk'

/**
 * The system agent: the owner's `/control` agent, the one holding the control token. It is the only
 * agent the custodian playbooks are offered to.
 */
export const CONTROL_AGENT_ID = 'control'

/** Rules every playbook repeats, so each one can be read on its own. */
const GROUND_RULES =
  'Never print, paste or store a secret value: credentials go into the configuration file as secret references ' +
  '(`secretref:env:NAME`, `secretref:file:/path`, `op://vault/item/field`), and to check one is set use `[ -n "$NAME" ] && echo set`. ' +
  'Change settings in the configuration file (`~/.config/loopclaw/loopclaw.env`, or the file `LOOPCLAW_CONFIG` names), never in code. ' +
  'Do not claim success without the Prove step; when it cannot run, say exactly what blocked it.'

const body = (...sections: Array<[string, readonly string[]]>): string =>
  [GROUND_RULES, ...sections.map(([heading, lines]) => `## ${heading}\n\n${lines.join('\n')}`)].join('\n\n')

/**
 * LoopClaw's operational playbooks (OC-155), inline so they travel inside the single executable
 * (`build:sea`). Each follows the five sections `loopzero-agents/custodian` checks, and names only
 * `loopclaw` commands and variables that exist.
 */
const PLAYBOOKS: readonly CustodianPlaybook[] = [
  {
    name: 'diagnose-gateway',
    description: 'Diagnose the instance read-only: configuration, service, channels, model key, logs and port.',
    version: '1.0.0',
    body: body(
      [
        'Gather',
        [
          '- `loopclaw doctor` checks the configuration offline and exits 3 on a failed check; it prints no value. Do not add `--fix` here.',
          '- `loopclaw status` reports the instance, its model and channels, and whether the service runs (exit 3 when it does not).',
          '- `loopclaw health` and `loopclaw logs --lines 200` read the running instance and its last log lines, secrets masked.',
          '- `loopclaw channels` lists each chat platform as configured, or names the variables it still needs.',
          '- `loopclaw security audit` reports risky configuration (exit 3 while findings remain). Do not add `--fix` here.',
          '- `loopclaw daemon status` exits 0 when the service runs.',
        ],
      ],
      ['Mutate', ['Nothing. This playbook is read-only: no configuration write, no restart, no `--fix`.']],
      [
        'Repair',
        [
          'Turn each finding into the next step and name the playbook that does it: `configure-channel`, `add-model-provider`, `rotate-credential`, `restore-backup` or `upgrade-loopclaw`.',
          'Recommend `loopclaw doctor --fix` (file modes, a missing state directory) only as a separate step the owner approves.',
          'When the cause is not clear, `loopclaw triage` writes a sanitized diagnostics archive the owner can hand on.',
        ],
      ],
      ['Prove', ['Rerun the smallest check that shows the condition (`loopclaw status`, `loopclaw channels` or `loopclaw doctor`) and quote its exit code and the lines that matter.']],
      ['Report', ['The findings in causal order with the evidence for each, one recommended next playbook or owner action, and an explicit statement that nothing was changed. Name this playbook (diagnose-gateway) in the answer.']],
    ),
  },
  {
    name: 'add-model-provider',
    description: 'Add an OpenAI-compatible model provider and prove one live inference on it.',
    version: '1.0.0',
    body: body(
      [
        'Gather',
        [
          '- `loopclaw status` shows the current model. Read `LOOPCLAW_MODEL`, `LOOPCLAW_MODEL_FALLBACK` and `LOOPCLAW_PROVIDERS` in the configuration file.',
          '- `loopclaw infer model list` and `loopclaw infer list` show what is available now.',
          '- Ask the owner for the provider name, its Chat Completions base URL and the variable that will hold its key.',
        ],
      ],
      [
        'Mutate',
        [
          'Append `{"name":"<provider>","baseUrl":"<url>","keyEnv":"<PROVIDER>_API_KEY"}` to the JSON array in `LOOPCLAW_PROVIDERS`, keeping the entries already there.',
          'Set `<PROVIDER>_API_KEY` to a secret reference, never the key itself; the owner stages the key in a 0600 file or a password manager.',
          'Change `LOOPCLAW_MODEL` to `<provider>/<model>` only when the owner asked to switch the default.',
        ],
      ],
      ['Repair', ['Run `loopclaw doctor`; it names the variable a refused value came from. Fix that value and run it again. Then `loopclaw daemon restart` so the running instance reads the change.']],
      ['Prove', ['`loopclaw infer model run --model <provider>/<model> --prompt "Reply with exactly: PROVIDER-OK"` prints one JSON object and exits 0; the text must contain PROVIDER-OK. Then `loopclaw status` shows the model the instance runs.']],
      ['Report', ['The provider and model added, the variable holding the key (never its value), the Prove output, and whether the default model changed.']],
    ),
  },
  {
    name: 'configure-channel',
    description: 'Connect a chat platform with its credentials, who may talk to it and its routing, and prove a reply.',
    version: '1.0.0',
    body: body(
      [
        'Gather',
        [
          '- `loopclaw channels` names, for each platform, the variables it still needs.',
          '- Read `LOOPCLAW_OWNERS`, `LOOPCLAW_DM_POLICY`, `LOOPCLAW_ALLOWLIST` and `LOOPCLAW_ROUTES` in the configuration file.',
        ],
      ],
      [
        'Mutate',
        [
          'Confirm the account and the access change with the owner before writing.',
          'Set each credential variable `loopclaw channels` named (for Telegram, `LOOPCLAW_TELEGRAM_TOKEN`) to a secret reference.',
          'Add the owner as `platform:senderId` to `LOOPCLAW_OWNERS`, keeping the entries already there. Keep `LOOPCLAW_DM_POLICY` and `LOOPCLAW_ALLOWLIST` as they are unless the owner asked to change them; never widen access to make a check pass.',
          'Add a `LOOPCLAW_ROUTES` entry only when this platform needs its own agent (see `create-agent`).',
          'For WhatsApp Web, run `loopclaw whatsapp login` and let the owner scan the code.',
        ],
      ],
      ['Repair', ['`loopclaw doctor`, then `loopclaw daemon restart`, then `loopclaw channels` again: the platform must read configured.']],
      ['Prove', ['Ask the owner to send a direct message to the bot and watch `loopclaw logs --follow` for that turn; the owner confirms the reply arrived. Stop following once seen and keep unrelated log lines private.']],
      ['Report', ['The platform connected, the variables set (names only), the access settings before and after, and the Prove result or the exact blocker.']],
    ),
  },
  {
    name: 'cloud-image-bake',
    description: 'Bake an instance into a cloud machine image with no secret inside, and prove a machine started from it.',
    version: '1.0.0',
    body: body(
      [
        'Gather',
        [
          '- `loopclaw status` and `loopclaw storage list` show the instance and the named backup locations.',
          '- Write down the image the new one replaces; it is kept until the Prove step passes.',
        ],
      ],
      [
        'Mutate',
        [
          'Take a backup the image will restore: `loopclaw backup <dir>` with the instance stopped, or `loopclaw backup <dir> --live` while it runs (or `loopclaw backup --to <name>` for a named location).',
          'Install loopclaw in the image and leave the configuration file out of it. Keys reach the machine through its environment or a secret store at launch, never inside the image.',
          'On first boot the machine runs `loopclaw restore <dir>` (or `loopclaw restore --from <name>`) into its empty state and workspace directories, then `loopclaw daemon install`.',
        ],
      ],
      ['Repair', ['On the new machine, `loopclaw doctor` and `loopclaw security audit`; a finding is fixed in the launch environment, not by editing the image.']],
      ['Prove', ['Start one machine from the image and run `loopclaw status` (exit 0) and `loopclaw channels` on it, then one message through a configured channel. Only after that may the owner retire the old image, and never without the owner saying so.']],
      ['Report', ['The image id, the backup it carries, the Prove output, and which old image is safe to retire.']],
    ),
  },
  {
    name: 'rotate-credential',
    description: 'Replace one key or token at its store and prove the part of the instance that uses it still works.',
    version: '1.0.0',
    body: body(
      [
        'Gather',
        [
          '- Find which variable holds the credential (a model key, a channel token, `LOOPCLAW_CONTROL_TOKEN`, `LOOPCLAW_WEBCHAT_TOKEN`) and whether its value is a secret reference and of which store.',
          '- `loopclaw status` and `loopclaw channels` record the state before the change.',
        ],
      ],
      [
        'Mutate',
        [
          'The owner issues the new credential at its provider and writes it into the store the reference points at (the 0600 file, the password manager entry). The configuration line itself does not change when it holds a reference.',
          'If the variable still holds the value itself, replace it with a secret reference now.',
          'Revoke the old credential at the provider only after the Prove step passes.',
        ],
      ],
      ['Repair', ['`loopclaw doctor`, then `loopclaw daemon restart`: references are resolved once at start.']],
      [
        'Prove',
        [
          'Exercise the consumer: a model key with `loopclaw infer model run --prompt "Reply with exactly: ROTATED-OK"`; a channel token with `loopclaw channels` and one owner message seen in `loopclaw logs --follow`; the control token with `loopclaw status` from a client that holds the new one.',
        ],
      ],
      ['Report', ['The variable rotated (never the value), the store it lives in, the Prove output, and whether the old credential has been revoked yet.']],
    ),
  },
  {
    name: 'restore-backup',
    description: 'Restore a verified backup into an empty instance and prove it answers with its old state.',
    version: '1.0.0',
    body: body(
      [
        'Gather',
        [
          '- `loopclaw storage list` and `loopclaw storage test <name>` for a named location; otherwise the backup directory the owner names.',
          '- `loopclaw daemon status`: a restore needs the instance stopped.',
          '- The state and workspace directories the restore writes into must be empty; if they are not, stop and ask the owner where the current data goes. Never delete it yourself.',
        ],
      ],
      [
        'Mutate',
        [
          'Stop the service with the owner\'s agreement, then `loopclaw restore <dir>` or `loopclaw restore --from <name>`. The command verifies the manifest and every hash before it copies anything.',
          'With `LOOPCLAW_BACKUP_TARGET` set, `loopclaw restore <absent dir>` downloads first and then verifies.',
        ],
      ],
      ['Repair', ['`loopclaw doctor` and `loopclaw security audit` on the restored instance, then `loopclaw daemon restart`.']],
      ['Prove', ['`loopclaw status` exits 0, `loopclaw sessions list` shows the conversations the backup held, and one message through a channel gets a reply.']],
      ['Report', ['Which backup was restored and from where, what the verification said, the Prove output, and where any data that was set aside now lives.']],
    ),
  },
  {
    name: 'upgrade-loopclaw',
    description: 'Upgrade the checkout on its channel with a backup taken first, and prove the new build serves a turn.',
    version: '1.0.0',
    body: body(
      [
        'Gather',
        [
          '- `loopclaw --version`, `loopclaw status` and `loopclaw daemon status` record what runs now.',
          '- The channel: `LOOPCLAW_UPDATE_CHANNEL`, `stable` when unset.',
        ],
      ],
      [
        'Mutate',
        [
          'Take a backup first: `loopclaw backup <dir> --live` (or `--to <name>`).',
          'Run `loopclaw update` (or `loopclaw update --channel dev` when the owner asked for it). It refuses a checkout with local changes or commits the channel lacks; report that refusal, do not work around it.',
        ],
      ],
      ['Repair', ['`loopclaw doctor` and `loopclaw security audit`. A failed install or restart is finished by running `loopclaw update` again.']],
      ['Prove', ['`loopclaw --version` shows the new version, `loopclaw health` answers, and one message through a channel gets a reply. If it does not, `restore-backup` from the backup taken above is the way back.']],
      ['Report', ['The versions before and after, the backup location, and the Prove output.']],
    ),
  },
  {
    name: 'manage-plugin',
    description: 'Install a plugin folder the owner approved and prove the agent loads it.',
    version: '1.0.0',
    body: body(
      [
        'Gather',
        [
          '- `LOOPCLAW_PLUGIN_WORKSPACE` must name the workspace whose `.loopzero/plugins` the agent loads.',
          '- Read the plugin\'s `PLUGIN.md` and tell the owner what it adds; installing it also trusts it.',
        ],
      ],
      ['Mutate', ['With the owner\'s yes, `loopclaw plugins install <dir>`; it copies the folder and its entry into the plugin workspace.']],
      ['Repair', ['`loopclaw doctor`, then `loopclaw daemon restart` so new sessions load it.']],
      ['Prove', ['In a new session, ask for something only the plugin does and quote the answer; `loopclaw logs --lines 100` shows the plugin loaded or the reason it did not.']],
      ['Report', ['The plugin name and version installed, where it lives, and the Prove output.']],
    ),
  },
  {
    name: 'create-agent',
    description: 'Add a second agent with its own workspace, route a platform or a sender to it, and prove one turn.',
    version: '1.0.0',
    body: body(
      [
        'Gather',
        [
          '- Read `LOOPCLAW_AGENTS` and `LOOPCLAW_ROUTES` in the configuration file.',
          '- `loopclaw claws list` shows the packaged agents already installed.',
        ],
      ],
      [
        'Mutate',
        [
          'Either install a packaged agent with `loopclaw claws add <dir>`, or add `<id>=<absolute workspace>` to `LOOPCLAW_AGENTS` (the id is letters, digits and `_`, and not the main agent).',
          'Bind it in `LOOPCLAW_ROUTES` as `<platform>=<id>` or `<platform>:<peer>=<id>`, keeping the existing routes.',
        ],
      ],
      ['Repair', ['`loopclaw doctor` names a refused entry; then `loopclaw daemon restart`.']],
      ['Prove', ['A message from the routed platform or sender gets a reply in the new agent\'s persona, and `loopclaw sessions list` shows that session.']],
      ['Report', ['The agent id, its workspace, the route added, and the Prove output.']],
    ),
  },
  {
    name: 'configure-search',
    description: 'Configure the web search provider the agents use and prove one live search.',
    version: '1.0.0',
    body: body(
      ['Gather', ['- Read `LOOPCLAW_SEARCH`, `BRAVE_API_KEY`, `TAVILY_API_KEY`, `LOOPZERO_SEARCH_API_URL` and `LOOPZERO_SEARCH_API_KEY` (set or not, never the value).']],
      [
        'Mutate',
        [
          'Pick one with the owner: `LOOPCLAW_SEARCH=searxng:<url>` for the owner\'s own SearXNG (no key, `format=json` enabled there), `LOOPCLAW_SEARCH=tavily` with `TAVILY_API_KEY`, or `BRAVE_API_KEY`. Keys are secret references.',
        ],
      ],
      ['Repair', ['`loopclaw doctor`, then `loopclaw daemon restart`.']],
      ['Prove', ['`loopclaw infer web search --query "LoopZero framework" --limit 3` prints one JSON object with results and exits 0.']],
      ['Report', ['The provider configured, the variables set (names only), and the Prove output.']],
    ),
  },
  {
    name: 'incident-response',
    description: 'Collect redacted evidence of a suspected compromise, contain it, and prove access is closed.',
    version: '1.0.0',
    body: body(
      [
        'Gather',
        [
          '- `loopclaw triage --out <dir>` writes a sanitized diagnostics archive; `loopclaw audit` lists each command the agent ran and who approved it.',
          '- `loopclaw browsers list`, `loopclaw devices pending`, `loopclaw mcp-relay list` and `loopclaw security audit` show who holds access now.',
          '- `loopclaw logs --lines 500` around the time the owner reports; keep the lines that matter.',
        ],
      ],
      [
        'Mutate',
        [
          'Contain only what the owner approves: `loopclaw browsers revoke <id>`, `loopclaw devices revoke <id>`, `loopclaw mcp-relay revoke <name>`, and `rotate-credential` for every credential that may have leaked.',
          'Do not delete logs, sessions or backups: they are the evidence.',
        ],
      ],
      ['Repair', ['`loopclaw security audit` and `loopclaw doctor` until no finding remains that the owner did not accept.']],
      ['Prove', ['`loopclaw browsers list` and `loopclaw mcp-relay list` no longer show what was revoked, and the rotated consumers pass their checks.']],
      ['Report', ['A timeline with evidence for each step, what was revoked and rotated, what is still open, and where the triage archive is.']],
    ),
  },
]

const skillSet = createCustodianSkillSet({
  systemAgentId: CONTROL_AGENT_ID,
  playbooks: PLAYBOOKS.map(defineCustodianPlaybook),
})

/** LoopClaw's checked custodian playbooks, in the order above. */
export function custodianPlaybooks(): readonly CustodianPlaybook[] {
  return skillSet.playbooks
}

/**
 * The custodian skills as SDK inline skills, for the system agent (`/control`) only (OC-137,
 * OC-155). A chat session agent is never built with them, so a sender who reaches a channel never
 * sees them in the prompt or reads them with `skill_read`.
 */
export function custodianSkills(): InlineSkill[] {
  return skillSet.skillsFor(CONTROL_AGENT_ID)
}
