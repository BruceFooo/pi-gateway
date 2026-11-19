// 一次性探测：能不能「新建一个指定目录的 pi 会话」。
// 思路：pi 没有设工作目录的 RPC，会话的工作目录写在会话文件第 1 行 header.cwd 里，
// switch_session 会按 header.cwd 重建服务。所以自己写一个 header-only 的会话文件到
// 目标目录对应的 sessions 子目录，再 switch_session 过去，然后用 RPC bash 的当前目录证明真的换了。
// 用法：node scripts/probe-newdir.mjs [目标目录] [--keep]

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { PiRpc } from '../src/pi-rpc.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const config = JSON.parse(fs.readFileSync(path.join(ROOT, 'config/config.json'), 'utf8'));
const SESSIONS = config.sessionsDir;

/** pi 的会话目录名编码：把 : \ / 都换成 -，两头各补一个 -- */
function encodeSessionDir(cwd) {
	let p = String(cwd).replace(/[\\/]+$/, '');
	if (process.platform !== 'win32') p = p.replace(/^\/+/, '');
	return `--${p.replace(/[:/\\]/g, '-')}--`;
}

const targetArg = process.argv[2];
const targetCwd = targetArg && !targetArg.startsWith('--') ? targetArg : 'G:/code/1PROJECT/learn';
let failures = 0;
const ok = (cond, label, extra = '') => {
	console.log(`${cond ? 'PASS' : 'FAIL'}  ${label}${extra ? ` — ${extra}` : ''}`);
	if (!cond) failures++;
};

// 1. 编码规则先跟磁盘上已有的会话目录对一遍，别凭猜
let checked = 0;
let bad = 0;
for (const entry of fs.readdirSync(SESSIONS, { withFileTypes: true })) {
	if (!entry.isDirectory()) continue;
	const dir = path.join(SESSIONS, entry.name);
	const files = fs.readdirSync(dir).filter((n) => n.endsWith('.jsonl')).sort();
	if (!files.length) continue;
	let header = null;
	try {
		header = JSON.parse(fs.readFileSync(path.join(dir, files.at(-1)), 'utf8').split('\n', 1)[0]);
	} catch {
		continue;
	}
	if (header?.type !== 'session' || !header.cwd) continue;
	checked++;
	if (encodeSessionDir(header.cwd) !== entry.name) {
		bad++;
		console.log(`  编码不符：磁盘 ${entry.name} != 算出 ${encodeSessionDir(header.cwd)}（cwd=${header.cwd}）`);
	}
}
ok(checked > 0 && bad === 0, `目录名编码与磁盘一致（${checked} 个目录）`, `${bad} 个不符`);

if (!fs.existsSync(targetCwd)) {
	console.log(`目标目录不存在：${targetCwd}`);
	process.exit(2);
}

// 2. 起一个临时 pi 进程（cwd = 临时目录 A），切到目标目录 B 的新会话
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'piba-newdir-'));
const dirA = path.join(tmp, 'workspaceA');
fs.mkdirSync(dirA);
const resolved = path.resolve(targetCwd);
const folder = path.join(SESSIONS, encodeSessionDir(resolved));
const preExistingFolder = fs.existsSync(folder);
fs.mkdirSync(folder, { recursive: true });

const now = new Date();
const sessionId = crypto.randomUUID();
const sessionFile = path.join(folder, `${now.toISOString().replace(/[:.]/g, '-')}_${sessionId}.jsonl`);
const cwdField = process.platform === 'win32' ? resolved.replace(/\//g, '\\') : resolved;
fs.writeFileSync(sessionFile, `${JSON.stringify({ type: 'session', version: 3, id: sessionId, timestamp: now.toISOString(), cwd: cwdField })}\n`);
console.log(`写入会话文件：${sessionFile}`);

const pi = new PiRpc({ command: config.piCommand, args: config.piArgs, cwd: dirA, log: (m) => console.log(`   [pi] ${m}`) });
pi.start();
try {
	await pi.waitReady(30_000);
	const before = await pi.getState();
	ok(before.success, '临时 pi 就绪', `${before.data?.sessionFile ?? ''} ${before.error ?? ''}`.trim());

	const sw = await pi.switchSession(sessionFile);
	ok(sw.success && sw.data?.cancelled !== true, 'switch_session 到目标目录的会话', JSON.stringify(sw.data ?? sw.error));

	const after = await pi.getState();
	const current = after.data?.sessionFile ? path.resolve(after.data.sessionFile) : '';
	ok(after.success && current === sessionFile, 'get_state 落在新会话文件上', current || JSON.stringify(after.error));

	// pi 自己的 shell 在 Windows 上也是 bash 风的（cd 不带参数不会打印），所以统一用 pwd
	const pwd = await pi.bash('pwd', 30_000);
	console.log(`  bash(cd) 响应：${JSON.stringify(pwd).slice(0, 300)}`);
	const echo = await pi.bash('echo PIBA_ECHO_OK', 30_000);
	console.log(`  bash(echo) 响应：${JSON.stringify(echo).slice(0, 300)}`);
	const out = String(pwd.data?.output ?? '').trim();
	const norm = (s) => s
		.replace(/[\\/]+/g, '/')
		.replace(/\/$/, '')
		.replace(/^\/([a-zA-Z])\//, '$1:/') // git-bash 会把 G:\ 写成 /g/
		.toLowerCase();
	// 子 shell 里 cd 会带盘符（也可能多一个引号），取最后一行再比
	const got = norm(out.split('\n').map((l) => l.trim().replace(/^["']|["']$/g, '')).filter(Boolean).at(-1) ?? '');
	ok(pwd.success && got === norm(resolved), `pi 的工作目录已是目标目录`, `exit=${pwd.data?.exitCode} 输出=${out.slice(0, 120)}`);

	const named = await pi.setSessionName('probe 新目录');
	const namedState = await pi.getState();
	ok(named.success && namedState.data?.sessionName === 'probe 新目录', '新会话可以直接命名（不用事后 rename）', namedState.data?.sessionName ?? String(named.error));

	// 关键：这个会话在 pi 的会话列表里能不能被认出来（网关要靠 findById 找它）
	const headerLine = fs.readFileSync(sessionFile, 'utf8').split('\n', 1)[0];
	const back = JSON.parse(headerLine);
	ok(back.id === sessionId && back.cwd === cwdField, '会话文件 header 能读回（网关侧可解析）', `${back.id} cwd=${back.cwd}`);
} finally {
	await pi.stop();
	if (process.argv.includes('--keep')) {
		console.log(`--keep：保留 ${sessionFile}`);
	} else {
		try {
			fs.rmSync(sessionFile, { force: true });
			if (!preExistingFolder && fs.existsSync(folder) && fs.readdirSync(folder).length === 0) fs.rmSync(folder, { recursive: true, force: true });
			fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 });
			console.log('已清理临时会话文件与临时目录');
		} catch (err) {
			// pi 子进程的 cwd就在这个临时目录里，它退干净之前删会 EPERM
			console.log(`清理未完成（${err.code ?? err.message}）：${tmp} —— 手动删一下`);
		}
	}
}

console.log(`\n结论：${failures === 0 ? '可行 —— 可以按目录新建会话' : `${failures} 项不符，方案需要调整`}`);
process.exit(failures === 0 ? 0 : 1);
