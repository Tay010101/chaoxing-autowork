// 学习通收件箱 —— 列出未读通知 / 打开某条未读作业的作答页
// 对应 WORKFLOW.md 第 2~4 步：打开收件箱 → 按红点找未读 → 穿透三层 iframe 打开作业页
//
// 用法:
//   node chaoxing/inbox.mjs                 列出收件箱所有通知，标出哪些未读
//   node chaoxing/inbox.mjs --open 3        打开列表里第 3 条（按显示序号）
//   node chaoxing/inbox.mjs --open-unread   打开第一条未读的
//   --port N
//
// 未读判定: .dataBody_file 里有两个 .redDot —— 第一个带内联 opacity:0（装饰），
// 第二个没有内联样式才是真红点。所以按 computed opacity 判，不看类名。
import path from 'node:path';
import { listPages, fatal, WS } from './lib.mjs';

const args = process.argv.slice(2);
const openIdx = args.includes('--open') ? Number(args[args.indexOf('--open') + 1]) : null;
const openUnread = args.includes('--open-unread');
// --from-detail: 跳过列表与点击，直接读当前已展开的详情
// （重复点击同一行会把详情面板收起，所以重试时应改用这个）
const fromDetail = args.includes('--from-detail');
const portIdx = args.indexOf('--port');
const PORT = portIdx >= 0 ? args[portIdx + 1] : '9222';

const list = await listPages(PORT).catch(fatal);
const page = list.find((t) => t.type === 'page' && /i\.chaoxing\.com/.test(t.url));
if (!page) fatal(new Error('没找到学习通个人空间页。先在 Edge 里打开 https://i.chaoxing.com'));

const ws = new WS(page.webSocketDebuggerUrl);
await ws.connect();
await ws.send('Runtime.enable');

const ev = async (expr) => {
  const r = await ws.send('Runtime.evaluate', { expression: expr, returnByValue: true, userGesture: true });
  if (r.exceptionDetails) throw new Error('页面求值出错: ' + (r.exceptionDetails.exception?.description || ''));
  return r.result.value;
};

// ---------- 1. 确保收件箱已打开 ----------
const needOpen = await ev(`(() => {
  const f = document.getElementById('frame_content');
  return !(f && (f.getAttribute('src') || '').includes('/notice/'));
})()`);

if (needOpen) {
  console.log('点击侧边栏「收件箱」...');
  // 注意: onclick="setUrl(...)" 挂在内层 div 上，外层 li 只是容器。
  // 点 li 不会触发子元素的 onclick（click 只向上冒泡），所以必须直接找带 onclick 的那个。
  const clicked = await ev(`(() => {
    const byOnclick = Array.from(document.querySelectorAll('[onclick]')).find((e) => (e.innerText || '').trim() === '收件箱');
    if (byOnclick) { byOnclick.click(); return 'onclick'; }
    const any = Array.from(document.querySelectorAll('a,li,div,span')).filter((e) => (e.innerText || '').trim() === '收件箱').pop();
    if (any) { any.click(); return 'fallback'; }
    return null;
  })()`);
  if (!clicked) fatal(new Error('侧边栏没找到「收件箱」'));
  // 等 src 变化只是必要条件；iframe 刚 navigate 时 contentDocument 仍为 null，
  // 必须连「文档可读 + 有通知行」一起等，否则会在加载途中读取而失败。
  let opened = false;
  for (let i = 0; i < 60; i++) {
    await new Promise((r) => setTimeout(r, 300));
    opened = await ev(`(() => {
      const f = document.getElementById('frame_content');
      if (!f || !(f.getAttribute('src') || '').includes('/notice/')) return false;
      const d = f.contentDocument;
      return !!(d && d.querySelectorAll('.openNotice').length);
    })()`);
    if (opened) break;
  }
  if (!opened) fatal(new Error(`点了「收件箱」(${clicked}) 但 18 秒内没加载出通知列表`));
}

// ---------- 2. 读取通知列表 ----------
const rows = await ev(`(() => {
  const f = document.getElementById('frame_content');
  const d = f ? f.contentDocument : null;
  if (!d) return { error: 'frame_content 不可访问' };
  const w = d.defaultView;
  const list = Array.from(d.querySelectorAll('.openNotice'));
  return {
    rows: list.map((row, i) => {
      const dots = Array.from(row.querySelectorAll('.redDot')).map((el) => {
        const st = w.getComputedStyle(el), r = el.getBoundingClientRect();
        return st.display !== 'none' && st.visibility !== 'hidden' && Number(st.opacity) > 0.05 && r.width >= 2 && r.height >= 2;
      });
      const titleEl = row.querySelector('.notice_title');
      return {
        i,
        title: (titleEl ? titleEl.innerText : row.innerText || '').replace(/\\s+/g, ' ').trim().slice(0, 60),
        raw: (row.innerText || '').replace(/\\s+/g, ' ').trim().slice(0, 80),
        unread: dots.some(Boolean),
        hasHomeworkEntry: !!row.getAttribute('data-url'),
      };
    }),
  };
})()`);

if (rows.error) fatal(new Error(rows.error));
if (!rows.rows.length) fatal(new Error('收件箱里没读到任何通知行'));

const pad = (s, n) => String(s).padEnd(n);
console.log(`\n收件箱 ${rows.rows.length} 条通知（★=未读）\n`);
console.log(pad('序号', 5) + pad('', 3) + '标题 / 摘要');
console.log('-'.repeat(88));
for (const r of rows.rows) {
  console.log(pad(r.i, 5) + pad(r.unread ? '★' : '', 3) + r.title);
}
const unread = rows.rows.filter((r) => r.unread);
console.log(`\n未读 ${unread.length} 条${unread.length ? ': ' + unread.map((r) => `[${r.i}]`).join(' ') : ''}`);

// ---------- 3. 打开指定的一条 ----------
// 详情面板会保留上一次打开的内容，所以必须记下「点击前的详情标识」，
// 等它变了才读，否则会读到上一条通知的作业（实测踩过）。
let beforeDetailSrc = null;
if (fromDetail) {
  console.log('\n--from-detail: 跳过点击，直接读当前已展开的详情');
} else {
  let target = null;
  if (openUnread) target = unread[0];
  else if (openIdx !== null) target = rows.rows[openIdx];
  if (!openUnread && openIdx === null) { ws.close(); process.exit(0); }
  if (!target) fatal(new Error(openUnread ? '没有未读通知' : `序号 ${openIdx} 不存在`));

  // 详情抽屉一旦开着，再点别的行不会切换详情（实测：行被标已读但面板仍是上一条）。
  // 所以先重置收件箱 iframe，让抽屉回到关闭状态。
  const drawerOpen = await ev(`(() => {
    const f = document.getElementById('frame_content');
    const d = f && f.contentDocument;
    return !!(d && d.querySelector('.iframeModeIframe'));
  })()`);
  if (drawerOpen) {
    console.log('    （详情抽屉开着，先重置收件箱再点）');
    const noticeSrc = await ev(`(() => document.getElementById('frame_content').getAttribute('src'))()`);
    await ev(`(() => { document.getElementById('frame_content').setAttribute('src', 'about:blank'); return true; })()`);
    await new Promise((r) => setTimeout(r, 800));
    await ev(`(() => { document.getElementById('frame_content').setAttribute('src', ${JSON.stringify(noticeSrc)}); return true; })()`);
    let back = false;
    for (let i = 0; i < 60; i++) {
      await new Promise((r) => setTimeout(r, 300));
      back = await ev(`(() => {
        const f = document.getElementById('frame_content');
        const d = f && f.contentDocument;
        return !!(d && d.querySelectorAll('.openNotice').length);
      })()`);
      if (back) break;
    }
    if (!back) fatal(new Error('重置收件箱后通知列表没加载出来'));
  }

  beforeDetailSrc = await ev(`(() => {
    const f = document.getElementById('frame_content');
    const i = f.contentDocument.querySelector('.iframeModeIframe');
    return i ? (i.getAttribute('src') || '') : null;
  })()`);
  console.log(`\n打开 [${target.i}] ${target.title} ...`);
  if (beforeDetailSrc) console.log(`    （当前详情是另一条，等它切换）`);

  // 点通知行 → 右侧详情在嵌套 iframe 里展开
  await ev(`(() => {
    const f = document.getElementById('frame_content');
    const d = f.contentDocument;
    const rows = Array.from(d.querySelectorAll('.openNotice'));
    const row = rows[${target.i}];
    const a = row.querySelector('.notice_title');
    (a || row).click();
  })()`);
}

let detail = null;
let lastNote = null;
for (let i = 0; i < 60; i++) {
  await new Promise((r) => setTimeout(r, 400));
  detail = await ev(`(() => {
    const f = document.getElementById('frame_content');
    const d1 = f.contentDocument;
    const inner = d1.querySelector('.iframeModeIframe');
    if (!inner) return null;
    const d2 = inner.contentDocument;
    if (!d2) return null;
    const detailSrc = inner.getAttribute('src') || '';
    const att = d2.querySelector('iframe.attach-insertWeb');
    if (!att) return { detailSrc, note: '详情已展开，但还没出现作业入口 iframe' };
    return { detailSrc, name: att.getAttribute('name'), src: att.getAttribute('src') };
  })()`).catch(() => null);
  // 只认 name，且详情标识必须已从点击前那条切换过来；note 是加载途中的暂态，不能据此提前退出
  if (detail && detail.name && (!beforeDetailSrc || detail.detailSrc !== beforeDetailSrc)) break;
  if (detail && detail.note) lastNote = detail.note;
}

if (!detail || !detail.name) {
  console.log(lastNote || '详情面板没展开或不可访问');
  console.log('这条通知可能没有作业入口（纯通知），或详情加载超时。');
  ws.close();
  process.exit(1);
}

// name = base64(URL 编码的 JSON)
const payload = JSON.parse(decodeURIComponent(Buffer.from(detail.name, 'base64').toString('utf8')));
const workUrl = payload.att_web && payload.att_web.url;
console.log(`作业: ${payload.att_web?.title || '?'}  类型: ${payload.att_web?.examOrWork || '?'}`);
console.log(`地址: ${workUrl}`);

if (!workUrl) fatal(new Error('没解析出作业地址'));

// 在新标签页打开作业作答页
const res = await fetch(`http://127.0.0.1:${PORT}/json/new?${encodeURIComponent(workUrl)}`, { method: 'PUT' });
if (!res.ok) fatal(new Error(`打开新标签页失败: HTTP ${res.status}`));
const newTab = await res.json();
console.log(`\n已在新标签页打开: ${newTab.url?.slice(0, 100)}`);
console.log('\n下一步: node chaoxing/extract.mjs');
ws.close();
