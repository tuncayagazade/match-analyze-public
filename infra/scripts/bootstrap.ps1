param(
  [switch]$ResetOnly
)

$ErrorActionPreference = "Stop"

$repoRoot = (Resolve-Path (Join-Path $PSScriptRoot "..\..")).Path
$envExamplePath = Join-Path $repoRoot ".env.example"
$envPath = Join-Path $repoRoot ".env"
$venvPath = Join-Path $repoRoot ".venv"
$pythonExe = Join-Path $venvPath "Scripts\python.exe"
$composeFile = Join-Path $repoRoot "infra\docker\docker-compose.yml"
$dockerDefaultPath = "C:\Program Files\Docker\Docker\resources\bin\docker.exe"
$historicalImportDir = Join-Path $repoRoot "data\historical"

function Write-Step {
  param([string]$Message)

  Write-Host ""
  Write-Host "==> $Message"
}

function Invoke-Step {
  param(
    [string]$Label,
    [string]$FilePath,
    [string[]]$Arguments,
    [string]$WorkingDirectory = $repoRoot
  )

  Write-Step $Label
  Push-Location $WorkingDirectory
  try {
    & $FilePath @Arguments
    if ($LASTEXITCODE -ne 0) {
      throw "$Label failed with exit code $LASTEXITCODE."
    }
  }
  finally {
    Pop-Location
  }
}

function Resolve-NpmCmd {
  $npmCommand = Get-Command npm.cmd -ErrorAction SilentlyContinue
  if ($null -eq $npmCommand) {
    throw "npm.cmd was not found on PATH. Install Node.js 20+ and npm 10+ first."
  }

  return $npmCommand.Source
}

function Resolve-PythonBootstrap {
  $pyLauncher = Get-Command py -ErrorAction SilentlyContinue
  if ($null -ne $pyLauncher) {
    return @{
      FilePath = $pyLauncher.Source
      Arguments = @("-3", "-m", "venv", $venvPath)
    }
  }

  $pythonCommand = Get-Command python -ErrorAction SilentlyContinue
  if ($null -ne $pythonCommand) {
    return @{
      FilePath = $pythonCommand.Source
      Arguments = @("-m", "venv", $venvPath)
    }
  }

  throw "Python 3.12+ is required to create the repo virtual environment."
}

function Resolve-DockerExe {
  if (Test-Path $dockerDefaultPath) {
    return $dockerDefaultPath
  }

  foreach ($name in @("docker.exe", "docker")) {
    $command = Get-Command $name -ErrorAction SilentlyContinue
    if ($null -ne $command) {
      return $command.Source
    }
  }

  throw "Docker CLI was not found. Install Docker Desktop before running reset steps."
}

function Ensure-EnvFile {
  if (Test-Path $envPath) {
    Write-Step "Environment file"
    Write-Host ".env already exists. Leaving it unchanged."
    return
  }

  Write-Step "Environment file"
  Copy-Item $envExamplePath $envPath
  Write-Host "Created .env from .env.example."
}

function Ensure-PythonVenv {
  if (-not (Test-Path $pythonExe)) {
    $bootstrap = Resolve-PythonBootstrap
    Invoke-Step "Create repo Python virtual environment" $bootstrap.FilePath $bootstrap.Arguments
  }
  else {
    Write-Step "Python virtual environment"
    Write-Host "Reusing existing $pythonExe."
  }

  Invoke-Step "Upgrade pip" $pythonExe @("-m", "pip", "install", "--upgrade", "pip")
  Invoke-Step "Install scraper and ML service dev dependencies" $pythonExe @(
    "-m",
    "pip",
    "install",
    "-e",
    "$repoRoot\apps\scraper-service[dev]",
    "-e",
    "$repoRoot\apps\ml-service[dev]"
  )
}

function Invoke-Npm {
  param(
    [string]$Label,
    [string[]]$Arguments
  )

  $npmCmd = Resolve-NpmCmd
  Invoke-Step $Label $npmCmd $Arguments
}

function Invoke-DockerCompose {
  param(
    [string]$Label,
    [string[]]$Arguments
  )

  $dockerExe = Resolve-DockerExe
  Invoke-Step $Label $dockerExe (@("compose", "-f", $composeFile) + $Arguments)
}

function Import-HistoricalIfAvailable {
  if (-not (Test-Path $historicalImportDir)) {
    Write-Step "Historical import"
    Write-Host "No historical dataset directory found at $historicalImportDir. Skipping historical import."
    return
  }

  Invoke-Npm "Import historical CSV archive" @("run", "db:import:historical", "--", "--dir", $historicalImportDir)
}

Write-Host "Match Analyze local demo bootstrap"
Write-Host "Repo root: $repoRoot"

if ($ResetOnly) {
  Invoke-DockerCompose "Start local services" @(
    "up",
    "-d",
    "postgres",
    "redis",
    "scraper-service",
    "ml-service",
    "api",
    "worker",
    "web"
  )
  Invoke-DockerCompose "Reset and reseed the local demo database" @(
    "exec",
    "-T",
    "api",
    "npm",
    "run",
    "db:reset",
    "--workspace",
    "@match-analyze/db"
  )
  Import-HistoricalIfAvailable

  Write-Host ""
  Write-Host "Local demo services were reset. Verify:"
  Write-Host "- http://localhost:4000/health"
  Write-Host "- http://localhost:5173"
  exit 0
}

Ensure-EnvFile
Invoke-Npm "Install workspace dependencies" @("install")
Ensure-PythonVenv
Invoke-Npm "Generate Prisma artifacts" @("run", "db:generate")

Write-Host ""
Write-Host "Bootstrap complete."
Write-Host "Next steps:"
Write-Host "1. npx playwright install chromium"
Write-Host "2. & '$dockerDefaultPath' compose -f .\infra\docker\docker-compose.yml up --build -d"
Write-Host "3. powershell -ExecutionPolicy Bypass -File .\infra\scripts\bootstrap.ps1 -ResetOnly"
Write-Host "4. npm.cmd run verify:local"
Write-Host "5. Open http://localhost:5173 and complete docs\qa\demo-mode-checklist.md"
