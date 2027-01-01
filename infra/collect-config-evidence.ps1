<#
.SYNOPSIS
  Collects CAP's AWS configuration evidence for the security review, with no secret values.

.DESCRIPTION
  docs/readiness/security-review.md, section 2 step 3 (dev) and section 5 (production).
  Writes one folder of small files that Kent sends to the reviewer directly.

  What it reads: Lambda variable NAMES and a few non-secret switches, IAM policies,
  Secrets Manager metadata and resource policies (never get-secret-value), DynamoDB time
  to live, CloudWatch log retention, root MFA, the IAM credential report, CloudTrail, and
  one day of the function's logs with a scan for things that must never be logged.

  12-digit account IDs are replaced with <ACCOUNT_ID>. The output still holds IAM user
  names and, in the log sample, Canvas addresses: send it to the reviewer only. Never
  commit it (the repository is public) and never paste it into an AI tool.

  Run it where only you see the output, with read access to IAM, Lambda, Secrets Manager,
  DynamoDB, CloudWatch Logs and CloudTrail. Either:
  - your own Windows PowerShell, signed in to the AWS CLI; or
  - AWS CloudShell (the >_ icon in the console, region us-east-1), which has PowerShell and
    the CLI signed in as you. Upload this file (Actions > Upload file), then:
        pwsh
        ./collect-config-evidence.ps1 -Function cap-demo-api -Version 27 -LogDay 2026-12-31
        Compress-Archive ~/cap-evidence ~/cap-evidence.zip
    Download /home/cloudshell-user/cap-evidence.zip (Actions > Download file), then delete
    both from CloudShell, whose home folder persists:
        Remove-Item -Recurse ~/cap-evidence, ~/cap-evidence.zip

.EXAMPLE
  .\infra\collect-config-evidence.ps1 -Function cap-demo-api -Version 27 -LogDay 2026-12-31

.EXAMPLE
  .\infra\collect-config-evidence.ps1 -Function <production function> -Version <n> -LogDay <smoke-test day> -OutDir ~/cap-evidence-prod
#>
param(
  [Parameter(Mandatory = $true)] [string] $Function,
  [Parameter(Mandatory = $true)] [string] $Version,
  [Parameter(Mandatory = $true)] [string] $LogDay,          # YYYY-MM-DD, a day with launches (Pacific time)
  [string] $OutDir = (Join-Path $HOME 'cap-evidence'),
  [string] $Region = 'us-east-1'
)

$env:AWS_DEFAULT_REGION = $Region

# The output must never land in a git checkout (the repository is public).
# Resolves ~ and relative paths the same way on Windows and Linux.
$outFull = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($OutDir)
$dir = $outFull
while ($dir) {
  if (Test-Path -LiteralPath (Join-Path $dir '.git')) {
    throw "OutDir is inside a git checkout ($dir). Choose a folder outside it."
  }
  $parent = Split-Path -Parent $dir
  if (-not $parent -or $parent -eq $dir) { break }
  $dir = $parent
}
New-Item -ItemType Directory -Force $outFull | Out-Null

function Write-Evidence {
  param([string] $Name, [Parameter(ValueFromPipeline = $true)] $Line)
  begin   { $lines = New-Object System.Collections.Generic.List[string] }
  process { if ($null -ne $Line) { $lines.Add([regex]::Replace([string]$Line, '\b\d{12}\b', '<ACCOUNT_ID>')) } }
  end     { $lines | Out-File (Join-Path $outFull $Name) -Encoding utf8 }
}

# Stop early if the CLI isn't signed in.
aws sts get-caller-identity --query Arn --output text | Out-Null
if ($LASTEXITCODE -ne 0) { throw 'The AWS CLI is not signed in (aws sts get-caller-identity failed).' }

Write-Host "Collecting evidence for $Function version $Version into $outFull"

# 1. Function: variable NAMES, plus non-secret switches. Secret values come from APP_SECRETS_ID.
aws lambda get-function-configuration --function-name $Function --qualifier $Version `
  --query "sort(keys(Environment.Variables))" --output json | Write-Evidence '1-env-names.json'
aws lambda get-function-configuration --function-name $Function --qualifier $Version `
  --query "{Version:Version,Runtime:Runtime,Role:Role,CAP_MODE:Environment.Variables.CAP_MODE,NODE_ENV:Environment.Variables.NODE_ENV,ENABLE_DEV_ROUTES:Environment.Variables.ENABLE_DEV_ROUTES,RECORD_EXPIRES_ON:Environment.Variables.RECORD_EXPIRES_ON,APP_SECRETS_ID:Environment.Variables.APP_SECRETS_ID,FRAME_ANCESTORS_is_set:Environment.Variables.FRAME_ANCESTORS!=null}" `
  --output json | Write-Evidence '1-env-settings.json'

# 2. IAM: every role, user, group and policy document. Holds no keys.
aws iam get-account-authorization-details --output json | Write-Evidence '2-iam-authorization-details.json'

# 3. Secrets Manager: names, settings and resource policies. Never the values.
aws secretsmanager list-secrets --query "SecretList[].{Name:Name,LastAccessed:LastAccessedDate,Rotation:RotationEnabled}" `
  --output json | Write-Evidence '3-secrets-list.json'
$secretIds = aws lambda get-function-configuration --function-name $Function --qualifier $Version `
  --query "Environment.Variables.APP_SECRETS_ID" --output text
foreach ($s in ($secretIds -split ',' | ForEach-Object { $_.Trim() } | Where-Object { $_ -and $_ -ne 'None' })) {
  $f = ($s -replace '^arn:.*:secret:', '') -replace '[/:]', '-'
  aws secretsmanager describe-secret --secret-id $s `
    --query "{Name:Name,KmsKeyId:KmsKeyId,RotationEnabled:RotationEnabled,LastAccessedDate:LastAccessedDate,LastChangedDate:LastChangedDate}" `
    --output json | Write-Evidence "3-secret-$f.json"
  aws secretsmanager get-resource-policy --secret-id $s --query "ResourcePolicy" --output text | Write-Evidence "3-secret-$f-policy.txt"
}

# 4. DynamoDB: time to live on every CAP table.
$tables = aws dynamodb list-tables --query "TableNames[?starts_with(@,'cap-')]" --output json | ConvertFrom-Json
$tables | ForEach-Object {
  $d = aws dynamodb describe-time-to-live --table-name $_ --query "TimeToLiveDescription" --output json | ConvertFrom-Json
  [pscustomobject]@{ Table = $_; TTL = $d.TimeToLiveStatus; Attribute = $d.AttributeName }
} | Format-Table -AutoSize | Out-String -Width 200 | Write-Evidence '4-ttl.txt'

# 5. CloudWatch log retention for every CAP function.
aws logs describe-log-groups --log-group-name-prefix /aws/lambda/cap- `
  --query "logGroups[].{Name:logGroupName,RetentionDays:retentionInDays}" --output table | Write-Evidence '5-log-retention.txt'

# 6. Root MFA, people's MFA and access keys, CloudTrail.
aws iam get-account-summary --query "SummaryMap.{RootMFA:AccountMFAEnabled,RootAccessKeys:AccountAccessKeysPresent}" `
  --output json | Write-Evidence '6-root.json'
$state = ''
for ($i = 0; $i -lt 10 -and $state -ne 'COMPLETE'; $i++) {
  $state = aws iam generate-credential-report --query State --output text
  if ($state -ne 'COMPLETE') { Start-Sleep -Seconds 3 }
}
$b64 = aws iam get-credential-report --query Content --output text
if ($LASTEXITCODE -eq 0 -and $b64) {
  ([Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($b64)) -split "`r?`n" | Where-Object { $_ }) | ConvertFrom-Csv |
    Select-Object user, password_enabled, mfa_active, access_key_1_active, access_key_1_last_used_date, access_key_2_active |
    Format-Table -AutoSize | Out-String -Width 200 | Write-Evidence '6-users.txt'
} else {
  'Credential report not available; run the script again in a minute.' | Write-Evidence '6-users.txt'
}
$trail = @()
$trail += aws cloudtrail describe-trails `
  --query "trailList[].{Name:Name,MultiRegion:IsMultiRegionTrail,LogFileValidation:LogFileValidationEnabled,HomeRegion:HomeRegion}" --output json
foreach ($t in (aws cloudtrail describe-trails --query "trailList[].TrailARN" --output json | ConvertFrom-Json)) {
  $trail += aws cloudtrail get-trail-status --name $t --query "{IsLogging:IsLogging,LatestDelivery:LatestDeliveryTime}" --output json
}
$trail | Write-Evidence '6-cloudtrail.json'

# 7. One day of the function's logs, and a scan for what must never be logged (security review 4.4).
# The IANA name works on Linux (CloudShell); Windows PowerShell 5.1 knows only the Windows name.
try   { $pacific = [TimeZoneInfo]::FindSystemTimeZoneById('America/Los_Angeles') }
catch { $pacific = [TimeZoneInfo]::FindSystemTimeZoneById('Pacific Standard Time') }
$local   = [DateTime]::ParseExact($LogDay, 'yyyy-MM-dd', [Globalization.CultureInfo]::InvariantCulture)
$start   = [DateTimeOffset]::new($local, $pacific.GetUtcOffset($local))
$logFile = "7-logs-$LogDay.json"
aws logs filter-log-events --log-group-name "/aws/lambda/$Function" `
  --start-time $start.ToUnixTimeMilliseconds() --end-time $start.AddDays(1).ToUnixTimeMilliseconds() `
  --query "events[].message" --output json | Write-Evidence $logFile
$log = Get-Content (Join-Path $outFull $logFile) -Raw
$patterns = [ordered]@{
  'JWT (eyJ...)'          = 'eyJ[A-Za-z0-9_-]{10,}'
  'Bearer token'          = 'Bearer\s+\S{10,}'
  'code/token in address' = '[?&](code|token|id_token|state)='
  'Private key'           = 'BEGIN [A-Z ]*PRIVATE KEY'
  'OpenAI-style key'      = 'sk-[A-Za-z0-9_-]{20,}'
  'Raw sub field'         = '"sub"\s*:'
}
$scan = @("Log lines scanned from $LogDay (Pacific). Every count should be 0.")
foreach ($p in $patterns.GetEnumerator()) { $scan += ('{0,-24} {1}' -f $p.Key, ([regex]::Matches($log, $p.Value)).Count) }
$scan | Write-Evidence '7-log-scan.txt'

Write-Host ''
Get-ChildItem $outFull | Select-Object Name, Length | Format-Table -AutoSize
Write-Host 'Before sending: skim each file, check 7-log-scan.txt is all 0, then share the folder with the reviewer only.'
