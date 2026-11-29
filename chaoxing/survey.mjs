// 学习通「作业作答」页全题普查（严格只读：不点击、不写入、不修改任何答案）
// 覆盖 5 种题型: 单选题 / 多选题 / 判断题 / 填空题 / 简答题 / 论述题
// 用法: node chaoxing/survey.mjs [端口]
import { listPages, fatal, WS } from './lib.mjs';

const PORT = String(process.argv[2] || 9222);
const list = await listPages(PORT).catch(fatal);
const page = list.find((t) => t.type === 'page' && t.webSocketDebuggerUrl && /dowork/.test(t.url));
if (!page) {
  fatal(new Error('没找到作业作答页（URL 含 dowork）。先在 Edge 里打开作业页 —— 见 WORKFLOW.md 第 4 节。'));
}
console.log(`${page.title}\n${page.url}\n`);

const ws = new WS(page.webSocketDebuggerUrl);
await ws.connect();
await ws.send('Runtime.enable');

const EXPR = `(() => {
  const inst = (window.UE && window.UE.instants) ? window.UE.instants : {};
  const instList = Object.keys(inst).map((k) => ({ key: k, ed: inst[k] }));
  const blocks = Array.from(document.querySelectorAll('.questionLi'));

  const sections = Array.from(document.querySelectorAll('h1,h2,h3,.mark_title,[class*=section],[class*=partTitle]'))
    .map((e) => (e.innerText || '').replace(/\\s+/g, ' ').trim())
    .filter((t) => /^[一二三四五六七八九十]+\\s*[.、]/.test(t) && t.length < 40);

  const rows = blocks.map((b, idx) => {
    const head = b.querySelector('h3.mark_name, .mark_name');
    const headText = head ? (head.innerText || '').replace(/\\s+/g, ' ').trim() : '';
    const noM = headText.match(/^(\\d+)\\s*[.、]/);
    const qid = b.getAttribute('data') || (b.id || '').replace('question', '');
    const typename = b.getAttribute('typename') || '';
    const typeHidden = document.getElementById('answertype' + qid);
    const ansHidden = document.getElementById('answer' + qid);

    // 选择题的选项: div[role=radio] / div[role=checkbox]
    const optEls = Array.from(b.querySelectorAll('.stem_answer > div[role=radio], .stem_answer > div[role=checkbox], [onclick*=addChoice]'));
    const opts = optEls.map((o) => {
      const sp = o.querySelector('span[data]');
      const r = o.getBoundingClientRect();
      const st = getComputedStyle(o);
      return {
        value: sp ? sp.getAttribute('data') : '(无 data)',
        text: (o.innerText || '').replace(/\\s+/g, ' ').trim().slice(0, 30),
        checked: o.getAttribute('aria-checked') === 'true',
        hasOnclick: /addChoice/.test(o.getAttribute('onclick') || ''),
        visible: r.width > 2 && r.height > 2 && st.display !== 'none' && st.visibility !== 'hidden',
      };
    });

    const myEditors = instList.filter(({ ed }) => b.contains(ed.container)).map(({ key, ed }) => ({
      key,
      textareaId: ed.textarea ? ed.textarea.id : '',
      htmlLen: (ed.getContent() || '').length,
      plainLen: ed.getContentTxt ? (ed.getContentTxt() || '').length : -1,
    }));

    const checkedOpt = opts.find((o) => o.checked);

    return {
      idx, no: noM ? noM[1] : '?', qid, typename,
      head: headText.slice(0, 70),
      storedAnswer: ansHidden ? ansHidden.value : null,
      answerType: typeHidden ? typeHidden.value : null,
      optCount: opts.length,
      opts,
      checkedValue: checkedOpt ? checkedOpt.value : null,
      choiceConsistent: ansHidden ? (checkedOpt ? checkedOpt.value === ansHidden.value : ansHidden.value === '') : null,
      choiceOperable: opts.length > 0 && opts.every((o) => o.hasOnclick && o.visible),
      editors: myEditors,
      editorOperable: myEditors.length > 0 && myEditors.every((e) => !!e.textareaId),
      answered: myEditors.length ? myEditors.some((e) => e.plainLen > 0)
        : (ansHidden ? String(ansHidden.value).length > 0 : false),
    };
  });

  return { sections: Array.from(new Set(sections)), rows, editorCount: instList.length };
})()`;

const r = await ws.send('Runtime.evaluate', { expression: EXPR, returnByValue: true });
if (r.exceptionDetails) {
  console.error('求值出错: ' + (r.exceptionDetails.exception?.description || JSON.stringify(r.exceptionDetails)));
  process.exit(1);
}
const v = r.result.value;

console.log('章节结构:');
for (const s of v.sections) console.log('  ' + s);
console.log(`\n共 ${v.rows.length} 题, UEditor 实例 ${v.editorCount} 个\n`);

const pad = (s, n) => String(s).padEnd(n);
console.log(pad('题号', 5) + pad('题型', 9) + pad('qid', 12) + pad('选项', 5) + pad('当前答案', 26) + '可操作性');
console.log('-'.repeat(104));
for (const x of v.rows) {
  let ans;
  if (x.editors.length) {
    ans = x.editors.map((e) => `${e.key.replace('ueditorInstant', 'U')}=${e.plainLen}字`).join(' ');
  } else {
    ans = x.storedAnswer === null ? '(无隐藏域)' : `「${x.storedAnswer}」 ←选中「${x.checkedValue}」`;
  }
  const ok = x.editors.length
    ? (x.editorOperable ? 'OK UEditor API' : '不可用')
    : (x.choiceOperable ? 'OK 点选项div' : '不可用');
  console.log(pad(x.no, 5) + pad(x.typename || '?', 9) + pad(x.qid, 12) + pad(x.optCount || '-', 5) + pad(ans, 26) + ok);
}

console.log('\n=== 一致性校验（只读）===');
const choiceRows = v.rows.filter((x) => x.optCount > 0);
const bad = choiceRows.filter((x) => x.choiceConsistent === false);
console.log(`选择题 ${choiceRows.length} 道: 隐藏域答案与页面高亮选项一致 ${choiceRows.length - bad.length}/${choiceRows.length}` +
  (bad.length ? `  ← 不一致: ${bad.map((x) => '第' + x.no + '题').join(',')}` : ''));
console.log(`选择题选项全部可点(有 onclick 且可见): ${choiceRows.filter((x) => x.choiceOperable).length}/${choiceRows.length}`);

const editorRows = v.rows.filter((x) => x.editors.length);
console.log(`UEditor 题 ${editorRows.length} 道: 实例与 textarea 绑定齐全 ${editorRows.filter((x) => x.editorOperable).length}/${editorRows.length}`);

console.log('\n=== 按题型汇总 ===');
const byType = {};
for (const x of v.rows) {
  const t = x.typename || '(未知)';
  byType[t] = byType[t] || { n: 0, nos: [], mech: new Set(), ok: true, ans: 0 };
  byType[t].n++;
  byType[t].nos.push(x.no);
  if (x.editors.length) byType[t].mech.add('UEditor(UE.instants → setContent/sync)');
  else byType[t].mech.add('div[role=radio] + hidden#answer<qid>');
  if (!(x.editors.length ? x.editorOperable : x.choiceOperable)) byType[t].ok = false;
  if (x.answered) byType[t].ans++;
}
for (const [t, d] of Object.entries(byType)) {
  console.log(`  ${pad(t, 8)} ${pad(d.n + ' 题', 7)} 题号 ${d.nos.join(',')}`);
  console.log(`           机制: ${[...d.mech].join(' / ')}`);
  console.log(`           可操作: ${d.ok ? '是' : '否'}   已作答: ${d.ans}/${d.n}`);
}

console.log('\n=== 全文作答状态 ===');
console.log(`  已作答 ${v.rows.filter((x) => x.answered).length} / ${v.rows.length} 题`);
const unanswered = v.rows.filter((x) => !x.answered).map((x) => x.no);
console.log(`  未作答: ${unanswered.length ? unanswered.join(',') : '无'}`);
console.log('\n（本脚本只读，未点击任何选项、未写入任何内容）');
ws.close();
