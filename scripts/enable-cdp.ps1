param(
    [switch]$Undo
)

$ErrorActionPreference = 'Stop'
$flag = '--remote-debugging-port=0'

# 收集桌面、开始菜单和任务栏中的 Antigravity 快捷方式
$searchRoots = @(
    [Environment]::GetFolderPath('DesktopDirectory'),
    [Environment]::GetFolderPath('CommonDesktopDirectory'),
    (Join-Path ([Environment]::GetFolderPath('Programs')) ''),
    (Join-Path ([Environment]::GetFolderPath('CommonPrograms')) ''),
    (Join-Path $env:APPDATA 'Microsoft\Internet Explorer\Quick Launch\User Pinned\TaskBar')
) | Where-Object { $_ -and (Test-Path -LiteralPath $_) }

$shortcuts = [System.Collections.Generic.List[string]]::new()
$seen = [System.Collections.Generic.HashSet[string]]::new([System.StringComparer]::OrdinalIgnoreCase)

foreach ($root in $searchRoots) {
    Get-ChildItem -LiteralPath $root -Filter 'Antigravity*.lnk' -Recurse -ErrorAction SilentlyContinue | ForEach-Object {
        if ($seen.Add($_.FullName)) {
            $shortcuts.Add($_.FullName)
        }
    }
}

if ($shortcuts.Count -eq 0) {
    Write-Host '没有找到 Antigravity 快捷方式。请手动找到桌面或开始菜单快捷方式，在「属性 -> 目标」末尾添加 --remote-debugging-port=0。'
    exit 0
}

$shell = New-Object -ComObject WScript.Shell

foreach ($lnkPath in $shortcuts) {
    try {
        $sc = $shell.CreateShortcut($lnkPath)
        $target = [string]$sc.TargetPath
        if (-not $target -or ([IO.Path]::GetFileName($target) -ne 'Antigravity.exe')) {
            continue
        }

        $args = [string]$sc.Arguments
        if ($Undo) {
            if ($args -match '(?i)(?:^|\s)--remote-debugging-port=\d+(?=\s|$)') {
                $nextArgs = ($args -replace '(?i)(?:^|\s)--remote-debugging-port=\d+(?=\s|$)', ' ').Trim()
                $sc.Arguments = $nextArgs
                $sc.Save()
                Write-Host "已移除调试参数：$lnkPath"
            } else {
                Write-Host "未设置调试参数（无需还原）：$lnkPath"
            }
            continue
        }

        if ($args -match '(?i)(?:^|\s)--remote-debugging-port=') {
            Write-Host "已设置：$lnkPath"
            continue
        }

        $sc.Arguments = if ([string]::IsNullOrWhiteSpace($args)) { $flag } else { "$args $flag" }
        $sc.Save()
        Write-Host "已更新：$lnkPath"
    } catch {
        Write-Host "无法修改（请用管理员 PowerShell 重试）：$lnkPath"
    }
}

exit 0
