// 按目录新建会话的端到端验证：session_list 带 dirs → session_new {name,dir} → 新会话真落在那个工作目录
// → 名字当场生效 → 切回原会话 → 把这次造的会话文件删掉，不给手机会话列表留垃圾。
// 用法：node scripts/verify-newdir.mjs（需要网关已重启、加载了 session_new 的 dir 与 session_set_entry）
//
// 不要从手机 pi 会话里直接跑（2026-11-19 实测）：第 4 步 session_set_entry 改的就是“你自己这个会话”的入口绑定，
// 改完又改回来会把当时正在跑的 bash 抽掉（工具调用只回一句 Command aborted，脚本里哪一步的断看不出来），
// 而且 finally 不跑就留一个临时目录会话在列表里当垃圾。要么在普通终端里跑，要么用
// scripts/run-verify-newdir-detached.cmd 从进程树里摘出去跑（结果写 logs/verify-newdir.out.log）。
import { readFileSync, mkdtempSync, rmSync, readdirSync, existsSync } from "node:fs";
import os from "node:os";
import path from "node:path";

const cfg = JSON.parse(readFileSync(new URL("../config/config.json", import.meta.url), "utf8"));
const ws = new WebSocket(`ws://127.0.0.1:${cfg.port}/pi/ws?token=${encodeURIComponent(cfg.token)}`);
let seq = 0;
const pending = new Map();

ws.addEventListener("message", (ev) => {
	const m = JSON.parse(String(ev.data));
	if (m.type === "response") {
		const p = pending.get(m.id);
		if (p) { pending.delete(m.id); p(m); } // pending 里存的就是 resolve 函数本身（同 verify-contract.mjs:23），写成 p.resolve(m) 会在第一条响应上抱 TypeError
		return;
	}
	if (m.type === "ready") { console.log(`ready bound=${m.boundSessionId} active=${m.activeSessionId}`); return; }
	if (m.type === "resync_required") { console.log("!! resync_required（协议版本可能不匹配）"); return; }
	if (m.type === "event" && m.event?.type === "error") console.log(`!! 网关错误：${m.event.code} ${m.event.message ?? ""}`);
});

const req = (type, extra = {}, ms = 30_000) => new Promise((res, rej) => {
	const id = `nd${++seq}`;
	const t = setTimeout(() => { pending.delete(id); rej(new Error(`${type} 超时`)); }, ms);
	pending.set(id, (m) => { clearTimeout(t); res(m); });
	ws.send(JSON.stringify({ ...extra, type, id }));
});

const norm = (s) => String(s ?? "").replace(/[\\/]+/g, "/").replace(/\/$/, "").replace(/^\/([a-zA-Z])\//, "$1:/").toLowerCase();
const fails = [];
const ok = (cond, label, info = "") => { console.log(`${cond ? "PASS" : "FAIL"}  ${label}${info ? ` — ${info}` : ""}`); if (!cond) fails.push(label); };

ws.addEventListener("open", async () => {
	let tmp = null;
	let createdFolder = null;
	try {
		// 1) session_list 现在要带 dirs（下拉框的数据源）
		const list = await req("session_list");
		const dirs = list.data?.dirs ?? [];
		ok(list.ok && dirs.length > 0, "session_list 返回了历史目录", dirs.map((d) => `${d.cwd}×${d.sessions}`).join(" | ").slice(0, 160));
		ok(dirs.every((d) => d.cwd && typeof d.sessions === "number" && d.lastActiveAt), "目录条目带 cwd/sessions/lastActiveAt");
		const prevActive = list.data?.active;

		// 2) 在一个临时目录里新建会话，并当场命名
		tmp = mkdtempSync(path.join(os.tmpdir(), "piba-verify-dir-"));
		const name = `目录验证 ${new Date().toISOString().slice(11, 19)}`;
		const r = await req("session_new", { name, dir: tmp });
		ok(r.ok, "session_new {name,dir} 成功", r.ok ? "" : `${r.code} ${r.error}`);
		ok(r.data?.atDir && norm(r.data.atDir) === norm(tmp), "响应的 atDir 就是目标目录", String(r.data?.atDir));
		ok(r.data?.name === name, "新建时填的名字当场生效", String(r.data?.name));

		// 3) 会话列表里它确实是 active，且 cwd 落在目标目录
		const list2 = await req("session_list");
		const active = (list2.data?.sessions ?? []).find((s) => s.active);
		ok(!!active && norm(active.cwd) === norm(tmp), "active 会话的 cwd = 目标目录", `${active?.title} @ ${active?.cwd}`);
		ok(active?.title === name, "列表里标题正确", String(active?.title));
		ok(list2.data?.bound === list.data?.bound, "入口会话没被这次新建挪走", `${list.data?.bound} -> ${list2.data?.bound}`);

		// 4) session_set_entry 把入口指到它，再指回来
		const set1 = await req("session_set_entry", { sessionId: active?.sessionId });
		ok(set1.ok && set1.data?.bound === active?.sessionId, "session_set_entry 能改入口", String(set1.data?.bound));
		const set2 = await req("session_set_entry", { sessionId: prevActive ?? null });
		ok(set2.ok && set2.data?.bound === prevActive, "session_set_entry 能改回来", String(set2.data?.bound));

		// 5) 切回原会话（不给后面留一个停在临时目录的活动会话）
		const back = await req("session_switch", { sessionId: prevActive });
		ok(back.ok, "切回原会话", back.ok ? String(prevActive) : `${back.code} ${back.error}`);

		// 6) 清掉这次造的会话文件（只删本次编码目录，不碰别的）
		const enc = `--${tmp.replace(/[\\/]+$/, "").replace(/[:/\\]/g, "-")}--`;
		createdFolder = path.join(cfg.sessionsDir, enc);
		if (existsSync(createdFolder)) {
			rmSync(createdFolder, { recursive: true, force: true });
			console.log(`已删除本次造的会话目录：${createdFolder}`);
		}
	} catch (err) {
		ok(false, "脚本异常", err?.message ?? String(err));
	} finally {
		if (tmp) {
			try { rmSync(tmp, { recursive: true, force: true, maxRetries: 6, retryDelay: 400 }); }
			catch (e) { console.log(`临时目录没删掉（${e.code}）：${tmp}`); }
		}
		if (createdFolder && existsSync(createdFolder)) console.log(`注意：会话目录没删干净，手动删 ${createdFolder}`);
		ws.close();
		console.log(`\n结论：${fails.length === 0 ? "按目录新建会话这条链路通了" : `${fails.length} 项不符：${fails.join("; ")}`}`);
		process.exit(fails.length === 0 ? 0 : 1);
	}
});
