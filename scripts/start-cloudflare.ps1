param(
  [string]$ZoneName = "geiwoaichide.cc.cd",
  [string]$TunnelName = "coderelay-geiwoaichide",
  [int]$Port = 8787
)

$ErrorActionPreference = "Stop"

$apiToken = [string]$env:CLOUDFLARE_API_TOKEN
if ([string]::IsNullOrWhiteSpace($apiToken)) {
  throw "CLOUDFLARE_API_TOKEN is not available in the current user environment."
}

$workspace = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
$runtime = Join-Path $workspace ".coderelay\runtime"
New-Item -ItemType Directory -Force -Path $runtime | Out-Null

$headers = @{
  Authorization = "Bearer $apiToken"
  "Content-Type" = "application/json"
}

$account = @((Invoke-RestMethod -Headers $headers -Uri "https://api.cloudflare.com/client/v4/accounts?per_page=1").result)[0]
if (-not $account) {
  throw "The Cloudflare account is unavailable."
}

$controlHost = "coderelay.$ZoneName"
$previewPorts = @(3000, 4173, 5173, 8000, 8788)
$previewHosts = @($previewPorts | ForEach-Object { "p$($_).$ZoneName" })
$previewSuffix = $ZoneName

$tunnel = @(
  (Invoke-RestMethod -Headers $headers -Uri "https://api.cloudflare.com/client/v4/accounts/$($account.id)/cfd_tunnel?is_deleted=false&per_page=100").result |
    Where-Object { $_.name -eq $TunnelName }
)[0]

$apps = @(
  (Invoke-RestMethod -Headers $headers -Uri "https://api.cloudflare.com/client/v4/accounts/$($account.id)/access/apps?per_page=100").result
)
$controlApp = @($apps | Where-Object { $_.domain -eq $controlHost })[0]
$previewApps = @($apps | Where-Object { $previewHosts -contains $_.domain })
$organization = (Invoke-RestMethod -Headers $headers -Uri "https://api.cloudflare.com/client/v4/accounts/$($account.id)/access/organizations").result

if (-not $tunnel -or -not $controlApp -or $previewApps.Count -ne $previewHosts.Count -or -not $organization.auth_domain) {
  throw "The Cloudflare Tunnel or Access resources are incomplete."
}

$controlPolicies = @(
  (Invoke-RestMethod -Headers $headers -Uri "https://api.cloudflare.com/client/v4/accounts/$($account.id)/access/apps/$($controlApp.id)/policies?per_page=100").result
)
$ownerPolicy = @($controlPolicies | Where-Object { $_.name -eq "Allow CodeRelay owner" })[0]
$allowedEmail = @(
  $ownerPolicy.include |
    ForEach-Object { $_.email.email } |
    Where-Object { -not [string]::IsNullOrWhiteSpace($_) }
)[0]

if ([string]::IsNullOrWhiteSpace($allowedEmail)) {
  throw "The Access owner email policy is missing."
}

# Child processes need Access application settings, not the account-level API token.
# The prebuilt headers retain the credential for the remaining Cloudflare API calls.
Remove-Item Env:CLOUDFLARE_API_TOKEN -ErrorAction SilentlyContinue
$apiToken = $null

$gatewayProcess = $null
$existingListener = Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue
if (-not $existingListener) {
  $env:CODERELAY_WORKSPACE = $workspace
  $env:CODERELAY_HOST = "127.0.0.1"
  $env:CODERELAY_PORT = [string]$Port
  $env:CODERELAY_DEV_AUTH_BYPASS = "false"
  $env:CF_ACCESS_ISSUER = "https://$($organization.auth_domain)"
  $audiences = @($controlApp.aud) + @($previewApps | ForEach-Object { $_.aud })
  $env:CF_ACCESS_AUDIENCE = $audiences -join ","
  $env:CF_ACCESS_ALLOWED_EMAIL = $allowedEmail
  $env:CODERELAY_CONTROL_HOST = $controlHost
  $env:CODERELAY_PREVIEW_SUFFIX = $previewSuffix
  $env:CODERELAY_PREVIEW_PORTS = "3000,4173,5173,8000,8788"
  $env:CODERELAY_MAX_UPLOAD_BYTES = "8388608"

  $gatewayProcess = Start-Process `
    -FilePath (Get-Command node).Source `
    -ArgumentList @("src/server/index.js") `
    -WorkingDirectory $workspace `
    -WindowStyle Hidden `
    -RedirectStandardOutput (Join-Path $runtime "gateway.out.log") `
    -RedirectStandardError (Join-Path $runtime "gateway.err.log") `
    -PassThru
}

$localHealth = $null
for ($attempt = 0; $attempt -lt 30; $attempt += 1) {
  Start-Sleep -Milliseconds 500
  try {
    $localHealth = Invoke-RestMethod -Uri "http://127.0.0.1:$Port/health" -TimeoutSec 2
    break
  } catch {
    if ($gatewayProcess -and $gatewayProcess.HasExited) {
      break
    }
  }
}

if (-not $localHealth) {
  $errorLog = Join-Path $runtime "gateway.err.log"
  $tail = if (Test-Path $errorLog) { (Get-Content -LiteralPath $errorLog -Tail 20) -join " | " } else { "no gateway error log" }
  throw "CodeRelay failed to become healthy: $tail"
}

$tunnelProcess = $null
$tunnelState = (Invoke-RestMethod -Headers $headers -Uri "https://api.cloudflare.com/client/v4/accounts/$($account.id)/cfd_tunnel/$($tunnel.id)").result
if ($tunnelState.status -ne "healthy") {
  $tunnelToken = (Invoke-RestMethod -Headers $headers -Uri "https://api.cloudflare.com/client/v4/accounts/$($account.id)/cfd_tunnel/$($tunnel.id)/token").result
  if ([string]::IsNullOrWhiteSpace($tunnelToken)) {
    if ($gatewayProcess -and -not $gatewayProcess.HasExited) {
      Stop-Process -Id $gatewayProcess.Id -Force -ErrorAction SilentlyContinue
    }
    throw "Cloudflare returned an empty Tunnel token."
  }

  $env:TUNNEL_TOKEN = $tunnelToken
  try {
    $tunnelProcess = Start-Process `
      -FilePath (Get-Command cloudflared).Source `
      -ArgumentList @("tunnel", "--no-autoupdate", "run") `
      -WorkingDirectory $workspace `
      -WindowStyle Hidden `
      -RedirectStandardOutput (Join-Path $runtime "cloudflared.out.log") `
      -RedirectStandardError (Join-Path $runtime "cloudflared.err.log") `
      -PassThru
  } finally {
    Remove-Item Env:TUNNEL_TOKEN -ErrorAction SilentlyContinue
  }
}

$connected = $false
for ($attempt = 0; $attempt -lt 30; $attempt += 1) {
  Start-Sleep -Seconds 1
  if ($tunnelProcess -and $tunnelProcess.HasExited) {
    break
  }

  $tunnelState = (Invoke-RestMethod -Headers $headers -Uri "https://api.cloudflare.com/client/v4/accounts/$($account.id)/cfd_tunnel/$($tunnel.id)").result
  if ($tunnelState.status -eq "healthy") {
    $connected = $true
    break
  }
}

if (-not $connected) {
  if ($gatewayProcess -and -not $gatewayProcess.HasExited) {
    Stop-Process -Id $gatewayProcess.Id -Force -ErrorAction SilentlyContinue
  }
  if ($tunnelProcess -and -not $tunnelProcess.HasExited) {
    Stop-Process -Id $tunnelProcess.Id -Force -ErrorAction SilentlyContinue
  }

  $errorLog = Join-Path $runtime "cloudflared.err.log"
  $tail = if (Test-Path $errorLog) { (Get-Content -LiteralPath $errorLog -Tail 20) -join " | " } else { "no cloudflared error log" }
  throw "Cloudflare Tunnel failed to become healthy: $tail"
}

Add-Type -AssemblyName System.Net.Http
$handler = New-Object System.Net.Http.HttpClientHandler
$handler.AllowAutoRedirect = $false
$client = New-Object System.Net.Http.HttpClient($handler)
$client.Timeout = [TimeSpan]::FromSeconds(20)

try {
  $response = $client.GetAsync("https://$controlHost/health").Result
  $location = $response.Headers.Location
  $redirectHost = if ($location -and $location.IsAbsoluteUri) { $location.Host } elseif ($location) { "relative" } else { $null }

  [ordered]@{
    success = $true
    gateway_pid = if ($gatewayProcess) { $gatewayProcess.Id } else { $existingListener.OwningProcess }
    tunnel_pid = if ($tunnelProcess) { $tunnelProcess.Id } else { $null }
    local_health = [bool]$localHealth.ok
    tunnel_status = $tunnelState.status
    public_status = [int]$response.StatusCode
    redirect_host = $redirectHost
    control_url = "https://$controlHost"
    runtime_directory = ".coderelay/runtime"
  } | ConvertTo-Json -Compress
} finally {
  $client.Dispose()
  $handler.Dispose()
}
