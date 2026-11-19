# 把重启动作从当前进程树里摘出去跑。
#
# 首选不是这个：restart-service.ps1（走 WinSW、带通知与计划内重启记号；提权壳里能跑，见 2026-11-19）。
# 这个留作兑底：服务卡住、sc.exe 用不了时手动拉一个直连进程，代价是绕过了 WinSW（服务会停在 STOPPED）。
#
# 为什么需要这个包装：手机 pi 会话本身就是 pi-gateway 的孙子进程
# （pi-gateway -> pi --mode rpc -> 我的工具调用）。scripts/restart-gateway.ps1 的第一步
# 就是杀掉占用 33336 的那个进程，也就是我自己；如果把它当子进程跑，它会在走到
# Start-Process 之前跟我一起被杀掉，网关就停在「监听已死、新进程没起来」的半死状态。
# Win32_Process.Create 拉起的进程父级是 WMI Provider Host（svchost），不受我们死活影响。
#
# 用法：powershell.exe -NoProfile -ExecutionPolicy Bypass -File scripts/restart-detached.ps1
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$target = Join-Path $root 'scripts\restart-gateway.ps1'
$cmd = "powershell.exe -NoProfile -ExecutionPolicy Bypass -File `"$target`""
$r = Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments @{ CommandLine = $cmd }
Write-Output "ReturnValue=$($r.ReturnValue) PID=$($r.ProcessId)"
Write-Output "CommandLine=$cmd"
Write-Output "重启过程写在 $root\logs\restart.log；起来之后手机页面会自动重连（网关会切回绑定的入口会话）。"
