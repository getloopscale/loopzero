import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

import { type CustomTool, Skill } from 'loopzero-sdk'

/**
 * A skill the agent wrote is kept only once its example has run and passed.
 * A failing example, or one that throws, keeps nothing, and removes an earlier version the workshop
 * wrote under the same name: a new body must earn its place again.
 */
export interface SkillDraft {
  readonly name: string
  readonly description: string
  readonly instructions: string
  /** A request a person might make, answered by a model that follows the instructions. */
  readonly example: string
  /** Text the answer to the example must contain. */
  readonly expect: string
}

export interface ExampleResult {
  readonly passed: boolean
  readonly output?: string
}

/** Executes a skill's example. The app wires a real runner; tests wire a deterministic one. */
export type ExampleRunner = (draft: SkillDraft) => Promise<ExampleResult>

export type SkillState = 'inactive' | 'active'

export interface AuthoredSkill {
  readonly name: string
  readonly state: SkillState
  readonly reason?: string
}

/** Where passing skills are kept. `owns` tells a skill the workshop wrote from one installed by other means. */
export interface SkillShelf {
  readonly exists: (name: string) => boolean
  readonly owns: (name: string) => boolean
  readonly put: (draft: SkillDraft) => void
  readonly remove: (name: string) => void
}

const SKILL_NAME = /^[a-z0-9][a-z0-9-]{0,63}$/

/** The file a workshop folder carries beside `SKILL.md`: the example that earned it its place. */
const MARKER = '.workshop.json'

/**
 * A shelf over a skills directory, the one the agent's skill list is rebuilt from on every turn: a
 * skill put here is offered on the session's next turn and read by `skill_read`.
 */
export function skillShelf(skillsDir: string): SkillShelf {
  const folder = (name: string): string => join(skillsDir, name)
  return {
    exists: (name) => existsSync(folder(name)),
    owns: (name) => existsSync(join(folder(name), MARKER)),
    put(draft) {
      mkdirSync(folder(draft.name), { recursive: true })
      // A JSON string is a YAML double-quoted scalar, so a description with a colon or a quote stays one value.
      writeFileSync(
        join(folder(draft.name), 'SKILL.md'),
        `---\nname: ${draft.name}\ndescription: ${JSON.stringify(draft.description)}\n---\n${draft.instructions.trim()}\n`,
      )
      writeFileSync(
        join(folder(draft.name), MARKER),
        `${JSON.stringify({ example: draft.example, expect: draft.expect }, null, 2)}\n`,
      )
    },
    remove: (name) => {
      rmSync(folder(name), { recursive: true, force: true })
    },
  }
}

export class SkillWorkshop {
  private readonly states = new Map<string, AuthoredSkill>()

  constructor(
    private readonly runExample: ExampleRunner,
    private readonly shelf: SkillShelf,
  ) {}

  /** Runs the draft's example and keeps the skill only on a pass. */
  async author(draft: SkillDraft): Promise<AuthoredSkill> {
    // The name becomes a folder under the skills directory, so it is checked here and not left to the SDK.
    if (!SKILL_NAME.test(draft.name))
      return this.record(
        draft.name,
        'inactive',
        'invalid skill: the name must be lower-case letters, digits and hyphens',
      )
    try {
      Skill.create({
        name: draft.name,
        description: draft.description,
        instructions: draft.instructions,
      })
    } catch (error) {
      return this.record(draft.name, 'inactive', `invalid skill: ${message(error)}`)
    }
    if (this.shelf.exists(draft.name) && !this.shelf.owns(draft.name)) {
      return this.record(
        draft.name,
        'inactive',
        'a skill of that name is installed and was not written here; choose another name',
      )
    }
    const refusal = await this.refusal(draft)
    if (refusal !== undefined) {
      this.shelf.remove(draft.name)
      return this.record(draft.name, 'inactive', refusal)
    }
    this.shelf.put(draft)
    return this.record(draft.name, 'active')
  }

  status(name: string): AuthoredSkill | undefined {
    return this.states.get(name)
  }

  /** Why the draft is not kept, or undefined when its example passed. */
  private async refusal(draft: SkillDraft): Promise<string | undefined> {
    if (draft.example.trim() === '') return 'no example'
    if (draft.expect.trim() === '') return 'no expected text'
    try {
      const result = await this.runExample(draft)
      return result.passed ? undefined : (result.output ?? 'example failed')
    } catch (error) {
      return `example threw: ${message(error)}`
    }
  }

  private record(name: string, state: SkillState, reason?: string): AuthoredSkill {
    const authored: AuthoredSkill = { name, state, ...(reason === undefined ? {} : { reason }) }
    this.states.set(name, authored)
    return authored
  }
}

const message = (error: unknown): string => (error instanceof Error ? error.message : String(error))

/** How much of a failing answer the author is shown. */
const ANSWER_EXCERPT = 400

/**
 * The real runner: a model that has only the skill's instructions answers the example, and the
 * skill passes when the answer contains the expected text, compared without regard to case. `ask`
 * is one turn of a fresh agent with no history.
 */
export function modelExampleRunner(ask: (prompt: string) => Promise<string>): ExampleRunner {
  return async (draft) => {
    // Worded as plain instructions, with no mention of a skill by name: a trial agent that has a
    // skill-reading tool otherwise goes looking for a skill that is not saved yet.
    const answer = await ask(
      `Answer the request at the end by following these instructions exactly.\n\n<instructions>\n${draft.instructions.trim()}\n</instructions>\n\nRequest: ${draft.example.trim()}`,
    )
    if (answer.toLowerCase().includes(draft.expect.trim().toLowerCase())) return { passed: true }
    return {
      passed: false,
      output: `the answer to the example did not contain "${draft.expect.trim()}"; it was: ${answer.slice(0, ANSWER_EXCERPT)}`,
    }
  }
}

export const SKILL_WRITE_TOOL = 'skill_write'

const text = (input: Record<string, unknown>, key: string): string =>
  typeof input[key] === 'string' ? input[key] : ''

/**
 * The tool an owner's agent writes a skill with. `onKept` is told each skill that was kept, so the
 * operator's log names what the agent taught itself.
 */
export function skillWriteTool(
  workshop: SkillWorkshop,
  onKept: (name: string) => void = () => undefined,
): CustomTool {
  return {
    name: SKILL_WRITE_TOOL,
    description:
      'Save a reusable skill: instructions you will be offered again in later conversations. ' +
      'Give an example request and a short text its answer must contain. The example is run by a model that has only ' +
      'your instructions, and the skill is kept only if that answer contains the text.',
    inputSchema: {
      type: 'object',
      properties: {
        name: {
          type: 'string',
          description: 'Lower-case words joined by hyphens, e.g. weekly-report.',
        },
        description: { type: 'string', description: 'One sentence: when to use the skill.' },
        instructions: {
          type: 'string',
          description: 'The steps to follow, written for a reader with no other context.',
        },
        example: { type: 'string', description: 'A request that the instructions answer.' },
        expect: {
          type: 'string',
          description: 'A short text the answer to the example must contain.',
        },
      },
      required: ['name', 'description', 'instructions', 'example', 'expect'],
    },
    handler: async (input) => {
      const authored = await workshop.author({
        name: text(input, 'name'),
        description: text(input, 'description'),
        instructions: text(input, 'instructions'),
        example: text(input, 'example'),
        expect: text(input, 'expect'),
      })
      if (authored.state === 'active') {
        onKept(authored.name)
        return `Skill ${authored.name} is saved: its example passed. It is offered from the next turn on.`
      }
      return `Skill ${authored.name} was not saved: ${authored.reason ?? 'its example failed'}.`
    },
  }
}

/** What `/learn <what>` sends the model in place of the command. */
export function learnPrompt(what: string): string {
  const subject = what === '' ? 'what you did in this conversation' : what
  return `Write a skill for ${subject}, so that you can do it again in a later conversation, and save it with the ${SKILL_WRITE_TOOL} tool. If the tool says the skill was not saved, fix it and try once more. Then tell me in one or two sentences the name of the skill and whether it was saved.`
}
