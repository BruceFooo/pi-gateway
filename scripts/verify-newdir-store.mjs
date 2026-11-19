/**
 * verify-newdir-store.mjs —— 不重启网关也能验一半：只测 SessionStore 的新目录逻辑。
 *
 * 用临时 sessions 根目录跑 createForCwd / dirs / encodeCwd，不碰 ~/.pi/agent/sessions。
 * 完整的端到端（session_new {dir} → pi 真的换了工作目录、手机入口不动）在 verify-newdir.mjs，
 * 那个要网关先载新代码。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { SessionStore } from '../src/session.mjs';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'piba-newdir-store-'));
let failed = 0;
const ok = (name, cond, extra = '') => {
    console.log(`${cond ? 'PASS' : 'FAIL'} ${name}${extra ? ' — ' + extra : ''}`);
    if (!cond) failed++;
};

try {
    // 造两个“项目目录”，里面放 marker 文件，验证新会话落在正确的项目上
    const projA = fs.mkdtempSync(path.join(os.tmpdir(), 'projA-'));
    const projB = fs.mkdtempSync(path.join(os.tmpdir(), 'projB-'));
    fs.writeFileSync(path.join(projA, 'marker.txt'), 'A');

    const store = new SessionStore({ dir: tmp });
    ok('空的 sessions 根目录：dirs() 返回空数组', store.dirs().length === 0);

    const a = store.createForCwd(projA);
    ok('createForCwd 建出新会话文件', fs.existsSync(a.path), a.path);
    ok('新会话的 folder 由目录名编码得到', /--/.test(a.folder), a.folder);
    const head = JSON.parse(fs.readFileSync(a.path, 'utf8').trim());
    ok('文件头带 cwd（Windows 用反斜杠）', head.cwd === a.cwd, `cwd=${head.cwd}`);
    ok('文件头 id 就是 sessionId', head.id === a.sessionId, a.sessionId);

    const b = store.createForCwd(projB);
    const listed = store.list();
    ok('list() 能看到这两个会话（缓存被 createForCwd 失效过）', listed.length === 2, `${listed.length} 个`);
    ok('list() 认得出新会话的 cwd', listed.every((s) => s.cwd), listed.map((s) => path.basename(s.cwd ?? '')).join(', '));

    const dirs = store.dirs();
    ok('dirs() 列出两个目录', dirs.length === 2, dirs.map((d) => `${path.basename(d.cwd)}×${d.sessions}`).join(', '));
    ok('dirs() 每项都有 cwd/sessions/lastActiveAt', dirs.every((d) => d.cwd && d.sessions >= 1 && d.lastActiveAt));

    const found = store.findByPath(a.path);
    ok('findByPath 能读回新建的会话', found?.sessionId === a.sessionId, found?.title ?? '(无标题)');

    let threw = null;
    try {
        store.createForCwd(path.join(projA, 'not-there-at-all'));
    } catch (e) {
        threw = e;
    }
    ok('不存在的目录会被拒绝（no-such-dir）', threw?.code === 'no-such-dir', threw?.message ?? '');
    ok('只有文件的“目录”也会被拒绝', (() => {
        try {
            store.createForCwd(path.join(projA, 'marker.txt'));
            return false;
        } catch (e) {
            return e?.code === 'no-such-dir';
        }
    })());

    ok('编码规则与磁盘上的真实文件夹一致（拿本机已有会话对）', (() => {
        // SessionStore 的 dir 是必填的，拿 config 里真实的 sessionsDir 才是真的对磁盘
        const cfg = JSON.parse(fs.readFileSync(new URL('../config/config.json', import.meta.url), 'utf8'));
        const real = new SessionStore({ dir: cfg.sessionsDir });
        const existing = real.list().filter((s) => s.file);
        if (!existing.length) return false;
        const bad = existing.filter((s) => {
            const cwd = real.findByPath(s.file)?.cwd;
            return cwd && !fs.existsSync(path.join(real.dir, SessionStore.encodeCwd(cwd)));
        });
        console.log(`   对到 ${existing.length - bad.length}/${existing.length} 个已有会话${bad.length ? `，不符：${bad.slice(0, 3).map((s) => s.title).join(' | ')}` : ''}`);
        return bad.length === 0;
    })());

    fs.rmSync(a.path, { force: true });
    fs.rmSync(b.path, { force: true });
    fs.rmSync(projA, { recursive: true, force: true });
    fs.rmSync(projB, { recursive: true, force: true });
} finally {
    fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}

console.log(failed ? `FAILED ${failed}` : 'ALL PASS');
process.exit(failed ? 1 : 0);
