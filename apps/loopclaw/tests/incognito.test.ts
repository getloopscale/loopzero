import { existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { MessageEvent } from "loopzero-gateway";
import { describe, expect, it, vi } from "vitest";

import { isIncognito, sessionAgentOptions } from "../src/control-plane/agent-factory.js";
import { createProgressGate } from "loopzero-host/reply-output";
import { chatSessions, withIncognitoCleanup } from "../src/sessions/chat-sessions.js";

const ENV = { LOOPCLAW_MODEL: "m", OPENROUTER_API_KEY: "k", LOOPCLAW_TRANSCRIPTS: "on" };

describe("incognito sessions", () => {
  it("reads LOOPCLAW_INCOGNITO as on or off", () => {
    expect(isIncognito(ENV)).toBe(false);
    expect(isIncognito({ ...ENV, LOOPCLAW_INCOGNITO: "off" })).toBe(false);
    expect(isIncognito({ ...ENV, LOOPCLAW_INCOGNITO: "on" })).toBe(true);
    expect(() => isIncognito({ ...ENV, LOOPCLAW_INCOGNITO: "yes" })).toThrow("LOOPCLAW_INCOGNITO");
  });

  it("keeps the transcript out of the workspace and drops telemetry", () => {
    const options = sessionAgentOptions(
      { ...ENV, LOOPCLAW_INCOGNITO: "on", LOOPCLAW_OTEL: "on", OTEL_EXPORTER_OTLP_ENDPOINT: "http://localhost:4318" },
      "/ws",
    );
    expect(options.local.sessionDir.startsWith("/ws")).toBe(false);
    expect(options.local.sessionDir.startsWith(tmpdir())).toBe(true);
    expect(options).not.toHaveProperty("telemetry");
  });

  it("is unchanged without it", () => {
    expect(sessionAgentOptions(ENV, "/ws").local.sessionDir).toBe("/ws/.loopclaw");
  });

  it("removes the private directory when the agent is disposed", async () => {
    const dir = mkdtempSync(join(tmpdir(), "loopclaw-incognito-"));
    let disposed = false;
    const agent = withIncognitoCleanup(
      { dispose: async () => void (disposed = true) } as unknown as Parameters<typeof withIncognitoCleanup>[0],
      dir,
    );
    await agent.dispose();
    expect(disposed).toBe(true);
    expect(existsSync(dir)).toBe(false);
  });

  it("never removes a directory outside the temp root", async () => {
    // A checkout can itself live under the system temp directory, so the temp root is moved to a
    // fresh directory of its own: the working directory is then outside it wherever the clone is.
    const root = mkdtempSync(join(tmpdir(), "incognito-root-"));
    vi.stubEnv("TMPDIR", root);
    const dir = mkdtempSync(join(process.cwd(), ".incognito-guard-"));
    try {
      const agent = withIncognitoCleanup({ dispose: async () => undefined } as unknown as Parameters<typeof withIncognitoCleanup>[0], dir);
      await agent.dispose();
      expect(existsSync(dir)).toBe(true);
    } finally {
      vi.unstubAllEnvs();
      rmSync(dir, { recursive: true, force: true });
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("opens a session agent in a temp directory and removes it at dispose", async () => {
    const dir = mkdtempSync(join(tmpdir(), "loopclaw-ws-"));
    const seen: string[] = [];
    const { sessions, withAgent } = chatSessions({
      env: { ...ENV, LOOPCLAW_INCOGNITO: "on", LOOPCLAW_WORKSPACE: dir },
      write: () => undefined,
      getOrCreate: async (_id, options) => {
        const sessionDir = options.local?.sessionDir as string;
        seen.push(sessionDir);
        mkdirSync(sessionDir, { recursive: true });
        return { send: () => { throw new Error("no turn"); }, dispose: async () => undefined } as never;
      },
    });
    const event = { platform: "telegram", sender: { id: "u" }, channel: { type: "dm", id: "u" } } as unknown as MessageEvent;
    await withAgent(event, (lease) => lease.release());
    expect(seen).toHaveLength(1);
    expect(seen[0]!.startsWith(dir)).toBe(false);
    expect(existsSync(seen[0]!)).toBe(true);
    await sessions.disposeAll();
    expect(existsSync(seen[0]!)).toBe(false);
  });

  it("sends no tool input, status detail or reasoning in progress lines", () => {
    const display = { tool_progress: "all", live_status: "full", show_reasoning: true, reasoning_style: "plain", tool_preview_length: 40 } as const;
    const events = [
      { type: "reasoning", text: "secret thoughts" },
      { type: "tool-call", name: "read", input: { path: "/secret" } },
      { type: "status", status: "working", detail: "secret detail" },
    ] as never[];
    const run = (incognito: boolean): string => {
      const gate = createProgressGate(display, incognito);
      return [...events.flatMap((e) => gate.lines(e)), ...gate.flush()].join("\n");
    };
    expect(run(false)).toContain("secret");
    expect(run(true)).not.toContain("secret");
    expect(run(true)).toContain("read");
  });
});
