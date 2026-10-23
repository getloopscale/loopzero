import { describe, expect, it } from "vitest";

import { createAgentFactory, type CreateAgent } from "../src/control-plane/agent-factory.js";
import type { TurnAgent } from "../src/control-plane/turn.js";

function recordingCreate(): { create: CreateAgent; calls: Array<{ model: string; apiKey: string }> } {
  const calls: Array<{ model: string; apiKey: string }> = [];
  const agent: TurnAgent = { send: () => Promise.reject(new Error("not used")) };
  return {
    calls,
    create: async (options) => {
      calls.push({ ...options });
      return agent;
    },
  };
}

/** FR-013 (B-372): the model key goes to the SDK explicitly, resolved like the start resolves it. */
describe("createAgentFactory", () => {
  it("passes LOOPZERO_API_KEY as apiKey when both keys are set", async () => {
    const { create, calls } = recordingCreate();
    const factory = createAgentFactory(
      { LOOPBOT_MODEL: " openrouter/m ", LOOPZERO_API_KEY: "loopzero-key", OPENROUTER_API_KEY: "router-key" },
      create,
    );

    await factory();

    expect(calls).toEqual([{ model: "openrouter/m", apiKey: "loopzero-key" }]);
  });

  it("passes OPENROUTER_API_KEY as apiKey when LOOPZERO_API_KEY is unset", async () => {
    const { create, calls } = recordingCreate();
    const factory = createAgentFactory({ LOOPBOT_MODEL: "openrouter/m", OPENROUTER_API_KEY: "router-key" }, create);

    await factory();

    expect(calls).toEqual([{ model: "openrouter/m", apiKey: "router-key" }]);
  });

  it("builds one agent per call", async () => {
    const { create, calls } = recordingCreate();
    const factory = createAgentFactory({ LOOPBOT_MODEL: "m", OPENROUTER_API_KEY: "k" }, create);

    await factory();
    await factory();

    expect(calls).toHaveLength(2);
  });

  it("refuses to build an agent without a model or a key", async () => {
    const { create, calls } = recordingCreate();

    await expect(createAgentFactory({ OPENROUTER_API_KEY: "k" }, create)()).rejects.toThrow("LOOPBOT_MODEL");
    await expect(createAgentFactory({ LOOPBOT_MODEL: "m" }, create)()).rejects.toThrow("OPENROUTER_API_KEY");
    expect(calls).toHaveLength(0);
  });
});
