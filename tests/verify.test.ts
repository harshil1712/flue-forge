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

  it("reports step start and finish in order via callbacks", async () => {
    const cwd = await temporaryDirectory();
    const runner = vi.fn<CommandRunner>().mockResolvedValue({
      exitCode: 0,
      stdout: "ok",
      stderr: "",
    });
    const events: string[] = [];
    const onStepStart = vi.fn((step: { name: string }) => {
      events.push(`start:${step.name}`);
    });
    const onStepFinish = vi.fn((step: { name: string }) => {
      events.push(`finish:${step.name}`);
    });

    await runVerification(cwd, {
      runner,
      callbacks: { onStepStart, onStepFinish },
    });

    expect(onStepStart).toHaveBeenCalledTimes(3);
    expect(onStepFinish).toHaveBeenCalledTimes(3);
    expect(events).toEqual([
      "start:install", "finish:install",
      "start:typecheck", "finish:typecheck",
      "start:build", "finish:build",
    ]);
  });

  it("stops invoking callbacks after the first failure", async () => {
    const cwd = await temporaryDirectory();
    const runner = vi.fn<CommandRunner>()
      .mockResolvedValueOnce({ exitCode: 0, stdout: "", stderr: "" })
      .mockResolvedValueOnce({ exitCode: 2, stdout: "", stderr: "type error" });
    const started: string[] = [];
    const finished: string[] = [];

    const result = await runVerification(cwd, {
      runner,
      callbacks: {
        onStepStart: (step) => started.push(step.name),
        onStepFinish: (step) => finished.push(step.name),
      },
    });

    expect(result.ok).toBe(false);
    expect(started).toEqual(["install", "typecheck"]);
    expect(finished).toEqual(["install", "typecheck"]);
  });

  it("threads the abort signal into the command runner", async () => {
    const cwd = await temporaryDirectory();
    const controller = new AbortController();
    const runner = vi.fn<CommandRunner>().mockImplementation(async (_cmd, _args, _cwd, signal) => {
      expect(signal).toBe(controller.signal);
      return { exitCode: 0, stdout: "", stderr: "" };
    });

    await runVerification(cwd, { runner, signal: controller.signal });

    expect(runner).toHaveBeenCalledTimes(3);
    for (const call of runner.mock.calls) {
      expect(call[3]).toBe(controller.signal);
    }
  });

  it("propagates an aborted step as an exception", async () => {
    const cwd = await temporaryDirectory();
    const controller = new AbortController();
    controller.abort();
    const runner = vi.fn<CommandRunner>().mockImplementation(async (_cmd, _args, _cwd, signal) => {
      signal?.throwIfAborted();
      return { exitCode: 0, stdout: "", stderr: "" };
    });

    await expect(
      runVerification(cwd, { runner, signal: controller.signal }),
    ).rejects.toThrow("aborted");
    expect(runner).not.toHaveBeenCalled();
  });
});
