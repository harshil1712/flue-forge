import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { loadLocalEnvironment } from "../src/env.js";

const directories: string[] = [];
const key = "FLUE_FORGE_ENV_TEST_VALUE";

afterEach(async () => {
  delete process.env[key];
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
