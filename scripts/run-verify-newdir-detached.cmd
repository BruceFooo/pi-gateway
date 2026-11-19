@echo off
rem 把 scripts/verify-newdir.mjs 从网关进程树里摘出去跑（见该脚本头注释：它会改入口绑定，
rem 在手机 pi 会话里直接跑会把当时正在跑的 bash 抽掉）。
rem 用法：powershell -NoProfile -Command "Get-CimInstance Win32_Process -Filter \"Name='cmd.exe'\" -PropertyName CommandLine @{Expression='cmd.exe /c \"\"G:\code\2TOOL\pi-gateway\scripts\run-verify-newdir-detached.cmd\"\"';Position=0}"
rem 结果写 logs/verify-newdir.out.log，下一轮自己读。
cd /d G:\code\2TOOL\pi-gateway
rem WMI 开出来的进程不继承本会话的 PATH（pi 的 node 是 C:\node\aliases\default 里的 shim），
rem 不补这一行就是 'node' is not recognized（实测 exit=9009）。
set "PATH=C:\node\aliases\default;%PATH%"
echo ==== %DATE% %TIME% ==== > logs\verify-newdir.out.log
node scripts\verify-newdir.mjs >> logs\verify-newdir.out.log 2>&1
echo exit=%ERRORLEVEL% >> logs\verify-newdir.out.log
