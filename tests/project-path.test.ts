import { mkdtemp, mkdir, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  prepareTargetDirectory,
  resolveTargetDirectory,
} from "../src/tools/project.js";

const temporaryDirectories: string[] = [];

async function temporaryDirectory(): Promise<string> {
  const directory = await mkdtemp(path.join(os.tmpdir(), "flue-forge-"));
  temporaryDirectories.push(directory);
  return directory;
}

afterEach(async () => {
  await Promise.all(temporaryDirectories.splice(0).map((directory) =>
    rm(directory, { recursive: true, force: true })));
});

describe("resolveTargetDirectory", () => {
  it("resolves and creates a valid empty target", async () => {
    const parent = await temporaryDirectory();
    const target = await resolveTargetDirectory("demo-agent", parent);

    expect(target.slug).toBe("demo-agent");
    expect(target.exists).toBe(false);

    await prepareTargetDirectory(target);
    const resolvedAgain = await resolveTargetDirectory("demo-agent", parent);
    expect(resolvedAgain.exists).toBe(true);
  });

  it("rejects invalid project slugs", async () => {
    const parent = await temporaryDirectory();
    await expect(resolveTargetDirectory("../Bad Agent", parent)).rejects.toThrow(
      "lowercase slug",
    );
  });

  it("rejects a non-empty target", async () => {
    const parent = await temporaryDirectory();
    const target = path.join(parent, "demo-agent");
    await mkdir(target);
    await writeFile(path.join(target, "README.md"), "existing");

    await expect(resolveTargetDirectory(target)).rejects.toThrow("not empty");
  });

  it("rejects a symbolic-link target", async () => {
    const parent = await temporaryDirectory();
    const actual = path.join(parent, "actual");
    const linked = path.join(parent, "linked-agent");
    await mkdir(actual);
    await symlink(actual, linked);

    await expect(resolveTargetDirectory(linked)).rejects.toThrow("symbolic link");
  });
});
