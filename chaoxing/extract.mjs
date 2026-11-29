// 学习通「作业作答」页 —— 只读抓题
// 把每道题的题干、题型、选项、当前答案导出成 questions.json，交给 solve.mjs 用 AI 解题。
// 严格只读：不点击、不写入、不改动任何答案。
//
// 用法:
//   node chaoxing/extract.mjs                         抓题并写入 chaoxing/questions.json
//   node chaoxing/extract.mjs --out work/q.json       指定输出
//   node chaoxing/extract.mjs --quiet                 不打印表格
//   --port N                                          调试端口 (默认 9222)
//
// 输出结构见 README.md「领域模型」。题型与控件机制由实测确定：
//   选择题 → .questionLi[data=qid] + hidden#answer<qid> + div[role=radio]，选项值在 span[data]
//   文本题 → UEditor 实例 (UE.instants)，正文在 getContentTxt()
import fs from 'node:fs';
import path from 'node:path';
import { listPages, fatal, WS } from './lib.mjs';

function parseArgs(argv) {
  const o = { out: path.join(import.meta.dirname, 'questions.json'), quiet: false, port: '9222' };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--out') o.out = argv[++i];
    else if (a === '--quiet') o.quiet = true;
    else if (a === '--port') o.port = argv[++i];
  }
  return o;
}
const opt = parseArgs(process.argv.slice(2));

const list = await listPages(opt.port).catch(fatal);
const page = list.find((t) => t.type === 'page' && t.webSocketDebuggerUrl && /dowork/.test(t.url));
if (!page) fatal(new Error('没找到作业作答页（URL 含 dowork）。先在 Edge 里打开作业页 —— 见 WORKFLOW.md 第 4 节。'));

const ws = new WS(page.webSocketDebuggerUrl);
await ws.connect();
await ws.send('Runtime.enable');

const EXPR = `(() => {
  const inst = (window.UE && window.UE.instants) ? window.UE.instants : {};
  const instList = Object.keys(inst).map((k) => ({ key: k, ed: inst[k] }));

  const clean = (s) => String(s == null ? '' : s).replace(/\\s+/g, ' ').trim();

  // 按文档顺序遍历：先记住最近的章节标题，再遇到 .questionLi 就归属过去
  let section = '(未分节)';
  const questions = [];

  for (const el of document.querySelectorAll('*')) {
    if (el.classList && el.classList.contains('questionLi')) {
      const head = el.querySelector('h3.mark_name, .mark_name');
      const headText = clean(head ? head.innerText : '');
      const noM = headText.match(/^(\\d+)\\s*[.、]/);
      const qid = el.getAttribute('data') || (el.id || '').replace('question', '');
      const typename = clean(el.getAttribute('typename'));

      // 题干：去掉题号前缀和开头的 (单选题) 之类
      let stem = headText.replace(/^\\d+\\s*[.、]\\s*/, '').replace(/^[（(][^）)]{1,10}题[）)]\\s*/, '');

      // 文本题：找归属本题的 UEditor 实例
      const mine = instList.filter(({ ed }) => el.contains(ed.container));
      const editors = mine.map(({ key, ed }) => ({
        key,
        textareaId: ed.textarea ? ed.textarea.id : '',
        text: ed.getContentTxt ? (ed.getContentTxt() || '') : '',
        html: ed.getContent ? (ed.getContent() || '') : '',
      }));

      // 选择题：选项
      const optEls = Array.from(el.querySelectorAll('.stem_answer > div[role=radio], .stem_answer > div[role=checkbox]'));
      const options = optEls.map((o) => {
        const sp = o.querySelector('span[data]');
        const p = o.querySelector('.answer_p');
        return {
          value: sp ? sp.getAttribute('data') : '',
          text: clean(p ? p.innerText : o.innerText),
          // 注意: data 值是被页面打乱的，显示顺序 A/B/C/D 与 data 值不一定对应
          role: o.getAttribute('role') || '',
        };
      });

      const ansHidden = document.getElementById('answer' + qid);
      const typeHidden = document.getElementById('answertype' + qid);

      // 分值：不同页面命名不一，探测常见几种，找不到就 null
      let score = null;
      const scoreEl = el.querySelector('[class*=score], [class*=Score], [class*=mark_fen]');
      if (scoreEl) { const m = clean(scoreEl.innerText).match(/(\\d+(?:\\.\\d+)?)\\s*分?/); if (m) score = m[1]; }

      questions.push({
        no: noM ? Number(noM[1]) : null,
        qid,
        typename,
        kind: editors.length ? 'text' : 'choice',
        section,
        stem,
        score,
        options,
        // 文本题: 单个空 → 字符串；多个空 → 数组（长度 = blankCount）。
        // 曾经这里只取第一个空，导致多空填空题的答案被整串塞进第一个框。
        currentAnswer: editors.length
          ? (editors.length === 1 ? (editors[0].text || '') : editors.map((e) => e.text || ''))
          : (ansHidden ? ansHidden.value : null),
        blankCount: editors.length || 0,
        blanks: editors.map((e, i) => ({ index: i, editorKey: e.key, textareaId: e.textareaId, current: e.text || '' })),
        choiceType: typeHidden ? typeHidden.value : null,
        // 多选题: answertype=1，选项是 role=checkbox、onclick=addMultipleChoice（可累加）
        multi: typeHidden ? typeHidden.value === '1' : options.some((o) => o.role === 'checkbox'),
        editorKey: editors.length ? editors[0].key : null,
        textareaId: editors.length ? editors[0].textareaId : (ansHidden ? ansHidden.id : null),
      });
      continue;
    }

    // 章节标题：短、且形如「一. 单选题（共10题，31分）」、且内部不含题目块
    const t = clean(el.innerText);
    if (t && t.length < 40 && /^[一二三四五六七八九十]+\\s*[.、]\\s*\\S/.test(t) && !el.querySelector('.questionLi')) {
      section = t;
    }
  }

  return { url: location.href, title: document.title, questions };
})()`;

const r = await ws.send('Runtime.evaluate', { expression: EXPR, returnByValue: true });
if (r.exceptionDetails) fatal(new Error('页面求值出错: ' + (r.exceptionDetails.exception?.description || JSON.stringify(r.exceptionDetails))));
const v = r.result.value;

if (!v.questions.length) fatal(new Error('没抓到任何题目 —— 页面结构可能变了，先跑 node chaoxing/survey.mjs 看看。'));

// 汇总章节
const sectionMap = new Map();
for (const q of v.questions) {
  if (!sectionMap.has(q.section)) sectionMap.set(q.section, { name: q.section, count: 0, types: new Set() });
  const s = sectionMap.get(q.section);
  s.count++;
  if (q.typename) s.types.add(q.typename);
}
const sections = [...sectionMap.values()].map((s) => {
  const m = s.name.match(/[（(]共\s*(\d+)\s*题[，,]\s*([\d.]+)\s*分[）)]/);
  return {
    name: s.name,
    count: s.count,
    types: [...s.types],
    declaredCount: m ? Number(m[1]) : null,
    totalScore: m ? Number(m[2]) : null,
  };
});

const out = {
  _generatedBy: 'chaoxing/extract.mjs',
  _generatedAt: new Date().toISOString(),
  source: { url: v.url, title: v.title, debugPort: opt.port },
  sections,
  questions: v.questions,
};

const outPath = path.resolve(opt.out);
fs.mkdirSync(path.dirname(outPath), { recursive: true });
fs.writeFileSync(outPath, JSON.stringify(out, null, 2), 'utf8');

if (!opt.quiet) {
  const pad = (s, n) => String(s).padEnd(n);
  console.log(`${v.title}\n${v.url}\n`);
  console.log('章节:');
  for (const s of sections) {
    const mismatch = s.declaredCount !== null && s.declaredCount !== s.count;
    console.log(`  ${s.name}  → 抓到 ${s.count} 题${s.totalScore !== null ? ` / 共 ${s.totalScore} 分` : ''}` +
      (mismatch ? `  [!] 与标题声明的 ${s.declaredCount} 题不符` : ''));
  }
  console.log(`\n共抓取 ${v.questions.length} 题\n`);
  console.log(pad('题号', 5) + pad('题型', 9) + pad('kind', 8) + pad('选项', 5) + pad('当前答案', 30) + '题干');
  console.log('-'.repeat(110));
  for (const q of v.questions) {
    const cur = q.kind === 'text'
      ? (q.blankCount > 1
        ? `${q.blankCount} 空 [${q.blanks.map((b) => (b.current ? b.current.length + '字' : '空')).join(' ')}]`
        : `${String(q.currentAnswer || '').length} 字`)
      : (q.currentAnswer ? `「${q.currentAnswer}」` : '(未答)');
    console.log(pad(q.no ?? '?', 5) + pad(q.typename || '?', 9) + pad(q.kind, 8) + pad(q.options.length || '-', 5) + pad(cur, 30) + q.stem.slice(0, 42));
  }
  const multi = v.questions.filter((q) => q.blankCount > 1);
  if (multi.length) {
    console.log(`\n[!] ${multi.length} 道题有多个空/多个答题框（答案必须分别是数组，不是一整串）:`);
    for (const q of multi) console.log(`      第 ${q.no} 题: ${q.blankCount} 空`);
  }
  const kinds = {};
  for (const q of v.questions) kinds[q.kind] = (kinds[q.kind] || 0) + 1;
  console.log(`\n题型分布: ${Object.entries(kinds).map(([k, n]) => `${k}=${n}`).join('  ')}`);
  const choiceNoOpt = v.questions.filter((q) => q.kind === 'choice' && !q.options.length);
  if (choiceNoOpt.length) console.log(`\n[!] ${choiceNoOpt.length} 道选择题没抓到选项: 第 ${choiceNoOpt.map((q) => q.no).join(',')} 题`);
  const noNo = v.questions.filter((q) => q.no === null);
  if (noNo.length) console.log(`[!] ${noNo.length} 道题没抓到题号`);
  console.log(`\n已写入: ${outPath}`);
}
ws.close();
