# 把 verify-newdir 从网关进程树里摘出去跑（见 scripts/verify-newdir.mjs 头注释）。
# 用 Invoke-CimMethod Win32_Process.Create：新进程挂在 WMI Provider Host 下，
# 不受当前这个 pi 会话（以及它所属的网关服务）的生命周期影响。
$r = Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments @{
    CommandLine = 'cmd.exe /c ""G:\code\2TOOL\pi-gateway\scripts\run-verify-newdir-detached.cmd""'
}
"ReturnValue=$($r.ReturnValue) PID=$($r.ProcessId)"
