param(
    [Parameter(Mandatory = $true)]
    [ValidateSet('install', 'uninstall')]
    [string]$Action,
    [string]$PluginsDirectory = (Join-Path $env:USERPROFILE '.gemini\config\plugins')
)

$ErrorActionPreference = 'Stop'

function Get-CustomNodeCommand([string]$manifestPath) {
    try {
        $command = (Get-Content -LiteralPath $manifestPath -Raw -Encoding UTF8 | ConvertFrom-Json).command
    } catch { return }
    if ($command -is [string] -and $command -match '^(?:[a-z]:[\\/]|[\\/]{2}[^\\/]+[\\/][^\\/]+[\\/])(?:.*[\\/])?node\.exe\z') {
        return $command
    }
}

function Set-InstalledSidecarCommand([string]$manifestPath, [string]$customNode) {
    if ($customNode) {
        $manifest = Get-Content -LiteralPath $manifestPath -Raw -Encoding UTF8 | ConvertFrom-Json
        $manifest.command = $customNode
        [IO.File]::WriteAllText($manifestPath, ($manifest | ConvertTo-Json -Depth 20) + [Environment]::NewLine, [Text.UTF8Encoding]::new($false))
        return
    }
    try {
        $wrapper = Get-Content -LiteralPath (Join-Path $env:APPDATA 'Antigravity\bin\agy-node.cmd') -Encoding UTF8 -Raw
    } catch {
        return
    }
    if ($wrapper -notmatch '(?im)^[ \t]*"(?<exe>(?:[a-z]:\\|\\\\)[^"\r\n]*\\Antigravity\.exe)"[ \t]+%\*[ \t]*\r?$') {
        return
    }
    $exe = $Matches.exe
    if ($exe -notmatch '[^\x00-\x7f]') { return }
    if (-not [IO.File]::Exists($exe)) { return }

    $loader = Join-Path $env:USERPROFILE '.gemini\antigravity\lib\node_modules\sidecar_sdk\register_loader.js'
    if (-not [IO.File]::Exists($loader)) { return }

    $manifest = Get-Content -LiteralPath $manifestPath -Raw -Encoding UTF8 | ConvertFrom-Json
    $manifest.command = $exe
    $manifest.args = @("--import=$(([uri]$loader).AbsoluteUri)") + $manifest.args
    if (-not $manifest.env) { $manifest | Add-Member -NotePropertyName env -NotePropertyValue ([pscustomobject]@{}) }
    $manifest.env | Add-Member -NotePropertyName ELECTRON_RUN_AS_NODE -NotePropertyValue '1' -Force
    [IO.File]::WriteAllText($manifestPath, ($manifest | ConvertTo-Json -Depth 20) + [Environment]::NewLine, [Text.UTF8Encoding]::new($false))
}

$pluginRoot = [IO.Path]::GetFullPath($PluginsDirectory).TrimEnd('\', '/')
$destination = [IO.Path]::GetFullPath((Join-Path $pluginRoot 'agy-prompt-enhancer'))

if ((Split-Path -Parent $destination) -ne $pluginRoot -or (Split-Path -Leaf $destination) -ne 'agy-prompt-enhancer') {
    throw "Invalid plugin destination: $destination"
}
if ((Test-Path -LiteralPath $destination) -and ((Get-Item -LiteralPath $destination -Force).Attributes -band [IO.FileAttributes]::ReparsePoint)) {
    throw "Plugin destination is a link. Remove it manually first: $destination"
}

if ($Action -eq 'uninstall') {
    if (Test-Path -LiteralPath $destination) {
        Remove-Item -LiteralPath $destination -Recurse -Force
        Write-Host "已从 $destination 卸载 agy-prompt-enhancer（配置数据保留在 sidecar_data）。"
    } else {
        Write-Host "未找到已安装的插件：$destination"
    }
    exit 0
}

$source = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '..\plugin')).Path
if (-not (Test-Path -LiteralPath (Join-Path $source 'plugin.json'))) {
    throw "缺少插件清单文件：$source\plugin.json"
}

$installedSidecar = Join-Path $destination 'sidecars\prompt_enhancer\sidecar.json'
$customNode = Get-CustomNodeCommand $installedSidecar
New-Item -ItemType Directory -Path $destination -Force | Out-Null
$marker = Join-Path $destination '.update-in-progress'
Set-Content -LiteralPath $marker -Value 'Updating agy-prompt-enhancer' -Encoding ASCII
try {
    & robocopy.exe $source $destination /MIR /XJ /XF .update-in-progress /NFL /NDL /NJH /NJS /NP /R:2 /W:1 | Out-Null
    if ($LASTEXITCODE -ge 8) {
        throw "插件复制失败（robocopy 退出码 $LASTEXITCODE）。"
    }
    Set-InstalledSidecarCommand $installedSidecar $customNode
} finally {
    Remove-Item -LiteralPath $marker -Force -ErrorAction SilentlyContinue
}

Write-Host "已安装/更新 agy-prompt-enhancer 到 $destination"
Write-Host "首次安装请在 Antigravity 的 Plugins 面板中启用「提示词增强」。"
exit 0
