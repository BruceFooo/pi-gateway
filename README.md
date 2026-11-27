# pi-gateway

让手机（企业微信 + 浏览器）远程驱动本机 **pi** 编码代理：文字/图片进、文字+图片回、
危险操作前先确认、可排队、可定时、可切换/改名会话。

- 网关端口 `33336`，WebSocket 路径 `/pi/ws?token=<token>`，健康检查 `GET /healthz`。
- 前端页面在 distrisched 的 admin 子应用：`https://<UI域名>/admin/#/pi`（本地 `npm run dev` 后走 `/pi` 代理）。
- 当前状态：**已上线（2026-11-16）**。手机走 `https://<UI域名>/admin/#/pi` →
  <云端服务器> nginx → frp 隧道（remotePort 33336）→ 本机 Windows 服务 `pi-gateway`。
  文字/图片/确认卡/企业微信推送均已实测通过（见「上线与回滚」）。

## 数据流总览

```mermaid
flowchart TB
    subgraph MOBILE["手机端"]
        PHONE["手机浏览器<br/>distrisched admin → #/pi<br/>（文字/图片、确认卡、队列/定时、会话管理）"]
        WX["企业微信<br/>（textcard 通知 / 确认提醒）"]
    end

    subgraph CLOUD["云端服务器"]
        NGINX["nginx :443<br/>location ^~ /pi/ → 127.0.0.1:33336"]
        FRPS["frps（remotePort 33336）"]
        CENTER["task_center<br/>POST /ui/api/pi/notify"]
        NGINX --- FRPS
    end

    subgraph LOCAL["本机 Windows"]
        FRPC["frpc 隧道"]
        subgraph GW["pi-gateway 服务（127.0.0.1:33336）"]
            WS["gateway.mjs + ws.mjs<br/>WS 编排：会话/队列/确认/图片/通知"]
            HTTP["server.mjs<br/>/healthz · /pi/media · /pi/pages"]
            SCHED["scheduler.mjs<br/>队列 + 定时任务 → state/queue.json"]
            SESS["session.mjs<br/>读写 pi 的 sessions/*.jsonl"]
            PAGES["pages.mjs<br/>发布 pages/ · stripForInline 去脚本"]
            NOTIFY["notify.mjs<br/>企业微信推送（X-Pi-Token）"]
            RPC["pi-rpc.mjs<br/>子进程管理 · 断线自动重启"]
        end
        PI["pi --mode rpc 子进程<br/>（每会话一个，JSONL stdin/stdout）"]
        MEDIA[("media/<br/>手机图片")]
        PGDIR[("pages/<br/>已发布 HTML 页")]
    end

    PHONE -- "WSS /pi/ws?token=…<br/>chat_send / 确认 / 排队 / 会话指令" --> NGINX
    PHONE -- "POST /pi/media（multipart，带 token）" --> NGINX
    NGINX --> FRPS --> FRPC
    FRPC --> WS
    FRPC --> HTTP
    HTTP --> MEDIA
    HTTP --> PGDIR
    WS --> SCHED
    WS --> SESS
    WS --> PAGES --> PGDIR
    WS --> NOTIFY
    NOTIFY -- "HTTPS" --> CENTER --> WX
    WS -- "命令（JSONL stdin）" --> RPC
    RPC -- "事件/回答（JSONL stdout）" --> WS
    RPC <--> PI
    WS -- "事件流 user_message / agent_* / page_ready / queue / 确认卡" --> PHONE
    HTTP -- "GET /pi/pages/…?token（iframe 内嵌）" --> PHONE
    HTTP -- "GET /pi/media/<file>" --> PHONE
```

- 正向：手机 → nginx/frp → 网关 → `pi` 子进程；反向：事件流原路回手机，通知走 task_center → 企业微信。
- 页面双通道：`[[PI_PAGE:…]]` / 正文本机 `.html` 路径 → `pages/` 发布 → `page_ready{url}` → 手机 iframe；`[[PI_CONFIRM:…]]` 命中 → 确认卡（手机 + 企业微信）→ `approval_resolve` 回答排新任务。

## 目录

```
index.js            入口
src/gateway.mjs     WebSocket 协议、会话/队列/确认/图片/通知编排
src/scheduler.mjs   队列 + 定时任务（tick/minRunMs/hardTimeoutMs、cronPatch）
src/server.mjs      HTTP：/healthz、/pi/media、图片上传、企业微信通知推送
src/pi-rpc.mjs      本机 pi 子进程（--mode rpc）客户端，断线自动重启
src/session.mjs     会话列表/改名/绑定入口会话/按指定目录新建会话（读 pi 的 sessions/*.jsonl）
src/protocol.mjs    消息名与字段约定
src/paths.mjs       包根路径、state/、media/
config/config.json  端口、token、超时、通知等（见下）
state/queue.json    队列与定时任务持久化
media/              手机发来的图片（GET /pi/media/<file>）
logs/gateway.log    网关日志
scripts/            重启脚本 + 全部自测脚本
```

## 启动 / 重启

```powershell
# 生产常驻：Windows 服务（WinSW，配置 service/pi-gateway.xml，显示名 Pi Gateway）
# ⚠ 用这个，不要手打 sc.exe stop && sc.exe start：
powershell -NoProfile -ExecutionPolicy Bypass -File scripts/restart-service.ps1
# 要等手机上这一轮回答发完再重启，就加 -DelaySec 75
powershell -NoProfile -ExecutionPolicy Bypass -File scripts/restart-service.ps1 -DelaySec 75
# 服务态日志：logs/service/pi-gateway.out.log / .err.log / .wrapper.log；重启动作日志 logs/restart-service.log

# 手动跑（开发调试用；同样会先杀掉 33336 监听者 + 残留的 pi --mode rpc 孤儿进程）
powershell -NoProfile -ExecutionPolicy Bypass -File scripts/restart-gateway.ps1
```

**为什么必须用 `restart-service.ps1`（2026-11-16 踩坑实录）**：`sc.exe stop pi-gateway` 只结束 WinSW 包装进程，
它起的 `node index.js` 子进程**不会被杀**，变成孤儿继续占着 33336；接着 `sc.exe start` 起的新实例因
EADDRINUSE 崩掉，服务变 `STOPPED / WIN32_EXIT_CODE 1067（进程意外终止）`，而端口上跑的还是**旧代码**的旧进程。
当时的表象是：手机上点「页面」按钮报 `未知指令： page_list`，`/healthz` 的 `uptimeSec` 还是 4 小时。
脚本在 stop 之后按端口清理孤儿（连带它起的 `pi --mode rpc` 子进程），再 start，并在结尾自动验：
`sc query` 应为 RUNNING、`/healthz` 的 `uptimeSec` 应变小、`GET /pi/pages/__probe__.html` 不带令牌应返 **401**
（404 = 跑的还是旧代码）。**注意这会掐断当前 pi 会话**（会话是网关起的子进程），跑之前先跟手机上的人打招呼
或用 `-DelaySec`。

服务是 `service/pi-gateway.xml` 生成的（`scripts/make-service-xml.ps1`），**安装时把 PATH 快照写死在
xml 里**：node 或 pi 的路径变了，要重跑生成脚本并 `sc.exe delete pi-gateway` + 重新 install（需管理员）。
非管理员的远程会话里 `Restart-Service pi-gateway` 会因 `NonInteractive` 失败，用上面的 `sc.exe`。
装服务的提权一次性脚本是 `scripts/elevated-setup.ps1`（自带健康检查失败 → 自动卸载回滚）。

仓库里 **不含** `service/pi-gateway.exe`（WinSW 启动器，18MB 官方二进制，已 gitignore）：新机器上从
WinSW 的 releases 下 `WinSW-x64.exe` 改名成 `service/pi-gateway.exe` 即可，xml 由 `scripts/make-service-xml.ps1` 生成。
同样不含 `config/config.json`（真实令牌）——从 `config/config.example.json` 拷一份再填。

不要从 bash 里 `nohup node index.js &`：那样起的进程继承控制台，shell 一退就 SIGTERM。
脚本的 stdout 也不要接管道（PowerShell 会挂）。启动后 6 秒内 `healthz` 应返回
`{"ok":true,"protocol":1,...,"pi":{"connected":true,...},"notify":{...}}`。

## 配置（config/config.json 中真实生效的键）

| 键 | 值 | 作用 |
|---|---|---|
| `port` | 33336 | WS/HTTP 端口 |
| `token` | （见文件） | 连接与图片上传的鉴权 token |
| `autoRestart` | true | pi 子进程退出后自动重启 |
| `approvalTimeoutMs` | 900000 | 确认卡 15 分钟无回答自动过期 |
| `longRunNotifyMs` | 600000 | 单轮超过 10 分钟推一次「还在跑」 |
| `retentionHours` | 48 | state/media 里旧条目的保留时长 |
| `maxImagesPerMessage` / `maxImageBytes` | 4 / 8388608 | 单条消息图片限制 |
| `notify.centerUrl` | `https://<CENTER域名>` | 企业微信通知经 distrisched center 的 `/ui/api/pi/notify` |

本地自测通知链路：起 `node scripts/notify-stub.mjs`（监听 127.0.0.1:33399），
用环境变量 `PI_NOTIFY_CENTER_URL` 指过去，`GET /hits` 看收到的 payload。

## 真实域名和服务器路径放哪（脱敏约定，2026-11-17）

本仓库**不写真实基础设施信息**。文档里出现的 `<UI域名>` `<服务器根>` `<SSH 目标>` `<frps 端口>` 这类尖括号都是占位符。

| 里面有什么 | 文件 | 入库? |
|---|---|---|
| 网关运行时配置（端口、token、`publicUrl`、`notify.centerUrl`、pi 入口与 `cwd`） | `config/config.json` | ❌ `.gitignore` |
| 部署/回滚用的清单（SSH 目标、域名、服务器路径、备份文件名、本机路径） | `config/deploy.local.json` | ❌ `.gitignore` |
| 占位符 ↔ 真实值对照表、上线备份名等运维事实 | `OPERATIONS.local.md`、`README.local.md`、`DESIGN.local.md`（`*.local.md`） | ❌ `.gitignore` |
| 线上 nginx 站点配置的**本机副本**（含域名、证书路径、日志路径） | `nginx/` | ❌ `.gitignore`（且它不是线上镜像，**别整份推上去**） |
| 清单模板 | `config/deploy.example.json` | ✅ 抄成 `config/deploy.local.json` 再填真值 |

脚本一律从清单取值，**缺文件或有 `CHANGE-ME` 占位值就直接报错退出，不猜默认**：

```bash
# sh：展平成 SSH_HOST / SERVER_UI_ROOT / DOMAINS_CENTER … 环境变量
eval "$(node scripts/deploy-config.mjs --sh)"
node scripts/deploy-config.mjs --get server.nginxVhost   # 读单个键
```

```powershell
# ps1：同一份清单，PowerShell 5.1 / 7 都能用
. scripts/deploy-config.ps1; $d = Get-DeployConfig; $d.server.nginxVhost
```

例外：`scripts/server-apply-pi-nginx.sh` / `server-apply-pi-token.sh` 在**服务器**上跑，那里没有 node，
所以改成**必填环境变量**（`VHOST` / `NGINX_CONF` / `F` …），调用写法在各自文件头注释里。
新增要落地的路径就加进 `config/deploy.local.json`（顺手在 `config/deploy.example.json` 加同名占位键），别在脚本里写死。

## 协议要点（改客户端前必读）

- 事件信封是 `{type:'event', event:'<名字>', ...payload}`，**payload 展平在顶层**，
  不是 `event:<名字>` 那种字段；连接后网关主动推 `ready{boundSessionId,activeSessionId,state,lastSeq,pi}`。
- 响应按请求 `id` 配对，因此**目标 id 一律用专用字段**，不能占用 `msg.id`：
  `queue_remove{entryId}`、`cron_update{cronId,patch}`、`cron_run{cronId}`、
  `approval_resolve{approvalId,value}`（旧字段 `msg.id` 仍作为回退，但前端已不再用）。
- `chat_send` 的入队回执 id 在 `data.queued`；`agent_settled` 载荷只有 `{aborted,state}`，**没有 runId**，
  所以「一轮结束」只能靠时序判定。
- 图片：`POST /pi/media`（multipart，带 token）→ `chat_send{images:[...]}`；
  回程 `user_message` 带附件 url，可在 `/pi/media/<file>` 取回。
- 会话类指令：`session_list`（回 `sessions[]` + `dirs[]`）、`session_switch{sessionId|null}`、
  `session_new{name?,dir?}`、`session_rename{sessionId,name}`、`session_fork{entryId?}`、
  `session_transcript{sessionId,before?}`、`session_set_entry{sessionId?}`。
- **入口会话不再自动跟随**（以前手机上新建/切一个会话，固定入口就被拐走了）。
  要换入口只能显式 `session_set_entry{sessionId|null}`（null/省略 = 当前活跃会话）；`session_new` 也不动入口。
  手机上明确选定过的会话不算跟随时机，只有会话文件自己被换（pi 压缩 fork）才跟。
- **新建会话可以指定工作目录**：`session_new{dir:"G:/code/..."}`。pi RPC 没有 cwd 这个概念
  （`new_session` 只有 `parentSession`），网关的作法是：先编一个只含文件头的 `.jsonl`
  （`{"type":"session","version":3,"id":<uuid>,"timestamp":...,"cwd":<目标目录>}`，Windows 上 cwd 用反斜杠），
  再 `switch_session` 到它 —— pi 读文件头的 cwd 重建服务，实测 RPC `bash pwd` 就落在该目录（`scripts/probe-newdir.mjs`）。
  目录下拉框的数据源是 `session_list.dirs`（按已有会话文件头的 cwd 去重、按最近活动排序），所以不依赖目录名编码规则；
  只有目标目录从未开过会话时才走 `SessionStore.encodeCwd` 新建子目录。

## 任务生命周期（状态机）

```mermaid
stateDiagram-v2
    direction LR
    state "排队（state/queue.json）" as Q
    state "执行中（pi run）" as R
    state "原生审批（阻塞）" as A
    state "完成" as D
    state "确认卡（不阻塞）" as C
    [*] --> Q : chat_send / cron 到点 / 确认回答<br/>queue_changed 推送
    Q --> R : 网关空闲（isBusy=false）即出队<br/>hardTimeoutMs 强制收尾
    Q --> [*] : queue_remove
    R --> R : PI_PAGE 标记 / 正文本机 html 路径<br/>→ pages/ 发布 + page_ready
    R --> A : pi 扩展 approval_request<br/>runState=waiting_approval
    A --> R : approval_resolve
    R --> [*] : error / timeout（hardTimeoutMs）
    R --> D : agent_settled + pi 空闲<br/>（minRunMs 防上一轮误判）
    D --> [*] : done
    D --> C : 末行 PI_CONFIRM 标记<br/>→ 手机 + 企业微信（15 分钟超时）
    C --> Q : 回答自动排一轮新任务
    C --> [*] : 超时按取消处理
```

两种确认要分清：**原生审批**（pi 扩展的 `approval_request`）阻塞队列、进 `approvals`；
**标记确认**（`[[PI_CONFIRM:…]]`）在回答结束后才出现，不阻塞，回答会排一轮新任务。

## 危险操作确认（标记协议）

pi 1.5.2 没有原生「危险命令审批」，所以约定由模型在回复末行输出：

```
[[PI_CONFIRM:要执行 rm -rf ./dist 吗|继续|取消]]
```

网关在每轮 `agent_settled` 后扫描并剥掉标记（`#titleOf`/前端 `cleanText()` 同样剥离），
生成确认卡推给手机 + 企业微信（`kind:'approval'`，正文里带「可选：A / B / C」）；回答会排一轮**新任务**送回模型。
模型确认**不进** `approvals`、不参与 `isBusy()`——否则一个已结束的 run 会把队列卡到 15 分钟超时。
标记是否出现取决于模型，脚本失败先重跑一次再判定。

**匹配规则（`src/markers.mjs`，两个标记都一样）**：标记必须**独占一行**（允许 markdown 列表/引用前缀与首尾空白），
并且**不在代码块 / 行内代码里**；命中不了时只写一行日志（`[confirm] 检测到 PI_CONFIRM，但标记没有独占一行…已忽略`）。
例外：整行就是标记、只是**缺了收尾 `]]`**（模型真的会打漏，2026-11-16 实录）时按行尾自动闭合，日志会记一行「标记缺 ]]，已按行尾自动闭合」。

> 2026-11-16 事故：一条「手机 pi 使用指南」回复把两个标记当文档示例写在行内代码里，旧的正则在整段正文全文匹配，
> 结果示例被真的执行了——弹出问题为「问题」、选项为「选项A/选项B」的确认卡（微信里看不到选项，用户只能照抄），
> 同时 `[[PI_SESSION:new]]` 示例真的新开了一个会话（上下文全丢）。回归见 `scripts/verify-markers.mjs`。
> 所以模型侧的护栏也写进了入口简报（`ENTRY_BRIEF` 第 6 条）：讲解协议时不要原样输出标记，改成 `PI_CONFIRM(…)` 这种非触发写法或放进代码块。

## 本机 HTML 页面发布（`[[PI_PAGE:…]]`，2026-11-16 新增）

模型（例如 `answer-me-with-html` 技能）写完一个本机 HTML 解释页后，在回复末行单独输出：

```
[[PI_PAGE:C:\path\to\explain.html|调度原理]]
```

网关在 `agent_settled` 后扫描（`#scanPageMarker()`，匹配规则与其它标记一样：独占一行、不在代码里），
把文件**复制**进 `pages/` 并发 `page_ready` 事件（`{name,url,title,bytes,at}`）；
手机 `PiConsole` 会把这一页**直接嵌在回答里**：一个 `sandbox` 的 `iframe` 加载去脚本预览版，旁边一个「完整页↗」（新窗口）。
工具条上另有一个「页面(N)」面板（`page_list`）：翻旧页不用往上划很久的回答——面板按发布时间倒序列出 `pages/` 里的页，
一行两个动作：「跳到回答」（`revealPage()`：在时间线里找 `pageOf()` 对上那一行，`foldOverride` 解开折叠、
`getElementById('ln-<id>').scrollIntoView()` 滚过去并闪一下勾边）与「看整页」（开一个 92% 高的浮层再嵌一份）；
历史按字节分页（默认只给最近 512KB），所以那一发可能已在窗口外：面板会标出来（「回答在更早的历史里」），
按钮变成「往前翻找」，`revealPage()` 自己调 `loadEarlier()` 往前翻（上限 8 页）再跳；翻到头还没有就直说
（toast「历史里没有这一发」），不再静默退化成开浮层。分页协议见 DESIGN.md 第 13 节（`session_transcript` 的 `before`/`cursor`/`hasMore`）。
卡片形式（`target=_blank`）已删——新标签在企业微信里会被拦，就是当时那个「点了没反应」。
这样不需要给技能加「起 HTTP 服务」的提示词，也不会让解释页的 `fetch` 跨域打网关。

- **URL**：`/pi/pages/<slug>-<sha8>.html?token=<网关令牌>`。哈希取**源路径**的 sha1 前 8 位 ⇒ 同一个文件重发覆盖同一个 URL（页面只反映最新状态），不同目录同名文件不会互相顶掉，URL 也不泄露本机目录。
- **两种形态**：`?inline=1` 是回答里嵌的那一份，服务端 `stripForInline()` 剔掉 `<script>` / `<link rel=stylesheet|preload|prefetch>` / `meta http-equiv=refresh` / 标签里的 `on*=` 内联事件，CSP 再加 `script-src 'none'; connect-src 'none'; form-action 'none'; base-uri 'none'`；不带 `inline` 是原始完整页（脚本可用）只给新窗口。**为什么内嵌这一路必须去脚本**：`iframe` 的 src 带令牌，同源页内脚本能拿它去连 `/pi/ws`；剔干后这一路只剩「显示」。前端又给 `sandbox=""`（不给 `allow-scripts` / `allow-same-origin`）双保险。实测 TCP 那一页 162KB → 去脚本 84KB。
- **访问控制**：走 `/pi/` 那条 nginx 规则（不用改 nginx）；要令牌（`?token=` 或 `x-pi-token`）；响应头 `cache-control: no-store`、`x-content-type-options: nosniff`、`referrer-policy: no-referrer` + CSP（页内脚本/内联样式可用，外联资源与 `fetch` 被 `default-src 'none'` 拦掉）。
- **安全边界（重要）**：页面与本控制台**同源**，能读 localStorage 里的令牌、能调同站接口。所以 `pages.mjs` **只接受本机自己生成/修改的 `.html`**（拒绝远程抓来的 HTML），单文件默认上限 2MB（`maxPageBytes` 可配），保留 `pageRetentionHours`（默认 14 天）后自动清；`pages/` 已进 `.gitignore`（生成的解释页不是源码）。
- 标题优先级：标记里写的 > 页面自己的 `<title>` > 文件名。
- 发布失败只写日志 + 一条 `notice`（`[pages] 发布失败：文件不存在：…`），不影响本轮回答。

### 正文里的本机路径也算（2026-11-19，为了不再被 skill 更新静打掉）

上面那一套之所以会“修好了又坏”：页面能不能到手机，原本**完全取决于模型有没有写那个标记**，而标记写法写在 skill 里。
11-19 更新过的 `answer-me-with-html` 只让模型回 `[标题](file:///…/news.html)`，标记一次都没写过 ⇒ 手机上又是一行裸文本（用户问「是不是 skill 更新影响的」，就是这条）。
同时手机端 `admin/tools/mdLite.ts` 只把 `http(s)` 链接变成 `<a>`，所以 `file://` 这种链接连括号都原样显示。两处都不应该依赖提示词，所以各加了一层与 skill 无关的处理：

- **网关认正文**：`findPageLinks(text)`（`src/markers.mjs`）认本机 `.html` 绝对路径 —— `[标题](file:///C:/…)`、`[标题](C:\…)`、裸 `file:///…`、裸 `C:\…` 都算，链接文字就是页面标题。规则与其它标记一致：围栏 / 行内代码里的不算，列表项前缀会被剥掉，`[[PI_…]]` 那一行仍归 `findPageMarker` 管（不会重复发）。
- **发不发由 `pickAutoPages()` 决定**（`src/gateway.mjs:34`，导出是为了离线测）：文件必须存在（`missing`）；`mtime` 必须在 24h 内（`stale` —— 否则就是把三个月前的旧页推上手机）；单轮最多 3 个（`over-cap`，多的只记日志）；已经发过且之后没改过就不重发（`already` —— 否则追问一句就多出一堆重复卡片，“发过之后又改过”仍会重发新版）。发不上只写日志，不发 notice。
- **为什么敢自动发**：只有本轮新建 / 改过的 `.html` 会被推，而同源页能读令牌 —— 时间窗 + 单轮上限就是那道边界，放宽前先想想 11-16 那节里的同源风隙。
- **手机端两处**（另一个仓库 `ui/task_manage`）：`admin/tools/mdLite.ts` 对非 `http(s)` 的 `[文字](路径)` 现在**只留文字**（手机打不开 `file://`，但绝不能把一行方括号加路径留在屏上）；`admin/tools/localHtml.ts` + `PiConsole.vue` 的 `pageOf()` 用同一套路径识别，把网关已发布的页嵌到那一行下面，所以模型不写标记也有卡片。
- **三份路径规则必须同步**：`src/markers.mjs`（网关）、`admin/tools/localHtml.ts`（手机，故意不用后寻 `(?<!…)` 以免构建目标不支持）；测试分别在 `scripts/verify-markers.mjs` + `scripts/verify-autopublish.mjs` 和 `ui/task_manage/scripts/test-localHtml.mjs`。网关侧改动要 `pwsh scripts/restart-service.ps1`（提权，会掉当时那个手机会话），前端改动要重新发布 taskui。

## 会话

入口会话（标题「手机控制台」）与网关绑定，重启后按标题补绑。
改名有两条路径，两处都要读：pi RPC `set_session_name` 追加带 `timestamp` 的 `session_info`（通常在文件末尾），
网关 `#renameInFile` 改首行 `header.name` + `header.renamedAt`；`#readMeta` 按时间戳取最新的一次。

新建会话的名字以前是“建完再补一次 rename”，那次补 rename 经常因为列表缓存没失效而静默失败（手机上看到的还是「无命名」），
现在 `session_new{name}` 直接带着名字走，回执里把 `name`/`cwd`/`atDir` 一起返。

带目录新建的会话文件是网关自己写的（`SessionStore.createForCwd`）；目标目录不存在时回 `目录不存在：<path>`
（`err.code='no-such-dir'`），切换被扩展 `session_before_switch` 取消时会删掉刚才那个文件再报错，不会留下半截会话。

## 自测脚本

| 脚本 | 覆盖 | 最近结果 |
|---|---|---|
| `smoke.mjs` | 连接→入队→串行→读回（会往绑定会话写测试聊天） | PASS 12 项 |
| `verify-contract.mjs` | 协议字段形状 | OK 10/10 |
| `verify-features.mjs` | 图片往返 + 定时任务增删跑 | OK 13/13 |
| `verify-switch.mjs` | 列表/改名/切换/绑定不被破坏 | PASS 11/11 |
| `probe-confirm.mjs` | 标记确认全链路（真发企业微信时去掉 `PI_NOTIFY_CENTER_URL`） | **PASS 9/9**（服务态实测） |
| `verify-rename.mjs` | `session_rename` → 列表里读到新名（pi 追加 `session_info`，按时间戳取最新） | PASS（改名→改回，往返通过） |
| `verify-notify.mjs` | 通知器真发一次（会真发企业微信，慎用） | sent=1 → `opsUser` |
| `probe-longrun.mjs` | 长任务告警 | 见 logs/probe.out |
| `verify-markers.mjs` | 标记匹配规则：文档示例（行内代码/围栏）不触发、真标记独占一行才触发、缺 `]]` 的自动闭合兜底；另有 `findPageLinks` 九条（file:// 链接 / 裸路径 / 去重 / 围栏与行内代码不认领 / 标记行不重复认领 / 远程与 POSIX 路径不算 / `normalizeLocalHtmlPath` 边界）（纯离线，不连活体网关） | PASS 36/36 |
| `verify-autopublish.mjs` | 正文路径自动发布的安全边：incident 那一行能认出（标题取链接文字）、裸路径、mtime>24h → `stale`、文件不存在 → `missing`、4 个只发 3 个（`over-cap`）、远程 URL / 已发布页 URL / 非 html 不产生候选、围栏与行内代码不触发、发过又没改过 → `already`、发过之后又改过 → 重发新版（纯离线：真临时文件 + 注入 `stat`） | **PASS 11/11** |
| `verify-transcript-paging.mjs` | 历史分页：逐页翻 == 一次读全量、页边界不拆条目、字节游标不重叠、CJK 字节偏移、超长单行不致空转（纯离线造会话文件） | PASS（会话 A 11 页 42 行 + 会话 B 超长条目） |
| `verify-pages.mjs` | 页面发布：同名重发不堆 URL、不同目录不互顶、`..`/非 `.html` 拒绝、索引跨重启保留标题、只删过期页、大小上限报错文案、内联预览去脚本（script/stylesheet preload/`on*`/`meta refresh` 剔干但 `<style>`/内联 SVG/data-URI 图/正文里的 `on=` 文本保留）（纯离线） | PASS 36/36 |
| `verify-boot-notify.mjs` | 启动通知状态机：首次启动发、计划内重启（记号在新鲜窗口内）不发、崩溃循环 10 分钟内只发 3 次、`markCleanExit` 后下次静默（纯离线，不起真网关） | PASS（4 场景） |
| `verify-newdir-store.mjs` | 带目录新建会话的存储层：`createForCwd` 写文件头/挑子目录、`dirs()` 去重与计数、不存在的目录与传文件被拒、`encodeCwd` 与磁盘上真实文件夹对得上（纯离线，用临时 sessions 根） | PASS 13/13（编码对到 18/18 个已有会话） |
| `probe-newdir.mjs` | “能不能在指定目录开新会话”这个结论本身：手写文件头 + `switch_session` 后 pi 的 `bash pwd` 落在目标目录 | PASS（目录名编码 6/6 与磁盘一致） |
| `verify-newdir.mjs` | 端到端：`session_new{dir}` → 活跃会话 cwd 就是目标、入口不动、`session_set_entry` 换了能换回、切回原会话 | 未跑（要网关先载新代码，重启会掉手机连接） |

跑之前记得 `PI_NOTIFY_CENTER_URL=http://127.0.0.1:33399` + 起 stub，否则会打到生产 center。

## 上线与回滚（2026-11-16 已实施）

四处改动，各自都有备份：

| 改动 | 位置 | 备份 / 回滚 |
|---|---|---|
| 本机常驻服务 | `service/pi-gateway.xml` + `pi-gateway.exe`（WinSW） | `sc.exe stop pi-gateway` + `service\pi-gateway.exe uninstall`，再跑 `scripts/restart-gateway.ps1` 回手动模式 |
| frp 隧道 | `<本机工具根>/gofrpc/frpc.toml` 里 `name="pi-gateway"`（localPort 33336 → remotePort 33336） | 备份 `frpc.toml.bak-20261116-115034`；删掉那段 + `Restart-Service remote-desktop`（会瞬断 RDP） |
| nginx 反代 | 服务器 `<服务器根>/runtime/nginx/sites-available/<UI域名>.conf` 新增 `location ^~ /pi/` | 备份 `<UI域名>.conf.bak-20261116-115000`；装块用的脚本 `scripts/server-apply-pi-nginx.sh`（`nginx -t` 失败即自动还原） |
| center 通知 token | 服务器 `<服务器根>/java/task_center/application.properties` 第 34 行 `pi.notify.token=...` | 备份 `application.properties.bak-20261116-114113`；脚本 `scripts/server-apply-pi-token.sh` |

一条命令按层回滚（默认 `all`，不加 `-Yes` 只打印将要做什么）：

```powershell
pwsh -NoProfile -File scripts/rollback-pi-gateway.ps1 -Level nginx   # 或 service|frpc|center|all
pwsh -NoProfile -File scripts/rollback-pi-gateway.ps1 -SelfTest     # 只验证 frpc 删段逻辑（副本上跑，无副作用）
```

jar / 前端 dist 的版本回滚仍由发布技能自己的 `backup/<时间戳>/` 负责（`-NoRollback` 才跳过），这个脚本不碰。

踩过的坑（下次改服务器前先看）：

- 该站点的正则 `location ~\.(png|ico|js|css)$` 在 `location /` 之前且带防盗链，**普通 `location /pi/`
  会被它截走 `pi-gateway` 页面的 js/css** ⇒ 必须用 `location ^~ /pi/`。
- `map $http_upgrade $connection_upgrade` 已在 `nginx.conf:42`，写 WS 头要跟现网风格用
  `proxy_set_header Connection $connection_upgrade;`。
- center 老 jar 里没有 `/ui/api/pi/notify` → 网关打过去 403；**改了 controller 必须重新发布 center**
  （本次发布的是 jobVersion `26.11.11.272`）。
- nginx 用 `-t` 校验的是 `<服务器根>/runtime/nginx/conf/nginx.conf`（不是 `/etc/nginx/`）。
- 公网入口只走 TLS + token，`location ^~ /pi/` 里已 `access_log off`，避免 token 进访问日志。
