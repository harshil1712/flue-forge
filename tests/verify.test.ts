import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { runVerification, type CommandRunner } from "../src/tools/verify.js";

const temporaryDirectories: string[] = [];

async function temporaryDirectory(): Promise<string> {
  const directory = await mkdtemp(path.join(os.tmpdir(), "flue-forge-verify-"));
  temporaryDirectories.push(directory);
  return directory;
}

afterEach(async () => {
  await Promise.all(temporaryDirectories.splice(0).map((directory) =>
    rm(directory, { recursive: true, force: true })));
});

describe("runVerification", () => {
  it("runs install, typecheck, and build in order", async () => {
    const cwd = await temporaryDirectory();
    const runner = vi.fn<CommandRunner>().mockResolvedValue({
      exitCode: 0,
      stdout: "ok",
      stderr: "",
    });

    const result = await runVerification(cwd, runner);

    expect(result.ok).toBe(true);
    expect(result.steps.map((step) => step.name)).toEqual([
      "install",
      "typecheck",
      "build",
    ]);
    expect(runner).toHaveBeenCalledTimes(3);
  });

  it("stops at the first failed step", async () => {
    const cwd = await temporaryDirectory();
    const runner = vi.fn<CommandRunner>()
      .mockResolvedValueOnce({ exitCode: 0, stdout: "", stderr: "" })
      .mockResolvedValueOnce({ exitCode: 2, stdout: "", stderr: "type error" });

    const result = await runVerification(cwd, runner);

    expect(result.ok).toBe(false);
    expect(result.steps.map((step) => step.name)).toEqual(["install", "typecheck"]);
    expect(runner).toHaveBeenCalledTimes(2);
  });

  it("applies local migrations for each configured D1 binding", async () => {
    const cwd = await temporaryDirectory();
    await writeFile(path.join(cwd, "wrangler.jsonc"), `{
      "d1_databases": [
        { "binding": "DB", "database_name": "demo" }
      ]
    }`);
    const runner = vi.fn<CommandRunner>().mockResolvedValue({
      exitCode: 0,
      stdout: "",
      stderr: "",
    });

    const result = await runVerification(cwd, runner);

    expect(result.steps.at(-1)?.name).toBe("d1:DB");
    expect(result.steps.at(-1)?.args).toContain("--local");
  });
});
