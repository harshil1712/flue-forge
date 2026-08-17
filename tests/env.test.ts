import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  formatEnvironmentProblems,
  loadLocalEnvironment,
  validateForgeEnvironment,
} from "../src/env.js";

const directories: string[] = [];
const key = "FLUE_FORGE_ENV_TEST_VALUE";

const ACCOUNT_ID = "1234567890abcdef1234567890abcdef";
const API_KEY = "fake-token-for-tests";

beforeEach(() => {
  delete process.env.CLOUDFLARE_ACCOUNT_ID;
  delete process.env.CLOUDFLARE_API_KEY;
});

afterEach(async () => {
  delete process.env[key];
  delete process.env.CLOUDFLARE_ACCOUNT_ID;
  delete process.env.CLOUDFLARE_API_KEY;
  await Promise.all(directories.splice(0).map((directory) =>
    rm(directory, { recursive: true, force: true })));
});

describe("loadLocalEnvironment", () => {
  it("loads values from an existing dotenv file", async () => {
    const directory = await mkdtemp(path.join(os.tmpdir(), "flue-forge-env-"));
    directories.push(directory);
    const envPath = path.join(directory, ".env");
    await writeFile(envPath, `${key}=loaded\n`);

    expect(loadLocalEnvironment(envPath)).toBe(true);
    expect(process.env[key]).toBe("loaded");
  });

  it("does nothing when the file is absent", () => {
    expect(loadLocalEnvironment("/definitely/missing/flue-forge.env")).toBe(false);
  });
});

describe("validateForgeEnvironment", () => {
  it("reports both missing credentials as actionable problems", () => {
    const problems = validateForgeEnvironment();

    expect(problems.map((problem) => problem.variable)).toEqual([
      "CLOUDFLARE_ACCOUNT_ID",
      "CLOUDFLARE_API_KEY",
    ]);
    for (const problem of problems) {
      expect(problem.message).toMatch(problem.variable);
      expect(problem.message).toMatch(/\.env|export|shell/);
    }
  });

  it("accepts when both credentials are present", () => {
    process.env.CLOUDFLARE_ACCOUNT_ID = ACCOUNT_ID;
    process.env.CLOUDFLARE_API_KEY = API_KEY;

    expect(validateForgeEnvironment()).toEqual([]);
  });

  it("reports only the missing credential", () => {
    process.env.CLOUDFLARE_ACCOUNT_ID = ACCOUNT_ID;

    const problems = validateForgeEnvironment();
    expect(problems).toHaveLength(1);
    expect(problems[0]?.variable).toBe("CLOUDFLARE_API_KEY");
  });

  it("treats whitespace-only credentials as missing", () => {
    process.env.CLOUDFLARE_ACCOUNT_ID = "   ";
    process.env.CLOUDFLARE_API_KEY = API_KEY;

    expect(validateForgeEnvironment().map((problem) => problem.variable)).toEqual([
      "CLOUDFLARE_ACCOUNT_ID",
    ]);
  });

  it("formats problems for display", () => {
    const formatted = formatEnvironmentProblems([
      { variable: "CLOUDFLARE_ACCOUNT_ID", message: "Missing CLOUDFLARE_ACCOUNT_ID. Set it." },
    ]);

    expect(formatted).toContain("CLOUDFLARE_ACCOUNT_ID");
    expect(formatted).toContain("Set it.");
  });
});
