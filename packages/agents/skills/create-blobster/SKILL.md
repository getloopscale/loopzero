---
name: create-blobster
description: Design, render and preview a custom Blobster (a small lobster mascot) as the avatar or icon of an agent, and apply it only when asked.
---

# Create a Blobster

Use this skill when the person asks for a Blobster avatar or icon, or to change one. You never write `<svg>` markup by hand: you write a design file, and the renderer at `${CLAUDE_SKILL_DIR}/scripts/render-blobster.mjs` checks it and draws the fixed lobster around it. Designing or previewing a Blobster is not permission to change the agent's saved identity; apply it only when the person asks.

1. **Choose a concept that reads at 24 pixels.** Take the agent's role and tone from `IDENTITY.md` or `SOUL.md` when they exist, and pick one or two bold cues: one outfit shape in a color that contrasts with the shell, and at most one held or worn prop. Ask one focused question only when the direction is truly unclear. Done when the palette (`shell`, `claw`, `glint`), the outfit and the prop are clear.

2. **Write the design JSON.** Follow `${CLAUDE_SKILL_DIR}/references/design-guide.md`, which is the whole specification: coordinates, the five layers and their paint order, and the elements and attributes the renderer accepts. Write it to a scratch path such as `avatars/candidates/<id>.json`, so a failed attempt never overwrites an avatar in use.

3. **Render the candidate.** Run:

   `node ${CLAUDE_SKILL_DIR}/scripts/render-blobster.mjs <design.json> --out <candidate.svg> --json`

   Exit code 0 means the design is valid, and the same design always renders to the same bytes. A non-zero exit prints which field, element or attribute is wrong: fix the design and render again. Never edit the SVG output to get around the renderer.

   To look at it, render a PNG as well with `--out <candidate.png>`. That needs `rsvg-convert` or ImageMagick's `magick` on the machine; when neither is there the command says so. Read the PNG with your image tool and check that the eyes are clear, props stay inside the frame and the outfit contrasts with the shell. If you cannot look at an image in this session, say so plainly instead of claiming it looks right.

4. **Show it, and apply it only on request.** Show the result through the conversation's attachment path with its name and one-sentence description. When the person asks to use it, save the approved SVG under the agent's workspace as `avatars/<id>.svg`, and set the `Avatar:` line of `IDENTITY.md` to that path when the workspace keeps one. Done when the person can see the finished Blobster and any file they asked you to change is written.
