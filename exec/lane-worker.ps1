param(
  [Parameter(Mandatory = $true)]
  [string]$WorkspaceRoot
)

$ErrorActionPreference = 'Continue'
$ProgressPreference = 'SilentlyContinue'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
[Console]::InputEncoding = [Text.UTF8Encoding]::new($false)

$ProtocolOut = [Console]::Out
$ProtocolErr = [Console]::Error

$ResolvedRoot = [System.IO.Path]::GetFullPath($WorkspaceRoot).TrimEnd('\', '/')

function Test-WithinWorkspace([string]$CandidatePath) {
  if ([string]::IsNullOrWhiteSpace($CandidatePath)) { return $false }
  $full = [System.IO.Path]::GetFullPath($CandidatePath).TrimEnd('\', '/')
  if ($full.Equals($ResolvedRoot, [System.StringComparison]::OrdinalIgnoreCase)) { return $true }
  return $full.StartsWith($ResolvedRoot + [System.IO.Path]::DirectorySeparatorChar, [System.StringComparison]::OrdinalIgnoreCase)
}

$Runspace = [runspacefactory]::CreateRunspace()
$Runspace.Open()
$Runspace.SessionStateProxy.Path.SetLocation($ResolvedRoot) | Out-Null

function Write-Protocol([hashtable]$Payload) {
  $json = $Payload | ConvertTo-Json -Compress -Depth 6
  $ProtocolOut.WriteLine($json)
  $ProtocolOut.Flush()
}

try {
  while ($null -ne ($line = [Console]::ReadLine())) {
    if ([string]::IsNullOrWhiteSpace($line)) { continue }
    $request = $null
    try {
      $request = ConvertFrom-Json -InputObject $line
    } catch {
      Write-Protocol @{
        id = $null
        ok = $false
        exit_code = 1
        stdout = ''
        stderr = "INVALID_JSON_REQUEST: $($_.Exception.Message)"
        ms = 0
      }
      continue
    }

    if ($request.op -eq 'close') {
      Write-Protocol @{ id = $request.id; ok = $true; closed = $true }
      break
    }

    if ($request.op -eq 'ping') {
      $cwdNow = $Runspace.SessionStateProxy.Path.CurrentFileSystemLocation.Path
      Write-Protocol @{ id = $request.id; ok = $true; pid = $PID; cwd = $cwdNow }
      continue
    }

    if ($request.op -ne 'run') {
      Write-Protocol @{
        id = $request.id
        ok = $false
        exit_code = 1
        stdout = ''
        stderr = "UNKNOWN_OP: $($request.op)"
        ms = 0
      }
      continue
    }

    if ($request.cwd) {
      if (-not (Test-WithinWorkspace ([string]$request.cwd))) {
        Write-Protocol @{
          id = $request.id
          ok = $false
          denied = $true
          exit_code = 1
          stdout = ''
          stderr = "PATH_ESCAPE: cwd outside workspace root"
          ms = 0
        }
        continue
      }
      $Runspace.SessionStateProxy.Path.SetLocation([System.IO.Path]::GetFullPath([string]$request.cwd)) | Out-Null
    }

    $Runspace.SessionStateProxy.SetVariable('LASTEXITCODE', $null)
    $outSw = [System.IO.StringWriter]::new()
    $errSw = [System.IO.StringWriter]::new()
    $ps = [powershell]::Create()
    $ps.Runspace = $Runspace
    $sw = [Diagnostics.Stopwatch]::StartNew()

    $stdoutParts = [System.Collections.Generic.List[string]]::new()
    $stderrParts = [System.Collections.Generic.List[string]]::new()
    $exitCode = 0

    try {
      [Console]::SetOut($outSw)
      [Console]::SetError($errSw)

      $null = $ps.AddScript([string]$request.code)
      $outputObjects = $ps.Invoke()

      foreach ($item in $outputObjects) {
        if ($null -ne $item) {
          $stdoutParts.Add([string]$item)
        }
      }
      foreach ($info in $ps.Streams.Information) {
        if ($null -ne $info) {
          $stdoutParts.Add([string]$info)
        }
      }
      foreach ($errRec in $ps.Streams.Error) {
        if ($null -ne $errRec) {
          $stderrParts.Add([string]$errRec)
        }
      }

      $lastExit = $Runspace.SessionStateProxy.GetVariable('LASTEXITCODE')
      if ($ps.InvocationStateInfo.State -eq 'Failed') {
        $exitCode = 1
        if ($ps.InvocationStateInfo.Reason) {
          $stderrParts.Add($ps.InvocationStateInfo.Reason.Message)
        }
      } elseif ($null -ne $lastExit) {
        $exitCode = [int]$lastExit
      } elseif ($ps.HadErrors) {
        $exitCode = 1
      }
    } catch {
      $exitCode = 1
      $stderrParts.Add($_.Exception.Message)
    } finally {
      $sw.Stop()
      [Console]::SetOut($ProtocolOut)
      [Console]::SetError($ProtocolErr)
      $ps.Dispose()
    }

    $consoleOutText = $outSw.ToString().TrimEnd("`r", "`n")
    if ($consoleOutText.Length -gt 0) {
      $stdoutParts.Add($consoleOutText)
    }
    $consoleErrText = $errSw.ToString().TrimEnd("`r", "`n")
    if ($consoleErrText.Length -gt 0) {
      $stderrParts.Add($consoleErrText)
    }

    # Snap location back inside workspace root if script drifted outside.
    $afterCwd = $Runspace.SessionStateProxy.Path.CurrentFileSystemLocation.Path
    if (-not (Test-WithinWorkspace $afterCwd)) {
      $Runspace.SessionStateProxy.Path.SetLocation($ResolvedRoot) | Out-Null
      $afterCwd = $ResolvedRoot
    }

    $stdoutStr = ($stdoutParts -join "`n")
    $stderrStr = ($stderrParts -join "`n")

    Write-Protocol @{
      id = $request.id
      ok = ($exitCode -eq 0)
      exit_code = $exitCode
      stdout = $stdoutStr
      stderr = $stderrStr
      cwd = $afterCwd
      pid = $PID
      ms = [Math]::Round($sw.Elapsed.TotalMilliseconds, 3)
    }
  }
} finally {
  $Runspace.Dispose()
}
