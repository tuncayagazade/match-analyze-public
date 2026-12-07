import { execFileSync } from "node:child_process";
import { existsSync, statSync } from "node:fs";
import { basename, resolve } from "node:path";

const composeFile = resolve(process.cwd(), "infra", "docker", "docker-compose.yml");
const dockerCandidates =
  process.platform === "win32"
    ? ["C:\\Program Files\\Docker\\Docker\\resources\\bin\\docker.exe", "docker"]
    : ["docker"];

const importDirectory = resolveImportDirectory(process.argv.slice(2));
const containerImportPath = `/tmp/historical-import-${Date.now()}-${sanitizeForPath(basename(importDirectory))}`;
const forwardedImportArgs = buildForwardedImportArgs(process.argv.slice(2), containerImportPath);

console.log(`Using historical dataset from ${importDirectory}`);
console.log("Ensuring the API container is running...");
runDocker(["compose", "-f", composeFile, "up", "-d", "api"], false);

const containerId = runDocker(["compose", "-f", composeFile, "ps", "-q", "api"], true).trim();
if (!containerId) {
  throw new Error("Could not resolve the API container id for historical import.");
}

console.log("Copying the historical CSV directory into the API container...");
runDocker(["cp", importDirectory, `${containerId}:${containerImportPath}`], false);
console.log("Running the historical import inside Docker...");
try {
  runDocker([
    "compose",
    "-f",
    composeFile,
    "exec",
    "-T",
    "api",
    "npm",
    "run",
    "historical:import",
    "--workspace",
    "@match-analyze/db",
    "--",
    ...forwardedImportArgs
  ], false);
} finally {
  runDocker(
    ["compose", "-f", composeFile, "exec", "-T", "api", "rm", "-rf", containerImportPath],
    false
  );
}

function resolveImportDirectory(args) {
  const index = args.findIndex((value) => value === "--dir");
  const candidate = index >= 0 ? args[index + 1] : "data/historical";
  if (!candidate) {
    throw new Error("Expected a value after --dir.");
  }

  const fullPath = resolve(process.cwd(), candidate);
  if (!existsSync(fullPath) || !statSync(fullPath).isDirectory()) {
    throw new Error(`Historical import directory was not found: ${fullPath}`);
  }

  return fullPath;
}

function sanitizeForPath(value) {
  return value.replace(/[^a-zA-Z0-9_-]+/g, "-");
}

function buildForwardedImportArgs(args, containerDir) {
  const forwarded = [];
  let sawDir = false;

  for (let index = 0; index < args.length; index += 1) {
    const value = args[index];
    if (value === "--dir") {
      sawDir = true;
      forwarded.push("--dir", containerDir);
      index += 1;
      continue;
    }

    forwarded.push(value);
  }

  if (!sawDir) {
    forwarded.push("--dir", containerDir);
  }

  return forwarded;
}

function runDocker(args, captureOutput) {
  let lastError;

  for (const candidate of dockerCandidates) {
    try {
      return execFileSync(candidate, args, {
        cwd: process.cwd(),
        stdio: captureOutput ? ["inherit", "pipe", "pipe"] : "inherit",
        encoding: "utf8"
      });
    } catch (error) {
      lastError = error;
      if (!isMissingExecutable(error)) {
        throwDockerCommandError(error);
      }
    }
  }

  if (lastError) {
    throwDockerCommandError(lastError);
  }

  throw new Error("Docker executable was not found.");
}

function isMissingExecutable(error) {
  return typeof error === "object" && error !== null && error.code === "ENOENT";
}

function throwDockerCommandError(error) {
  const stderr = typeof error.stderr === "string" && error.stderr.length > 0 ? `\n${error.stderr}` : "";
  throw new Error(`Failed to execute Docker command.${stderr}`, { cause: error });
}
