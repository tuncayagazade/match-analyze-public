import fs from "node:fs";
import { spawnSync } from "node:child_process";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(scriptDir, "..", "..");
const serviceRoot = path.join(repoRoot, "apps", "ml-service");
const [moduleName, ...moduleArgs] = process.argv.slice(2);

if (!moduleName || !/^ml_app\.training\.[a-z0-9_]+$/.test(moduleName)) {
  console.error(
    "Usage: node infra/scripts/run-ml-training.mjs ml_app.training.<module> [args...]"
  );
  process.exit(2);
}

const localPython =
  process.platform === "win32"
    ? path.join(repoRoot, ".venv", "Scripts", "python.exe")
    : path.join(repoRoot, ".venv", "bin", "python");
const pythonBinary = fs.existsSync(localPython)
  ? localPython
  : process.platform === "win32"
    ? "python"
    : "python3";

const result = spawnSync(pythonBinary, ["-m", moduleName, ...moduleArgs], {
  cwd: serviceRoot,
  env: process.env,
  stdio: "inherit",
  shell: false
});

if (result.error) {
  console.error(`Failed to start ${moduleName} with ${pythonBinary}.`, result.error);
  process.exit(1);
}

process.exit(result.status ?? 1);
