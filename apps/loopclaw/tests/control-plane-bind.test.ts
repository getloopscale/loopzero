import { describe, expect, it } from "vitest";

import { parseListenerPort, resolveControlHost } from "../src/control-plane/bind.js";
import { LoopClawBindError, LoopClawConfigError } from "../src/control-plane/errors.js";

/**
 * AC-001 (B-372): the control plane binds the loopback unless the operator names another address
 * AND confirms it. `resolveControlHost` reads only the environment it is given (NFR-005), so every
 * case here passes its own object and never touches `process.env`.
 */
describe("resolveControlHost", () => {
  it("binds the loopback when LOOPCLAW_HOST is unset and HOST is 0.0.0.0", () => {
    expect(resolveControlHost({ HOST: "0.0.0.0" })).toBe("127.0.0.1");
  });

  it("accepts ::1 and 127.0.0.2 as loopback", () => {
    expect(resolveControlHost({ LOOPCLAW_HOST: "::1" })).toBe("::1");
    expect(resolveControlHost({ LOOPCLAW_HOST: "127.0.0.2" })).toBe("127.0.0.2");
  });

  it("trims LOOPCLAW_HOST and falls back to the loopback when it is blank", () => {
    expect(resolveControlHost({ LOOPCLAW_HOST: " localhost " })).toBe("localhost");
    expect(resolveControlHost({ LOOPCLAW_HOST: "   " })).toBe("127.0.0.1");
  });

  it("refuses 0.0.0.0 without LOOPCLAW_PUBLIC_BIND and names the variable", () => {
    const attempt = () => resolveControlHost({ LOOPCLAW_HOST: "0.0.0.0" });

    expect(attempt).toThrow(LoopClawBindError);
    expect(attempt).toThrow(/0\.0\.0\.0.*LOOPCLAW_PUBLIC_BIND=yes/);
  });

  it("binds 0.0.0.0 when LOOPCLAW_PUBLIC_BIND is yes", () => {
    expect(resolveControlHost({ LOOPCLAW_HOST: "0.0.0.0", LOOPCLAW_PUBLIC_BIND: "yes" })).toBe("0.0.0.0");
    expect(resolveControlHost({ LOOPCLAW_HOST: "10.0.0.1", LOOPCLAW_PUBLIC_BIND: "yes" })).toBe("10.0.0.1");
  });

  it("refuses a confirmation spelled other than yes", () => {
    for (const confirmation of ["YES", " yes", "true", "1"]) {
      expect(() =>
        resolveControlHost({ LOOPCLAW_HOST: "10.0.0.1", LOOPCLAW_PUBLIC_BIND: confirmation }),
      ).toThrow(LoopClawBindError);
    }
  });

  it("refuses :: and [::1] without LOOPCLAW_PUBLIC_BIND", () => {
    expect(() => resolveControlHost({ LOOPCLAW_HOST: "::" })).toThrow(LoopClawBindError);
    expect(() => resolveControlHost({ LOOPCLAW_HOST: "[::1]" })).toThrow(LoopClawBindError);
  });

  it("refuses localhost.example.com and 127.0.0.1.example.com without LOOPCLAW_PUBLIC_BIND", () => {
    for (const host of ["localhost.example.com", "127.0.0.1.example.com", "LOCALHOST"]) {
      expect(() => resolveControlHost({ LOOPCLAW_HOST: host })).toThrow(LoopClawBindError);
    }
  });

  it("accepts 127.255.255.255 and refuses 127.0.0.256 without LOOPCLAW_PUBLIC_BIND", () => {
    expect(resolveControlHost({ LOOPCLAW_HOST: "127.255.255.255" })).toBe("127.255.255.255");
    expect(() => resolveControlHost({ LOOPCLAW_HOST: "127.0.0.256" })).toThrow(LoopClawBindError);
  });

  it("carries the refused address on the error", () => {
    try {
      resolveControlHost({ LOOPCLAW_HOST: " 10.0.0.1 " });
      expect.unreachable("a public address without the confirmation must throw");
    } catch (error) {
      expect(error).toBeInstanceOf(LoopClawBindError);
      expect((error as LoopClawBindError).address).toBe("10.0.0.1");
      expect((error as LoopClawBindError).name).toBe("LoopClawBindError");
    }
  });
});

describe("parseListenerPort", () => {
  it("refuses a port outside 0 to 65535 and names LOOPCLAW_PORT", () => {
    expect(parseListenerPort("0")).toBe(0);
    expect(parseListenerPort("65535")).toBe(65_535);
    for (const value of ["65536", "-1", "80a", "", undefined]) {
      expect(() => parseListenerPort(value)).toThrow(LoopClawConfigError);
      expect(() => parseListenerPort(value)).toThrow("LOOPCLAW_PORT must be an integer from 0 to 65535");
    }
  });

  it("never echoes the refused value", () => {
    for (const value of ["not-a-port-9f3c", "987654"]) {
      try {
        parseListenerPort(value);
        expect.unreachable("an invalid port must throw");
      } catch (error) {
        expect(String(error)).not.toContain(value);
        expect((error as LoopClawConfigError).variable).toBe("LOOPCLAW_PORT");
      }
    }
  });
});
