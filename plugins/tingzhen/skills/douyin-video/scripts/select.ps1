# Windows-only, single manual import. No service, browser automation or chat inspection.
[CmdletBinding()]
param([switch]$Check)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
Add-Type -AssemblyName System.Windows.Forms
$selector = [System.Windows.Forms.OpenFileDialog]::new()
try {
    $selector.Multiselect = $false
    $selector.CheckFileExists = $true
    $selector.DereferenceLinks = $false
    $selector.RestoreDirectory = $true
    $selector.Filter = 'MP4 or WebM (*.mp4, *.webm)|*.mp4;*.webm'
    $selector.Title = '听帧 | 请选择你从抖音保存的单个视频，取消即停止'
    $downloads = Join-Path ([Environment]::GetFolderPath('UserProfile')) 'Downloads'
    if (Test-Path -LiteralPath $downloads -PathType Container) { $selector.InitialDirectory = $downloads }
    if ($Check) { '{"status":"picker_available"}'; return }
    if ($selector.ShowDialog() -ne [Windows.Forms.DialogResult]::OK) {
        '{"status":"cancelled"}'
        return
    }
    $chosen = $selector.FileName
    if ([IO.Path]::GetExtension($chosen).ToLowerInvariant() -notin @('.mp4','.webm') -or
        -not (Test-Path -LiteralPath $chosen -PathType Leaf)) {
        '{"status":"unsupported_file"}'
        return
    }
    [PSCustomObject]@{status='ready';path=$chosen} | ConvertTo-Json -Compress
} finally { $selector.Dispose() }
