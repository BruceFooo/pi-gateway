#!/usr/bin/env node
/**
 * 兜底自动发布的离线回归（不连活体网关）：正文里的本机 .html 路径 → 该发哪几个、跳过哪些。
 * 触发这条兜底的事故（2026-11-19）：answer-me-with-html 这个 skill 更新后只教模型输出
 * `[标题](file:///G:/…/news.html)`，从不写 [[PI_PAGE:…]]，于是手机上只剩一串裸文本、页面按钮一个没有。
 * 现在网关在 agent_settled 里把正文提到的本机 .html 也发布，所以「模型有没有写标记」不再是前提。
 * 用法：node scripts/verify-autopublish.mjs
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { findPageLinks } from '../src/markers.mjs';
import { pickAutoPages } from '../src/gateway.mjs';

let n = 0, bad = 0;
const check = (ok, label, extra = '') => { n++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${extra ? '  :: ' + extra : ''}`); if (!ok) bad++; };

// 真文件 + 真 fs.statSync：走的是网关完全相同的一条路（statSync 注入）
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-auto-pages-'));
const mk = (name, ageMs = 0) => {
	const p = path.join(dir, name);
	fs.writeFileSync(p, '<!doctype html><title>t</title>');
	if (ageMs) {
		const t = new Date(Date.now() - ageMs);
		fs.utimesSync(p, t, t);
	}
	return p;
};
const fresh = mk('news-a1b2c3d4.html');
const stale = mk('old-99999999.html', 25 * 3600_000);
const also = mk('b.html'), also2 = mk('c.html'), also3 = mk('d.html'), also4 = mk('e.html');

// 1) 事故原文：只有一条 markdown 链接，没有标记
const incident = `[2026-11-19 新闻速览](file:///${fresh.replace(/\\/g, '/')})`;
let hits = findPageLinks(incident);
let r = pickAutoPages(hits, { stat: (p) => fs.statSync(p) });
check(hits.length === 1 && hits[0].title === '2026-11-19 新闻速览', '事故场景：正文里的 markdown 链接被认成候选，标题取自链接文字', JSON.stringify(hits));
check(r.kept.length === 1 && r.skipped.length === 0, '刚生成的页面会被自动发布（无需标记）', JSON.stringify(r));

// 2) 裸路径（模型直接贴 file:/// 或 C:\…）也算候选
hits = findPageLinks(`页面在 ${fresh.replace(/\\/g, '/')}，也可以看 file:///${also.replace(/\\/g, '/')}`);
r = pickAutoPages(hits, { stat: (p) => fs.statSync(p) });
check(r.kept.length === 2, '裸路径（不带链接语法）同样会被发布', JSON.stringify(r.kept.map((x) => x.path)));

// 3) 安全边：陈年旧文件不发（完整页是同域带脚本打开的）
hits = findPageLinks(`[旧页](file:///${stale.replace(/\\/g, '/')})`);
r = pickAutoPages(hits, { stat: (p) => fs.statSync(p) });
check(r.kept.length === 0 && r.skipped[0]?.reason === 'stale', '超过 24h 的旧文件不发，并说明原因 stale', JSON.stringify(r.skipped));

// 4) 安全边：文件不存在不发（模型可能凭记忆编路径）
hits = findPageLinks('[编的](file:///Z:/nope/missing-xx.html)');
r = pickAutoPages(hits, { stat: (p) => fs.statSync(p) });
check(r.kept.length === 0 && r.skipped[0]?.reason === 'missing', '不存在的文件不发，并说明原因 missing', JSON.stringify(r.skipped));

// 5) 安全边：单轮封顶 3 个
hits = findPageLinks([also, also2, also3, also4].map((p) => `[p](file:///${p.replace(/\\/g, '/')})`).join('\n'));
r = pickAutoPages(hits, { stat: (p) => fs.statSync(p) });
check(r.kept.length === 3 && r.skipped.length === 1 && r.skipped[0].reason === 'over-cap', '一轮最多发 3 个，多出来的记 over-cap 不发', JSON.stringify(r.skipped));

// 6) 已发布页自己的 URL、远程页、非 html 一律不是候选（不然会把 pages/ 里的页再发一遍）
hits = findPageLinks('看 https://ui.example.com/pi/pages/news-a1b2c3d4.html 和 https://example.com/a.html 还有说明.md');
check(hits.length === 0, '远程 URL / 已发布页 URL / 非 html 不产生候选', JSON.stringify(hits));

// 7) 标记行仍归 findPageMarker 管，兜底不会重复发同一行
hits = findPageLinks(`[[PI_PAGE:${also.replace(/\\/g, '/')}|标记页]]`);
check(hits.length === 0, '标记行不会被兜底重复认领（还是走原来的标记路径）', JSON.stringify(hits));

// 8) 代码块 / 行内代码里的示例路径不能触发发布（与标记同一套护栏）
hits = findPageLinks('示例：`' + fresh.replace(/\\/g, '/') + '`\n\n```\n' + also.replace(/\\/g, '/') + '\n```');
check(hits.length === 0, '代码块与行内代码里的路径不会触发自动发布', JSON.stringify(hits));

// 9) 去重：已经发过、且之后没改过的页不再发一轮（否则追问一句就会多出一堆重复卡片）
hits = findPageLinks(`再看一遍 [新闻](file:///${fresh.replace(/\\/g, '/')})`);
r = pickAutoPages(hits, { stat: (p) => fs.statSync(p), published: [{ source: fresh, at: Date.now() }] });
check(r.kept.length === 0 && r.skipped[0]?.reason === 'already', '同一页发过又没改过 → already，不重复发', JSON.stringify(r.skipped));

// 10) 发过之后文件又改过 → 还是要重发（否则手机上看到的是旧版）
hits = findPageLinks(`更新后的 [新闻](file:///${fresh.replace(/\\/g, '/')})`);
r = pickAutoPages(hits, { stat: (p) => fs.statSync(p), published: [{ source: fresh, at: Date.now() - 3600_000 }] });
check(r.kept.length === 1 && r.kept[0].path === fresh.replace(/\\/g, '/'), '发过之后又改过 → 重发新版', JSON.stringify(r.kept));

fs.rmSync(dir, { recursive: true, force: true });
console.log(`\n${n - bad}/${n} 通过`);
process.exitCode = bad ? 1 : 0;
