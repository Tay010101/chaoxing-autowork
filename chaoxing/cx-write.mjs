// 学习通「作业作答」页通用写入器
//   - 选择题(单选/判断): 点选项 div，触发页面自己的 addChoice()
//   - 填空题/简答题/论述题: 调 UEditor API (setContent + sync)
// 全程不用鼠标坐标、不用全局 Ctrl+A，因此不受 iframe 嵌套影响。
//
// 用法:
//   node chaoxing/cx-write.mjs --plan  answers-cx.json          只推演，不写 (默认)
//   node chaoxing/cx-write.mjs --write answers-cx.json          写入并逐条校验
//   node chaoxing/cx-write.mjs --write --save answers-cx.json   写入 + 点「暂时保存」
//   --port N 指定调试端口 (默认 9222)
//
// answers-cx.json:
//   { "answers": [
//       { "no": 1,  "value": "B" },              // 选择题: value = A/B/C/D 或 true/false
//       { "no": 32, "text": "第一段\n\n第二段" }  // 文本题: \n\n 分段
//   ] }
//
// 永不点击「提交」。
import fs from 'node:fs';
import path from 'node:path';
import { listPages, fatal, WS } from './lib.mjs';

function parseArgs(argv) {
  const o = { mode: 'plan', save: false, port: '9222', file: null };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--plan') o.mode = 'plan';
    else if (a === '--write') o.mode = 'write';
    else if (a === '--save') o.save = true;
    else if (a === '--port') o.port = argv[++i];
    else if (!a.startsWith('-')) o.file = a;
  }
  if (o.save && o.mode !== 'write') { console.error('[X] --save 只能和 --write 一起用'); process.exit(1); }
  return o;
}

const opt = parseArgs(process.argv.slice(2));
if (!opt.file) { console.error('用法: node chaoxing/cx-write.mjs [--plan|--write] [--save] answers-cx.json'); process.exit(1); }
if (!fs.existsSync(opt.file)) { console.error(`[X] 找不到答案文件: ${opt.file}`); process.exit(1); }

const raw = JSON.parse(fs.readFileSync(opt.file, 'utf8'));
const answers = Array.isArray(raw) ? raw : raw.answers;
if (!Array.isArray(answers) || !answers.length) { console.error('[X] 答案文件里没有 answers 数组'); process.exit(1); }

const list = await listPages(opt.port).catch(fatal);
const page = list.find((t) => t.type === 'page' && t.webSocketDebuggerUrl && /dowork/.test(t.url));
if (!page) {
  fatal(new Error('没找到作业作答页（URL 含 dowork）。先在 Edge 里打开作业页 —— 见 WORKFLOW.md 第 4 节。'));
}

const ws = new WS(page.webSocketDebuggerUrl);
await ws.connect();
await ws.send('Runtime.enable');

const evaluate = async (expression) => {
  const r = await ws.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true, userGesture: true });
  if (r.exceptionDetails) throw new Error('页面求值出错: ' + (r.exceptionDetails.exception?.description || JSON.stringify(r.exceptionDetails)));
  return r.result.value;
};

const textToHtml = (t) => String(t).replace(/\r\n/g, '\n').split(/\n{2,}/)
  .map((p) => '<p>' + p.replace(/\n/g, '<br>') + '</p>').join('');

// ---------- 页面内工具函数（注入一次） ----------
const HELPERS = `
window.__cx = {
  blockOf(no) {
    return Array.from(document.querySelectorAll('.questionLi'))
      .find(b => { const h = b.querySelector('h3.mark_name,.mark_name'); return h && new RegExp('^\\\\s*' + no + '\\\\s*[.、]').test(h.innerText.trim()); });
  },
  editorOf(block) {
    const inst = window.UE && window.UE.instants ? window.UE.instants : {};
    const k = Object.keys(inst).find(k => block.contains(inst[k].container));
    return k ? { key: k, ed: inst[k] } : null;
  },
  // 一道填空题可能有多个空，每个空是独立的 UEditor 实例 + 独立隐藏 textarea。
  // 按 DOM 顺序返回全部，必须全写，不能只写第一个。
  editorsOf(block) {
    const inst = window.UE && window.UE.instants ? window.UE.instants : {};
    return Object.keys(inst)
      .filter(k => block.contains(inst[k].container))
      .map(k => ({ key: k, ed: inst[k], textareaId: inst[k].textarea ? inst[k].textarea.id : '' }))
      .sort((a, b) => (a.ed.container.compareDocumentPosition(b.ed.container) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1));
  },
  optOf(block, value) {
    return Array.from(block.querySelectorAll('.stem_answer > div[role=radio], .stem_answer > div[role=checkbox]'))
      .find(o => { const s = o.querySelector('span[data]'); return s && s.getAttribute('data') === String(value); });
  },
  // 多选题: 逐个点选需要的、取消不需要的。
  // addMultipleChoice 不清空其它项（与单选的 addChoice 相反），所以可以逐项累加；
  // 页面可能把拼接结果 sortMultiAnswer 排序，所以调用方应按「集合」比较而不是按顺序。
  setMulti(block, values) {
    const qid = block.getAttribute('data');
    const want = new Set(values.map(String));
    const opts = Array.from(block.querySelectorAll('.stem_answer > div[role=checkbox]'));
    let clicks = 0;
    for (const o of opts) {
      const sp = o.querySelector('span[data]');
      const v = sp ? sp.getAttribute('data') : null;
      const should = want.has(v);
      const now = o.getAttribute('aria-checked') === 'true';
      if (should !== now) { o.click(); clicks++; }
    }
    const h = document.getElementById('answer' + qid);
    return { clicks, stored: h ? h.value : null };
  },
};
true`;
await evaluate(HELPERS);

// ---------- 推演 ----------
const plan = [];
for (const a of answers) {
  const info = await evaluate(`(() => {
    const b = window.__cx.blockOf(${JSON.stringify(String(a.no))});
    if (!b) return { error: '找不到第 ' + ${JSON.stringify(a.no)} + ' 题' };
    const qid = b.getAttribute('data');
    const typename = b.getAttribute('typename') || '';
    const eds = window.__cx.editorsOf(b);
    if (eds.length) {
      return {
        kind: 'editor', qid, typename,
        blankCount: eds.length,
        blanks: eds.map((x, i) => ({
          index: i, key: x.key, textareaId: x.textareaId,
          current: x.ed.getContentTxt ? (x.ed.getContentTxt() || '') : '',
        })),
      };
    }
    const hidden = document.getElementById('answer' + qid);
    const opts = Array.from(b.querySelectorAll('.stem_answer > div[role=radio], .stem_answer > div[role=checkbox]'))
      .map(o => { const s = o.querySelector('span[data]'); return { value: s ? s.getAttribute('data') : '?',
        role: o.getAttribute('role') || '',
        checked: o.getAttribute('aria-checked') === 'true', visible: (() => { const r = o.getBoundingClientRect(); return r.width > 2 && r.height > 2; })() }; });
    return { kind: 'choice', qid, typename, stored: hidden ? hidden.value : null,
             multi: opts.some(o => o.role === 'checkbox'), opts };
  })()`);

  if (info.error) { plan.push({ a, info, action: 'ERROR' }); continue; }

  if (info.kind === 'editor') {
    const raw = a.text;
    const blanks = Array.isArray(raw) ? raw.map((x) => String(x ?? '')) : (raw === undefined || raw === null ? [] : [String(raw)]);
    // 防线 1: 文本题必须给 text。若误用 value（把填空题当选择题写），绝不能继续 —— 否则会以空内容覆盖。
    if (!blanks.length || blanks.every((x) => !x.trim())) {
      plan.push({ a, info, action: `ERROR 这是文本题，必须用 "text" 字段，不能为空` +
        (a.value !== undefined ? `（你给的是 "value": ${JSON.stringify(a.value)}，键名写错了）` : '') });
      continue;
    }
    // 防线 2: 空的数量必须对得上。多空填空题若只给一整串，会被写进第一个框、其余空着 —— 必须报错。
    if (blanks.length !== info.blankCount) {
      plan.push({ a, info, action: `ERROR 这道题有 ${info.blankCount} 个空/答题框，答案却给了 ${blanks.length} 段。` +
        `请用数组按空填写，如 "text": ${JSON.stringify(info.blanks.map((b, i) => `第${i + 1}空`))}` });
      continue;
    }
    // getContentTxt() 会去掉段落分隔符，所以比较时忽略空白
    const same = blanks.every((w, i) => w.replace(/\s/g, '') === String(info.blanks[i].current).replace(/\s/g, ''));
    const desc = info.blankCount > 1
      ? `写入 ${info.blankCount} 个空 → ${info.blanks.map((b) => b.key).join(' / ')}`
      : `写入 ${blanks[0].length} 字 → ${info.blanks[0].key}`;
    plan.push({ a, info, blanks, action: same ? '跳过(已一致)' : desc });
  } else if (Array.isArray(a.value)) {
    // 多选题: value 是数组
    const wantSet = [...new Set(a.value.map(String))];
    if (!info.multi) {
      plan.push({ a, info, action: 'ERROR 这是单选题，value 不能是数组' });
      continue;
    }
    const missing = wantSet.filter((v) => !info.opts.some((o) => o.value === v));
    const notVisible = info.opts.filter((o) => wantSet.includes(o.value) && !o.visible).map((o) => o.value);
    if (missing.length) { plan.push({ a, info, action: `ERROR 没有值为「${missing.join(',')}」的选项（可选: ${info.opts.map((o) => o.value).join('/')}）` }); continue; }
    if (notVisible.length) { plan.push({ a, info, action: `ERROR 这些选项不可见: ${notVisible.join(',')}` }); continue; }
    const needClick = info.opts.filter((o) => wantSet.includes(o.value) !== o.checked).map((o) => o.value);
    const alreadyOk = needClick.length === 0;
    plan.push({ a, info, wantSet, action: alreadyOk ? '跳过(已选中)' : `多选: 调整 [${needClick.join(',')}] (现存储「${info.stored}」)` });
  } else {
    const want = String(a.value ?? '');
    if (info.multi) {
      plan.push({ a, info, action: `ERROR 这是多选题，value 必须是数组，如 ["A","C"]` });
      continue;
    }
    const hit = info.opts.find((o) => o.value === want);
    if (!hit) plan.push({ a, info, action: `ERROR 没有值为「${want}」的选项（可选: ${info.opts.map((o) => o.value).join('/')}）` });
    else if (!hit.visible) plan.push({ a, info, action: 'ERROR 目标选项不可见' });
    else if (hit.checked && info.stored === want) plan.push({ a, info, action: '跳过(已选中)' });
    else plan.push({ a, info, action: `点选项「${want}」 (现: ${info.stored})` });
  }
}

console.log(`${page.title}  [${opt.mode === 'write' ? '写入' : '推演'}]  共 ${plan.length} 条\n`);
let hasError = false;
for (const p of plan) {
  if (p.action.startsWith('ERROR')) hasError = true;
  console.log(`第 ${String(p.a.no).padStart(2)} 题  ${p.info.typename || '?'}  qid=${p.info.qid || '?'}`);
  const tgt = p.a.value !== undefined
    ? 'value=' + JSON.stringify(p.a.value)
    : 'text=' + JSON.stringify(p.blanks ? (p.blanks.length > 1 ? p.blanks : p.blanks[0]) : String(p.a.text ?? '')).slice(0, 60);
  console.log(`         目标: ${tgt}`);
  console.log(`         动作: ${p.action}`);
  if (p.info.blanks) {
    p.info.blanks.forEach((b, i) => {
      const mark = p.info.blankCount > 1 ? `空${i + 1} ` : '';
      console.log(`         现状: ${mark}${b.current ? b.current.length + ' 字「' + b.current.slice(0, 30) + '」' : '(空)'}  #${b.textareaId}`);
    });
  }
  if (p.info.opts) console.log(`         现状: 存储值「${p.info.stored}」 选项 ${p.info.opts.map((o) => o.value + (o.checked ? '✓' : '')).join(' ')}`);
}
if (hasError) { console.error('\n[X] 有无法定位的题，已中止。'); process.exit(1); }
if (opt.mode === 'plan') { console.log('\n（推演模式，未写入任何内容。加 --write 才会写。）'); ws.close(); process.exit(0); }

// ---------- 写入前备份（可回滚）----------
// 推演阶段已经拿到了每题的当前值，落盘一份，之后想改回去照着跑即可。
const toChange = plan.filter((p) => !p.action.startsWith('跳过'));
const backupPath = path.resolve(opt.file).replace(/\.json$/, '') + '.backup.json';
fs.writeFileSync(backupPath, JSON.stringify({
  _generatedBy: 'chaoxing/cx-write.mjs',
  _generatedAt: new Date().toISOString(),
  _note: '写入前的原值。要回滚：把 answers 换成这里的值，再跑一次 --write --save。',
  answers: toChange.map(({ a, info }) => (info.kind === 'editor'
    ? { no: a.no, text: info.blankCount > 1 ? info.blanks.map((b) => b.current) : info.blanks[0].current }
    : { no: a.no, value: info.stored })),
}, null, 2), 'utf8');
console.log(`\n原值已备份: ${backupPath}`);

// ---------- 写入 ----------
console.log('\n=== 写入 ===');
let fail = 0;
for (const p of plan) {
  if (p.action.startsWith('跳过')) { console.log(`第 ${p.a.no} 题: 跳过`); continue; }
  const { info, a } = p;

  // 二次防线: 写入循环绝不允许以空内容覆盖文本题，也不允许空数不匹配（推演已拦，这里兜底）
  if (info.kind === 'editor') {
    const bs = Array.isArray(a.text) ? a.text : [a.text];
    if (!bs.length || bs.every((x) => !String(x ?? '').trim())) {
      console.log(`第 ${a.no} 题: [X] text 为空，已跳过（拒绝清空文本题）`);
      fail++;
      continue;
    }
    if (bs.length !== info.blankCount) {
      console.log(`第 ${a.no} 题: [X] 空数不匹配（页面 ${info.blankCount} 个，答案 ${bs.length} 段），已跳过`);
      fail++;
      continue;
    }
  }

  const res = info.kind === 'editor'
    ? await evaluate(`(() => {
        const b = window.__cx.blockOf(${JSON.stringify(String(a.no))});
        const eds = window.__cx.editorsOf(b);
        const wants = ${JSON.stringify((Array.isArray(a.text) ? a.text : [a.text]).map((x) => textToHtml(x)))};
        if (eds.length !== wants.length) return { error: '答题框数量变了: 页面 ' + eds.length + ' 个, 答案 ' + wants.length + ' 段' };
        eds.forEach((e, i) => { e.ed.setContent(wants[i]); e.ed.sync(); });
        return {
          blanks: eds.map((e) => {
            const txt = e.ed.getContentTxt ? (e.ed.getContentTxt() || '') : '';
            const ta = document.getElementById(e.textareaId);
            return { key: e.key, textareaId: e.textareaId, text: txt, len: txt.length, textareaLen: ta ? ta.value.length : -1 };
          }),
        };
      })()`)
    : Array.isArray(a.value)
      ? await evaluate(`(() => {
          const b = window.__cx.blockOf(${JSON.stringify(String(a.no))});
          const r = window.__cx.setMulti(b, ${JSON.stringify(a.value.map(String))});
          return { readBack: r.stored, clicks: r.clicks };
        })()`)
      : await evaluate(`(() => {
        const b = window.__cx.blockOf(${JSON.stringify(String(a.no))});
        const qid = b.getAttribute('data');
        const o = window.__cx.optOf(b, ${JSON.stringify(String(a.value))});
        if (!o) return { error: '目标选项消失' };
        if (o.getAttribute('aria-checked') !== 'true') o.click();
        return { readBack: document.getElementById('answer' + qid).value,
                 checkedNow: o.getAttribute('aria-checked'),
                 checkedAll: Array.from(b.querySelectorAll('.stem_answer > div[role=radio], .stem_answer > div[role=checkbox]'))
                   .filter(x => x.getAttribute('aria-checked') === 'true')
                   .map(x => (x.querySelector('span[data]') || {}).getAttribute('data')) };
      })()`);

  if (res.error) { console.log(`第 ${a.no} 题: [X] ${res.error}`); fail++; continue; }

  if (info.kind === 'editor') {
    const wants = (Array.isArray(a.text) ? a.text : [a.text]).map((x) => String(x).replace(/\s/g, ''));
    const oks = res.blanks.map((b, i) => String(b.text).replace(/\s/g, '') === wants[i]);
    const allOk = oks.every(Boolean);
    if (!allOk) fail++;
    const shown = res.blanks.map((b, i) => `空${i + 1}「${b.text.slice(0, 20)}」${oks[i] ? 'OK' : '不符'}`).join('  ');
    console.log(`第 ${a.no} 题: ${allOk ? 'OK' : '不一致 !!'}  ${shown}`);
  } else if (Array.isArray(a.value)) {
    // 多选题: 页面可能对拼接结果排序，所以按「字符集合」比较
    const wantSet = a.value.map(String).sort().join('');
    const gotSet = String(res.readBack || '').split('').sort().join('');
    const ok = wantSet === gotSet;
    if (!ok) fail++;
    console.log(`第 ${a.no} 题: 隐藏域 =「${res.readBack}」 ${ok ? 'OK' : `期望集合「${wantSet}」不一致 !!`}  点击 ${res.clicks} 次`);
  } else {
    const ok = String(res.readBack) === String(a.value);
    if (!ok) fail++;
    console.log(`第 ${a.no} 题: 隐藏域 =「${res.readBack}」 ${ok ? 'OK' : '期望「' + a.value + '」不一致 !!'}  已选中[${res.checkedAll.join(',')}]`);
  }
}

// ---------- 可选: 暂时保存 ----------
// 两条路:
//   A. 页面上有「暂时保存」按钮 → 派发真实鼠标点击（点击前用 elementFromPoint 自校验，防误点提交）
//   B. 按钮不存在（实测某些加载方式下会被页面省略）→ 回退调页面自身的 saveWork()
//      saveWork() 就是该按钮 onclick 的实现：syncAnswer 全部题目 + saveAnswer() 带 &saveStatus=1 存草稿。
//      注意它与「提交」是两条完全不同的路径（提交走 submitValidate → ready2Submit），所以不会误提交。
function waitToast() {
  return (async () => {
    for (let i = 0; i < 40; i++) {
      await new Promise((r) => setTimeout(r, 250));
      try {
        const ts = await evaluate(`Array.from(document.querySelectorAll('div,span,p')).map(e=>(e.innerText||'').trim()).filter(x=>x&&x.length<30&&/保存成功|保存失败|正在保存|提交成功/.test(x))`);
        const hit = ts.find((x) => /保存成功|保存失败/.test(x));
        if (hit) return hit;
      } catch (e) { /* ignore */ }
    }
    return null;
  })();
}

if (opt.save) {
  console.log('\n=== 暂时保存 ===');
  const t = await evaluate(`(() => {
    const el = Array.from(document.querySelectorAll('a,button,div,span')).find(e => (e.innerText||'').trim() === '暂时保存');
    if (!el) return { error: '没找到按钮' };
    const r = el.getBoundingClientRect();
    const cx = Math.round(r.left + r.width/2), cy = Math.round(r.top + r.height/2);
    const hit = document.elementFromPoint(cx, cy);
    const ok = hit && (hit === el || el.contains(hit) || hit.contains(el));
    const hitText = hit ? (hit.innerText||'').trim() : '';
    return { x: cx, y: cy, ok: !!ok, hitText, dangerous: /提交/.test(hitText) };
  })()`);

  if (!t.error && t.ok && !t.dangerous) {
    const c = { x: t.x, y: t.y, button: 'left', clickCount: 1 };
    await ws.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: t.x, y: t.y });
    await ws.send('Input.dispatchMouseEvent', { type: 'mousePressed', ...c });
    await ws.send('Input.dispatchMouseEvent', { type: 'mouseReleased', ...c });
    console.log(`已点击「暂时保存」(${t.x}, ${t.y})`);
    const toast = await waitToast();
    console.log(toast ? `页面提示: ${toast}` : '[!] 没抓到保存提示，请人工确认');
    if (!toast) fail++;
  } else if (t.error === '没找到按钮') {
    // 回退: 调页面自身的保存函数
    console.log('[!] 页面上没有「暂时保存」按钮，回退调用页面自身的 saveWork()');
    const fn = await evaluate(`(() => ({ saveWork: typeof saveWork, saveAnswer: typeof saveAnswer, syncAnswer: typeof syncAnswer,
      setAllClozeAnswer: typeof setAllClozeAnswer, saveLock: typeof saveLock !== 'undefined' ? saveLock : null }))()`);
    console.log('    函数可用性: ' + JSON.stringify(fn));
    if (fn.saveWork !== 'function' || fn.saveLock === true) {
      console.error(`[X] saveWork 不可用或 saveLock 被占用 (${JSON.stringify(fn)})，未保存。请手动保存。`);
      fail++;
    } else {
      const res = await evaluate(`(() => { try { window.saveWork(); return { ok: true }; } catch (e) { return { ok: false, err: e.name + ': ' + e.message }; } })()`);
      if (!res.ok) {
        console.error(`[X] saveWork() 调用抛错: ${res.err}`);
        fail++;
      } else {
        console.log('    已调用 saveWork()（等价于点「暂时保存」，内部 saveStatus=1，非提交）');
        const toast = await waitToast();
        console.log(toast ? `页面提示: ${toast}` : '[!] 没抓到保存提示，请人工确认');
        if (!toast) fail++;
      }
    }
  } else {
    console.error(`[X] 保存按钮自校验失败 (${JSON.stringify(t)})，未点击。请手动点「暂时保存」。`);
    fail++;
  }
}

console.log(`\n${fail ? '[X] 有 ' + fail + ' 处失败，请人工核对' : '全部成功'}`);
console.log('提醒: 脚本不会点「提交」。请自己核对后手动提交作业。');
ws.close();
process.exit(fail ? 1 : 0);
