---
name: create-template
description: Draft a shareable Template of an agent for a person to review, either from this agent or from their description of a new one (a role, its skills, its files). Tell the person you are drafting it as you start.
---

# Create a Template

A Template is an agent package someone else can install: a directory with `agent.json`, a `SOUL.md` and the workspace files the role needs. A request to create one means preparing a private draft for review, never publishing or installing it. The person may ask to share this agent, or describe a new one to make; both are drafted the same way.

1. **Start in chat, then take the inventory.** Say "I'm drafting the Template now. I'll check what goes with it." Then run one command:

   `node ${CLAUDE_SKILL_DIR}/scripts/inventory.mjs <absolute agent workspace> --agent <this agent's id> --json`

   Keep its `draftId`, `draftPath` and `packagePath`; never reuse another request's draft. Add `--draft <draftId>` only to revise the draft this conversation started. It reports the persona files a Template may carry, the private ones that never travel (`USER.md`, `MEMORY.md`), the workspace skills and the avatar. If it warns, say what could not be checked rather than treating it as empty.

2. **Say what you are adding, in two short updates.** As you choose skills, say which and why ("I'm adding the weekly-report skill for the Monday summary."). As you choose files, say so too, or that none apply. One or two sentences each, with facts from this agent or from the person's description only: no file names, internal terms, personal details or counts.

3. **Write the proposal once.** To share this agent, use its role and working instructions already in context; read a missing instruction file only if it defines the role. If there is no single clear role, ask which one to share. For a described Template, write the role, scope and instructions from the description and leave out this agent's avatar and any skill the person did not name.

   Write for a new owner. Never copy conversations, memories, `USER.md`, private URLs, paths, accounts, credentials or personal facts. For a workspace skill the role needs, read its `SKILL.md` and write it again for a new owner as a file under `skills/<name>/SKILL.md`. Something only the new owner knows, such as their repository or time zone, is asked on first run: add a `BOOTSTRAP.md` file that asks for it.

   Write one JSON object to `draftPath`:

   ```json
   {
     "name": "research_brief",
     "description": "Turn a question and sources into a cited brief.",
     "version": "0.1.0",
     "avatar": "avatars/agent.svg",
     "scope": {
       "input": "A research question and sources.",
       "job": "Compare the evidence for each answer.",
       "output": "A short brief with links and open questions.",
       "authority": "Read the supplied sources. Ask before contacting anyone."
     },
     "soul": "Start with primary sources. Link each claim to its evidence. When sources disagree, show where and say what would settle it.\n",
     "files": []
   }
   ```

   - `name` is the new agent's id: a lowercase letter, then lowercase letters, digits and underscores. `version` is exact semver, `0.1.0` for a first draft.
   - `avatar` is the inventory's `avatar`, copied unchanged; leave it out when there is none or the Template is not based on this agent.
   - `scope` has all four fields, one or two sentences each.
   - `soul` becomes the new agent's `SOUL.md`; the scope is added to it as a section.
   - `files` holds each other workspace file as `{ "path": "...", "content": "..." }` with a relative path, such as `skills/portable-checklist/SKILL.md` (with `name` and `description` in its frontmatter), `AGENTS.md` or `BOOTSTRAP.md`.

4. **Build the package for review.** Run:

   `node ${CLAUDE_SKILL_DIR}/scripts/build-template.mjs <draftPath> --workspace <absolute agent workspace> --out <packagePath> --json`

   It refuses unsafe paths, reserved names and anything shaped like a credential, and says which field to fix. Fix the proposal and build again into a new `--out` directory. When it succeeds, tell the person where the package is and that only they can install or share it with their product's own command. Do not install it, upload it or invent a review link.
