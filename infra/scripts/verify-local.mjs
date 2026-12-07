import fs from "node:fs";
import { spawnSync } from "node:child_process";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(scriptDir, "..", "..");
const pythonBinary =
  process.platform === "win32"
    ? path.join(repoRoot, ".venv", "Scripts", "python.exe")
    : path.join(repoRoot, ".venv", "bin", "python");

const demoStackBaseUrl = process.env.DEMO_STACK_BASE_URL ?? "http://localhost:4000";
const playwrightBaseUrl = process.env.PLAYWRIGHT_BASE_URL ?? "http://localhost:5173";

assertPythonEnvironment(pythonBinary);
await assertReachable(`${demoStackBaseUrl}/health`);
await assertReachable(playwrightBaseUrl);

runTask("scraper-service pytest", pythonBinary, ["-m", "pytest"], path.join(repoRoot, "apps", "scraper-service"));
runTask("ml-service pytest", pythonBinary, ["-m", "pytest"], path.join(repoRoot, "apps", "ml-service"));
runNpmTask("contracts tests", ["run", "test", "--workspace", "@match-analyze/contracts"], repoRoot);
runNpmTask("web tests", ["run", "test", "--workspace", "@match-analyze/web"], repoRoot);
runNpmTask("api tests", ["run", "test", "--workspace", "@match-analyze/api"], repoRoot, {
  RUN_DEMO_STACK_TESTS: "1",
  DEMO_STACK_BASE_URL: demoStackBaseUrl
});
runNpmTask("playwright e2e", ["run", "test", "--workspace", "@match-analyze/e2e"], repoRoot, {
  PLAYWRIGHT_BASE_URL: playwrightBaseUrl
});

async function assertReachable(url) {
  const response = await fetch(url, {
    signal: AbortSignal.timeout(5_000)
  });

  if (!response.ok) {
    throw new Error(`Local verification preflight failed for ${url} with ${response.status} ${response.statusText}.`);
  }
}

function assertPythonEnvironment(binaryPath) {
  if (fs.existsSync(binaryPath)) {
    return;
  }

  throw new Error(
    `Local verification requires the repo Python environment at ${binaryPath}. Run "powershell -ExecutionPolicy Bypass -File .\\infra\\scripts\\bootstrap.ps1" from the repo root first.`
  );
}

function runTask(label, command, args, cwd, extraEnv = {}) {
  console.log(`\n==> ${label}`);
  const result = spawnSync(command, args, {
    cwd,
    env: {
      ...process.env,
      ...extraEnv
    },
    stdio: "inherit",
    shell: false
  });

  if (result.error) {
    const extraHelp =
      result.error.code === "EPERM"
        ? " Child-process execution was blocked. Rerun this command from a normal local terminal outside restrictive PowerShell or sandbox policies."
        : "";
    console.error(`Failed to start ${label}.${extraHelp}`, result.error);
    process.exit(1);
  }

  if (result.status !== 0) {
    process.exit(result.status ?? 1);
  }
}

function runNpmTask(label, args, cwd, extraEnv = {}) {
  if (process.platform === "win32") {
    runTask(label, process.env.ComSpec ?? "cmd.exe", ["/d", "/s", "/c", "npm", ...args], cwd, extraEnv);
    return;
  }

  runTask(label, "npm", args, cwd, extraEnv);
}
