#!/usr/bin/env node
/**
 * 标记扫描的离线回归（不连活体网关）：文档示例必须被忽略，真标记必须被采纳。
 * 触发这次修复的事故：使用指南回复里的 `[[PI_CONFIRM:问题|选项A|选项B]]` 与 [[PI_SESSION:new]]
 * 被当成真标记执行，弹出「问题」确认卡并新开了会话。
 * 用法：node scripts/verify-markers.mjs
 */
import { findConfirmMarker, findSessionMarker, findPageMarker, findPageLinks, normalizeLocalHtmlPath, ignoredMarkerHint } from '../src/markers.mjs';

let n = 0, bad = 0;
const check = (ok, label, extra = '') => { n++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${extra ? '  :: ' + extra : ''}`); if (!ok) bad++; };
const eq = (a, b) => JSON.stringify(a) === JSON.stringify(b);

// 1) 事故原样：行内代码里的示例（指南正文）
const guide = [
	'**确认交互（两种）**：',
	'1. **原生审批卡**：pi 要执行危险操作时推卡片到手机。',
	'2. **模型自发的选择题**：我在回复里发 `[[PI_CONFIRM:问题|选项A|选项B]]` 标记 → 手机弹卡片。',
	'',
	'## 4. 会话标记协议',
	'',
	'- `[[PI_SESSION:new]]` → 建议新开会话',
	'- `[[PI_SESSION:<sessionId>]]` → 建议切到已有会话',
].join('\n');
const cm = findConfirmMarker(guide);
check(cm === null || cm.question === null, '行内代码里的 PI_CONFIRM 示例不触发', JSON.stringify(cm));
check(findSessionMarker(guide) === null, '行内代码里的 PI_SESSION 示例不触发', String(findSessionMarker(guide)));
check(!!ignoredMarkerHint(guide, 'PI_CONFIRM'), '被忽略的示例仍会留下日志线索', ignoredMarkerHint(guide, 'PI_CONFIRM') ?? '');

// 2) 围栏代码块里的示例
const fenced = ['说明：', '```', '[[PI_CONFIRM:示例|A|B]]', '```', '以上就是格式。'].join('\n');
check(findConfirmMarker(fenced)?.question == null, '围栏代码块里的示例不触发', JSON.stringify(findConfirmMarker(fenced)));
check(findSessionMarker(fenced) === null, '围栏代码块里的 PI_SESSION 示例不触发');

// 3) 真标记：独占最后一行
const real = '我要发布 UI，先确认范围。\n[[PI_CONFIRM:今晚发布哪些部分？|只发 UI|UI + center|全部]]';
const c = findConfirmMarker(real);
check(c?.question === '今晚发布哪些部分？' && eq(c.options, ['只发 UI', 'UI + center', '全部']), '真确认标记被采纳', JSON.stringify(c));

// 4) 无选项 -> 自由输入
const free = findConfirmMarker('缺信息。\n[[PI_CONFIRM:要部署到哪个环境？]]');
check(free?.question === '要部署到哪个环境？' && eq(free.options, []), '无选项标记 = 自由输入', JSON.stringify(free));

// 5) 多个标记取最后一个；列表前缀 / 前后空白也可
const multi = '[[PI_CONFIRM:第一个|a|b]]\n中间说明\n  - [[PI_CONFIRM:第二个|c]]  ';
const m2 = findConfirmMarker(multi);
check(m2?.question === '第二个' && eq(m2.options, ['c']), '多个标记取最后一个，允许列表前缀', JSON.stringify(m2));

// 6) 混排在一句话里 -> 不触发（要求独占一行）
const cm2 = findConfirmMarker('示例写法是 [[PI_CONFIRM:x|y]]，不要用反引号。');
check(cm2?.question == null, '标记混在句子里不触发', JSON.stringify(cm2));

// 7) 会话标记：new / id
check(findSessionMarker('这个任务会长期污染本会话。\n[[PI_SESSION:new]]') === 'new', 'PI_SESSION:new 被采纳');
check(findSessionMarker('正文…\n[[PI_SESSION:01a1e07a-efef-71e6-84ae-2a809a49aada]]') === '01a1e07a-efef-71e6-84ae-2a809a49aada', 'PI_SESSION:<id> 原样返回（大小写敏感）');
check(findSessionMarker('正文 [[PI_SESSION:new]] 结尾') === null, 'PI_SESSION 混在句子里不触发');

// 8) 页面标记：[[PI_PAGE:<绝对路径>|标题]]
check(eq(findPageMarker('页面写好了。\n[[PI_PAGE:C:/out/explain.html|调度原理]]'), { path: 'C:/out/explain.html', title: '调度原理', ignoredInline: false }), 'PI_PAGE 被采纳（带标题）', JSON.stringify(findPageMarker('页面写好了。\n[[PI_PAGE:C:/out/explain.html|调度原理]]')));
check(eq(findPageMarker('[[PI_PAGE:/tmp/a.html]]'), { path: '/tmp/a.html', title: null, ignoredInline: false }), 'PI_PAGE 不带标题也可以');
check(findPageMarker('示例：`[[PI_PAGE:C:/a.html|x]]`')?.path == null, '行内代码里的 PI_PAGE 示例不发布');
check(findPageMarker('说明：\n```\n[[PI_PAGE:C:/a.html]]\n```')?.path == null, '围栏代码块里的 PI_PAGE 不发布');
check(findPageMarker('看 [[PI_PAGE:C:/a.html]] 这个链接')?.path == null, 'PI_PAGE 混在句子里不发布');
check(findPageMarker('正文里没有标记') === null, '没写过 PI_PAGE 直接 null');
check(!!ignoredMarkerHint('示例 `[[PI_PAGE:C:/a.html]]`', 'PI_PAGE'), '被忽略的页面标记也会留日志线索');

// 9) 缺收尾 ]] 的标记（2026-11-16 实录：我自己在手机上漏过一次 ]]，页面没发布、手机只剩裸文本）
check(eq(findPageMarker('页写好了。\n[[PI_PAGE:C:/out/x.html|标题'), { path: 'C:/out/x.html', title: '标题', ignoredInline: false, truncated: true }), 'PI_PAGE 缺 ]] 也采纳（按行尾自动闭合）', JSON.stringify(findPageMarker('页写好了。\n[[PI_PAGE:C:/out/x.html|标题')));
check(eq(findConfirmMarker('选一个\n[[PI_CONFIRM:用哪个|A|B'), { question: '用哪个', options: ['A', 'B'], ignoredInline: false, truncated: true }), 'PI_CONFIRM 缺 ]] 也能弹卡', JSON.stringify(findConfirmMarker('选一个\n[[PI_CONFIRM:用哪个|A|B')));
check(findSessionMarker('[[PI_SESSION:new') === 'new', 'PI_SESSION 缺 ]] 也生效');
check(findPageMarker('示例：`[[PI_PAGE:C:/a.html`')?.path == null, '行内代码里缺 ]] 仍不发布');
check(findPageMarker('看 [[PI_PAGE:C:/a.html 这个链接')?.path == null, '缺 ]] 但混在句子里仍不发布');
check(findPageMarker('[[PI_PAGE:')?.path == null, '缺 ]] 且 payload 为空不发布');

// 10) 正文里的本机 HTML 引用（不依赖模型写标记；skill 更新换了写法也不能碎）
const links = (t) => findPageLinks(t);
check(eq(links('页面写好了：[2026-11-19 新闻速览](file:///G:/code/logs/news-2026-11-19.html) — 看看')[0],
	{ path: 'G:/code/logs/news-2026-11-19.html', title: '2026-11-19 新闻速览' }),
	'markdown 链接里的 file:// 页被认领（标题取链接文字）', JSON.stringify(links('页面写好了：[2026-11-19 新闻速览](file:///G:/code/logs/news-2026-11-19.html) — 看看')));
check(eq(links('详见 [排期](C:\\out\\plan.html)')[0], { path: 'C:/out/plan.html', title: '排期' }), '反斜杠盘符路径也能认');
check(eq(links('裸路径 file:///C:/out/a.html 结尾')[0], { path: 'C:/out/a.html', title: null }), '裸 file:// 路径也认，无标题');
check(links('[a](file:///C:/out/a.html) 和 C:\\out\\a.html 和 [b](file:///C:/out/b.html)').length === 2, '同一页两种写法只算一个');
check(links('```\n[例子](file:///C:/fenced/a.html)\nC:\\fenced\\b.html\n```').length === 0, '围栏代码块里的页面不自动发布');
check(links('文档里举例 `[title](file:///C:/doc/a.html)`').length === 0, '行内代码里的示例不自动发布');
check(links('先写正文\n[[PI_PAGE:C:/out/marker.html|标记页]]').length === 0, '独占一行的 PI_PAGE 行不在这里重复发');
check(links('不是页面：https://example.com/a.html 和 /tmp/rel/a.html 和 C:\\no\\x.txt').length === 0, '远程 .html / POSIX 路径 / 非 html 全部忽略');
check(links('[已发布的页](https://ui.example.com/pi/pages/news-a1b2c3d4.html)').length === 0, '手机已发布页的 URL 不会被再发一遍（https: 里的 s: 不能误判为盘符）');
check(links('- 列表项里 [排期](file:///C:/out/plan.html)\n> 引用里 [q](file:///C:/out/q.html)').length === 2, '列表/引用前缀不影响识别');
check(eq(normalizeLocalHtmlPath('file:///G:/a/b.html'), 'G:/a/b.html') && eq(normalizeLocalHtmlPath('C:\\a\\b.htm'), 'C:/a/b.htm')
	&& normalizeLocalHtmlPath('/tmp/a.html') === null && normalizeLocalHtmlPath('https://e.com/a.html') === null
	&& normalizeLocalHtmlPath('C:/out/a.html。') === 'C:/out/a.html', 'normalizeLocalHtmlPath 只认本机绝对路径（末尾中文句号会被剔掉）');

console.log(`\n${n - bad}/${n} 通过`);
process.exitCode = bad ? 1 : 0;
