import {
  lstat,
  mkdir,
  readdir,
  realpath,
  stat,
} from "node:fs/promises";
import path from "node:path";
import { createRequire } from "node:module";
import { execFile } from "node:child_process";
import { promisify } from "node:util";

const require = createRequire(import.meta.url);
const execFileAsync = promisify(execFile);

const PROJECT_SLUG = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/;

export interface TargetDirectory {
  absolutePath: string;
  parentPath: string;
  slug: string;
  exists: boolean;
}

export async function resolveTargetDirectory(
  input: string,
  cwd = process.cwd(),
): Promise<TargetDirectory> {
  const absolutePath = path.resolve(cwd, input);
  const slug = path.basename(absolutePath);

  if (!PROJECT_SLUG.test(slug)) {
    throw new Error(
      "Project directory name must be a lowercase slug containing only letters, numbers, and hyphens.",
    );
  }

  const requestedParent = path.dirname(absolutePath);
  const parentPath = await realpath(requestedParent).catch(() => {
    throw new Error(`Parent directory does not exist: ${requestedParent}`);
  });
  const parentStats = await stat(parentPath);
  if (!parentStats.isDirectory()) {
    throw new Error(`Project parent is not a directory: ${parentPath}`);
  }

  let exists = false;
  try {
    const targetStats = await lstat(absolutePath);
    exists = true;
    if (targetStats.isSymbolicLink()) {
      throw new Error("Project directory must not be a symbolic link.");
    }
    if (!targetStats.isDirectory()) {
      throw new Error(`Project target is not a directory: ${absolutePath}`);
    }
    const entries = await readdir(absolutePath);
    if (entries.length > 0) {
      throw new Error(`Project directory is not empty: ${absolutePath}`);
    }
  } catch (error) {
    if (
      error instanceof Error
      && "code" in error
      && error.code === "ENOENT"
    ) {
      exists = false;
    } else {
      throw error;
    }
  }

  return { absolutePath, parentPath, slug, exists };
}

export async function prepareTargetDirectory(
  target: TargetDirectory,
): Promise<void> {
  if (!target.exists) {
    await mkdir(target.absolutePath);
  }

  const canonicalTarget = await realpath(target.absolutePath);
  if (path.dirname(canonicalTarget) !== target.parentPath) {
    throw new Error("Project directory resolved outside its approved parent.");
  }

  const entries = await readdir(canonicalTarget);
  if (entries.length > 0) {
    throw new Error("Project directory changed after approval and is no longer empty.");
  }
}

export async function scaffoldProject(cwd: string): Promise<void> {
  const cliPath = require.resolve("@flue/cli/bin/flue.mjs");
  await execFileAsync(
    process.execPath,
    [cliPath, "init", ".", "--target", "cloudflare"],
    {
      cwd,
      timeout: 60_000,
      maxBuffer: 1_000_000,
      env: { ...process.env, CI: "1" },
    },
  );
}
