# SPDX-License-Identifier: GPL-3.0-or-later
# notify-click.ps1 - protocol forwarder for a `dsh-notify:` toast click.
#
# This script is the only code the Windows shell runs when a toast is clicked.
# It receives exactly one argument, the URI the shell was asked to open, and
# treats it as data: the scheme is checked, the target is restricted to a
# loopback activation endpoint, and the capability token is forwarded with a
# single HTTP POST. It never invokes another process and never writes the URI
# or the token to stdout, stderr, or a log file.
#
# Canonical URI shape (Windows stays out of the host port):
#
#   dsh-notify:http://127.0.0.1:<port>/dnotify/activate?t=<token>
#
# The origin may be overridden for diagnostics with the environment variable
# DSH_DDN_ACTIVATE_BASE (for example http://127.0.0.1:<port>). Only the port
# and the loopback host are taken from it; the path and the token still come
# from the URI, and the host must still be 127.0.0.1.
#
# Any page can invoke this protocol with any loopback port, so the host also
# records the port it listens on in %LOCALAPPDATA%\dsh-desktop-notify\activate-port.
# When that file exists, the URI port must match it: a page cannot make this
# script POST a token to a port the host never issued.
#
# A failure writes one fixed reason to stderr and exits 1: no dialog, no
# browser fallback, no retry. The host owns the click plan, including opening
# a deep link, so this script must not open anything itself.

$ErrorActionPreference = 'Stop'
$scheme = 'dsh-notify:'
$maxUriLength = 4096
$maxTokenLength = 2048
$activatePath = '/dnotify/activate'

function Fail([string]$reason) {
  [Console]::Error.WriteLine('dsh-notify: ' + $reason)
  exit 1
}

try {
  if ($args.Count -lt 1) { Fail 'missing-uri' }
  $raw = [string]$args[0]
  if ($raw.Length -eq 0 -or $raw.Length -gt $maxUriLength) { Fail 'uri-length' }
  # A legal URI cannot contain a control character; rejecting them also keeps
  # a hostile URI out of any future diagnostic line.
  if ($raw -match '[\x00-\x1F\x7F]') { Fail 'uri-control-char' }
  if (-not $raw.StartsWith($scheme, [System.StringComparison]::OrdinalIgnoreCase)) { Fail 'scheme' }

  $inner = $raw.Substring($scheme.Length)
  $parsed = $null
  if (-not [uri]::TryCreate($inner, [System.UriKind]::Absolute, [ref]$parsed)) { Fail 'target-uri' }
  if (-not $parsed.Scheme.Equals('http', [System.StringComparison]::OrdinalIgnoreCase)) { Fail 'target-scheme' }
  # The host only ever listens on loopback; a URL naming any other host is not
  # a valid target for this capability, even if it looks equivalent.
  if (-not $parsed.Host.Equals('127.0.0.1', [System.StringComparison]::Ordinal)) { Fail 'target-host' }
  if ($parsed.IsDefaultPort -or $parsed.Port -lt 1 -or $parsed.Port -gt 65535) { Fail 'target-port' }
  if ($parsed.AbsolutePath -ne $activatePath) { Fail 'target-path' }

  $query = $parsed.Query
  if ($query.Length -lt 3 -or -not $query.StartsWith('?t=', [System.StringComparison]::Ordinal)) {
    Fail 'target-query'
  }
  $token = $query.Substring(3)
  # The activation route accepts only the token; extra parameters would make
  # this forwarder disagree with the host's parsed request.
  if ($token.Contains('&')) { Fail 'target-query' }
  if ($token.Length -gt $maxTokenLength) { Fail 'target-token' }
  if (-not ($token -cmatch '^[A-Za-z0-9._~-]+$')) { Fail 'target-token' }

  $base = $parsed
  $override = [string]$env:DSH_DDN_ACTIVATE_BASE
  if ($override.Length -gt 0) {
    if ($override.Length -gt 2048) { Fail 'base-length' }
    $base = $null
    if (-not [uri]::TryCreate($override, [System.UriKind]::Absolute, [ref]$base)) { Fail 'base-uri' }
    if (-not $base.Scheme.Equals('http', [System.StringComparison]::OrdinalIgnoreCase)) { Fail 'base-scheme' }
    if (-not $base.Host.Equals('127.0.0.1', [System.StringComparison]::Ordinal)) { Fail 'base-host' }
    if ($base.IsDefaultPort -or $base.Port -lt 1 -or $base.Port -gt 65535) { Fail 'base-port' }
  }

  $port = $base.Port
  if ($override.Length -eq 0) {
    $localAppData = [string]$env:LOCALAPPDATA
    if ($localAppData.Length -gt 0) {
      $portFile = Join-Path $localAppData 'dsh-desktop-notify\activate-port'
      if ([System.IO.File]::Exists($portFile)) {
        $recorded = ''
        try { $recorded = ([System.IO.File]::ReadAllText($portFile)).Trim() } catch { Fail 'target-port-mismatch' }
        if (-not ($recorded -cmatch '^[0-9]{1,5}$')) { Fail 'target-port-mismatch' }
        $recordedPort = [int]$recorded
        if ($recordedPort -lt 1 -or $recordedPort -gt 65535) { Fail 'target-port-mismatch' }
        # The host only trusts the port it wrote; a stale or forged URI port is
        # refused instead of sending the token somewhere else on loopback.
        if ($recordedPort -ne $parsed.Port) { Fail 'target-port-mismatch' }
        $port = $recordedPort
      }
    }
  }

  $target = 'http://127.0.0.1:' + $port + $activatePath + '?t=' + $token
  try {
    $request = [System.Net.WebRequest]::Create($target)
    $request.Method = 'POST'
    $request.ContentType = 'application/json'
    # A token must not be sent through a system proxy, even one configured for
    # loopback-looking hosts.
    $request.Proxy = [System.Net.GlobalProxySelection]::GetEmptyWebProxy()
    $request.Timeout = 5000
    $request.ReadWriteTimeout = 5000
    $body = [System.Text.Encoding]::UTF8.GetBytes('{}')
    $request.ContentLength = $body.Length
    $stream = $request.GetRequestStream()
    $stream.Write($body, 0, $body.Length)
    $stream.Close()
    $response = $request.GetResponse()
    $response.Close()
  } catch {
    # The exception message can contain the token-bearing URL; never print it.
    Fail 'request-failed'
  }
  exit 0
} catch {
  Fail 'unexpected'
}
