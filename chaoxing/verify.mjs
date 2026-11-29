// 持久化校验 —— 刷新作业页，核对 answers 文件里的每条答案是否真的存到了服务器。
// 「暂时保存」是否生效，只有刷新后还在才算数（内存里的改动刷新即失）。
//
// 用法:
//   node chaoxing/verify.mjs answers-cx.json              刷新并逐条核对
//   node chaoxing/verify.mjs answers-cx.json --no-reload  不刷新，只读当前值
//   --port N
import fs from 'node:fs';
import path from 'node:path';
import { listPages, fatal, WS } from './lib.mjs';

const args = process.argv.slice(2);
const file = args.find((a) => !a.startsWith('-'));
const noReload = args.includes('--no-reload');
const portIdx = args.indexOf('--port');
const PORT = portIdx >= 0 ? args[portIdx + 1] : '9222';
if (!file) { console.error('用法: node chaoxing/verify.mjs answers-cx.json [--no-reload] [--port N]'); process.exit(1); }
if (!fs.existsSync(file)) fatal(new Error(`找不到答案文件: ${file}`));

const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
const answers = (Array.isArray(raw) ? raw : raw.answers).filter((a) => a.no != null);
if (!answers.length) fatal(new Error('答案文件里没有 answers'));

const list = await listPages(PORT).catch(fatal);
const page = list.find((t) => t.type === 'page' && t.webSocketDebuggerUrl && /dowork/.test(t.url));
if (!page) fatal(new Error('没找到作业作答页（URL 含 dowork）。先在 Edge 里打开作业页。'));

const ws = new WS(page.webSocketDebuggerUrl);
await ws.connect();
await ws.send('Runtime.enable');
await ws.send('Page.enable');

const ev = async (expr) => {
  const r = await ws.send('Runtime.evaluate', { expression: expr, returnByValue: true });
  if (r.exceptionDetails) throw new Error('页面求值出错: ' + (r.exceptionDetails.exception?.description || ''));
  return r.result.value;
};

if (!noReload) {
  console.log('刷新页面，从服务器重新加载...');
  await ws.send('Page.reload', { ignoreCache: true });
  let ready = false;
  for (let i = 0; i < 80; i++) {
    await new Promise((r) => setTimeout(r, 500));
    for (const e of ws.events) {
      if (e.method === 'Page.javascriptDialogOpening') await ws.send('Page.handleJavaScriptDialog', { accept: true });
    }
    ws.events.length = 0;
    try {
      // 注意: 不能等 UEditor 实例就绪 —— 纯选择题的作业一个 UEditor 都没有，会永远等不到。
      // 只要求文档加载完成 + 页面上已经有题目块。
      ready = await ev(`document.readyState === 'complete' && document.querySelectorAll('.questionLi').length > 0`);
    } catch (e) { ready = false; }
    if (ready) break;
  }
  if (!ready) fatal(new Error('刷新后编辑器未就绪（可能页面结构变了）'));
  console.log('已重新加载\n');
}

const nos = answers.map((a) => a.no);
const current = await ev(`(() => {
  const inst = (window.UE && window.UE.instants) ? window.UE.instants : {};
  const instList = Object.keys(inst).map((k) => inst[k]);
  const clean = (s) => String(s == null ? '' : s).replace(/\\s+/g, ' ').trim();
  const blocks = Array.from(document.querySelectorAll('.questionLi'));
  return ${JSON.stringify(nos)}.map((no) => {
    const b = blocks.find((x) => {
      const h = x.querySelector('h3.mark_name, .mark_name');
      const m = h && clean(h.innerText).match(/^(\\d+)\\s*[.、]/);
      return m && Number(m[1]) === no;
    });
    if (!b) return { no, error: '页面上找不到这道题' };
    const qid = b.getAttribute('data');
    // 一道填空题可能有多个空（多个 UEditor 实例），必须全取，否则只验了第一个空
    const eds = instList.filter((e) => b.contains(e.container));
    if (eds.length) {
      const vals = eds.map((e) => (e.getContentTxt ? (e.getContentTxt() || '') : ''));
      return { no, kind: 'text', blankCount: vals.length, value: vals.length === 1 ? vals[0] : vals };
    }
    const h = document.getElementById('answer' + qid);
    return { no, kind: 'choice', value: h ? h.value : null };
  });
})()`);

const cur = new Map(current.map((c) => [c.no, c]));
const norm = (s) => String(s == null ? '' : s).replace(/\s/g, '');
const show = (v) => (Array.isArray(v) ? v.map((x) => `「${x}」`).join(' + ') : String(v));
let ok = 0, bad = 0;
console.log('题号  结果   期望 / 页面现值');
console.log('-'.repeat(72));
for (const a of answers) {
  const c = cur.get(a.no);
  const want = a.value !== undefined ? a.value : a.text;
  if (!c || c.error) { bad++; console.log(`${String(a.no).padStart(4)}  [X]    ${c ? c.error : '未取到'}`); continue; }
  const cv = c.value;
  const same = Array.isArray(want)
    ? (c.kind === 'choice'
      // 多选题: 页面存的是拼接串（可能被排序），按字符集合比较
      ? String(cv || '').split('').sort().join('') === want.map(String).sort().join('')
      // 多空文本题: 按空逐个比较
      : (Array.isArray(cv) && cv.length === want.length && want.every((w, i) => norm(w) === norm(cv[i]))))
    : norm(cv) === norm(want);
  if (same) { ok++; console.log(`${String(a.no).padStart(4)}  OK     ${show(want).slice(0, 52)}`); }
  else {
    bad++;
    console.log(`${String(a.no).padStart(4)}  不符   期望「${show(want).slice(0, 40)}」`);
    console.log(`             现值「${show(cv).slice(0, 40)}」`);
  }
}
console.log('-'.repeat(72));
console.log(`${noReload ? '(未刷新，仅读当前值)' : '刷新后核对'}: 一致 ${ok} / ${answers.length}${bad ? `，不一致 ${bad}` : ''}`);
console.log(bad ? '\n[X] 有内容没持久化 —— 可能「暂时保存」未生效，或页面结构变了。' : '\n草稿已持久化到服务器。');
ws.close();
process.exit(bad ? 1 : 0);
