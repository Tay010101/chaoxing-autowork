// 学习通作业 —— AI 解题器
// 读 extract.mjs 产出的 questions.json，用 AI 逐题作答，产出 cx-write.mjs 能直接吃的 answers-cx.json。
//
// 两种 provider（可插拔，由 --provider 选）:
//   openai  OpenAI 兼容的 /v1/chat/completions 接口。DeepSeek / 硅基流动 / 智谱 / OpenRouter 都适用。
//   agent   不调外部 API：把题目导成一份「解题任务包」，交给 AI agent 桌面端（或你自己）作答，
//           按包里的格式把结果写成 answers-cx.json 即可。零配置、不需要 key。
//
// 用法:
//   node chaoxing/solve.mjs                               用 secrets.json 里的配置解题
//   node chaoxing/solve.mjs --provider agent               导出任务包（不调 API）
//   node chaoxing/solve.mjs --only 1,2,3                   只解指定题号
//   node chaoxing/solve.mjs --types 单选题,判断题          只解指定题型
//   node chaoxing/solve.mjs --dry-run                      只打印将要发送的请求，不调用
//   node chaoxing/solve.mjs --skip-answered                跳过已有答案的题
//   --in <questions.json>  --out <answers-cx.json>  --config <secrets.json>
//   --concurrency N  --model M  --base-url U
//
// 安全: API key 只从本地配置文件或环境变量读，永不打印（错误信息里也会打码）。
import fs from 'node:fs';
import path from 'node:path';

const HERE = import.meta.dirname;

function parseArgs(argv) {
  const o = {
    in: path.join(HERE, 'questions.json'),
    out: path.join(HERE, 'answers-cx.json'),
    config: path.join(HERE, 'secrets.json'),
    provider: null, model: null, baseUrl: null, apiKey: null, keyFile: null,
    port: null,
    only: null, types: null,
    concurrency: null, temperature: 0,
    dryRun: false, skipAnswered: false, quiet: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--in') o.in = argv[++i];
    else if (a === '--out') o.out = argv[++i];
    else if (a === '--config') o.config = argv[++i];
    else if (a === '--provider') o.provider = argv[++i];
    else if (a === '--model') o.model = argv[++i];
    else if (a === '--base-url') o.baseUrl = argv[++i];
    else if (a === '--key-file') o.keyFile = argv[++i];
    else if (a === '--only') o.only = argv[++i].split(',').map((s) => Number(s.trim())).filter(Number.isFinite);
    else if (a === '--types') o.types = argv[++i].split(',').map((s) => s.trim()).filter(Boolean);
    else if (a === '--concurrency') o.concurrency = Number(argv[++i]);
    else if (a === '--temperature') o.temperature = Number(argv[++i]);
    else if (a === '--course') o.course = argv[++i];
    else if (a === '--dry-run') o.dryRun = true;
    else if (a === '--skip-answered') o.skipAnswered = true;
    else if (a === '--quiet') o.quiet = true;
    else if (a === '--help' || a === '-h') o.help = true;
  }
  return o;
}
const opt = parseArgs(process.argv.slice(2));

if (opt.help) {
  console.log(fs.readFileSync(new URL(import.meta.url), 'utf8').split('\n').slice(0, 25).map((l) => l.replace(/^\/\/ ?/, '')).join('\n'));
  process.exit(0);
}

// ---------- 配置 ----------
function loadConfig(file) {
  if (!fs.existsSync(file)) return {};
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (e) {
    console.error(`[X] 配置文件不是合法 JSON: ${file}\n    ${e.message}`);
    process.exit(1);
  }
}
const cfg = loadConfig(opt.config);
const provider = opt.provider || cfg.provider || 'openai';
const baseUrl = (opt.baseUrl || cfg.baseUrl || 'https://api.deepseek.com').replace(/\/+$/, '');
const model = opt.model || cfg.model || 'deepseek-chat';
const concurrency = Math.max(1, opt.concurrency || cfg.concurrency || 3);
const temperature = opt.temperature ?? cfg.temperature ?? 0;
// key 来源，优先级: 环境变量 > secrets.json 的 apiKey > keyFile 指向的文件。
// keyFile 让你把 key 留在自己的文件里（相对路径按 secrets.json 所在目录解析），不必复制到配置里。
function readKeyFromFile(p) {
  if (!p) return '';
  const abs = path.isAbsolute(p) ? p : path.resolve(path.dirname(path.resolve(opt.config)), p);
  if (!fs.existsSync(abs)) {
    console.error(`[X] keyFile 指向的文件不存在: ${abs}`);
    process.exit(1);
  }
  const txt = fs.readFileSync(abs, 'utf8');
  // 文件里可能只有 key，也可能是 "API key: sk-xxx" 这类写法，统一抓第一个 sk- 开头的串
  const m = txt.match(/sk-[A-Za-z0-9_-]{16,}/);
  return (m ? m[0] : (txt.trim().split(/\s+/)[0] || '')).trim();
}

const keyFilePath = opt.keyFile || cfg.keyFile || '';
const apiKey = (process.env.DEEPSEEK_API_KEY || process.env.OPENAI_API_KEY || cfg.apiKey || readKeyFromFile(keyFilePath) || '').trim();
// 打码规则: 一个字符都不露，只报长度 —— 足够确认「读到了哪个 key」，又不会泄露
const maskKey = (s) => {
  const t = String(s || '');
  return t ? `***MASKED***(len=${t.length})` : '(未设置)';
};
// 响应体不能整体打码，否则把真正的错误信息也抹掉了 —— 只替换里面的 key 样式串
const redact = (s) => String(s || '').replace(/sk-[A-Za-z0-9_-]{8,}/g, 'sk-***REDACTED***');
// 提前校验 key，把 fetch 的天书报错挡在前面
const keyIssue = (() => {
  if (!apiKey) return null;
  const chars = [...apiKey];
  const bad = chars.findIndex((c) => c.charCodeAt(0) > 255);
  if (bad >= 0) return `第 ${bad + 1} 个字符不是 ASCII（"${chars[bad]}"）—— key 里混进了中文或全角字符，请重新完整复制`;
  if (/\s/.test(apiKey)) return 'key 里含空白字符（多余的空格或换行），请去掉';
  return null;
})();

if (!fs.existsSync(opt.in)) {
  console.error(`[X] 找不到题目文件: ${opt.in}\n    先跑: node chaoxing/extract.mjs`);
  process.exit(1);
}
const qFile = JSON.parse(fs.readFileSync(opt.in, 'utf8'));
let questions = qFile.questions || [];
if (!questions.length) {
  console.error('[X] 题目文件里没有 questions 数组');
  process.exit(1);
}

// ---------- 选题 ----------
const allCount = questions.length;
if (opt.only) questions = questions.filter((q) => opt.only.includes(q.no));
if (opt.types) questions = questions.filter((q) => opt.types.includes(q.typename));
const skippedAnswered = [];
if (opt.skipAnswered) {
  questions = questions.filter((q) => {
    if (String(q.currentAnswer || '').trim().length > 0) { skippedAnswered.push(q.no); return false; }
    return true;
  });
  if (skippedAnswered.length) console.log(`--skip-answered: 跳过已有答案的 ${skippedAnswered.length} 题 (第 ${skippedAnswered.join(',')} 题)`);
}
if (!questions.length) {
  console.error('[X] 筛选后没有题目可解');
  process.exit(1);
}

// ---------- 提示词 ----------
// 课程名影响提示词。不同作业属于不同课程，用 --course 覆盖，别让模型带着错误的学科背景答题。
const COURSE = opt.course || cfg.courseName || 'Python 网络爬虫 / requests / BeautifulSoup / robots 协议 相关课程';

const SYSTEM = `你是一位严谨的课程助教，负责批改并作答《${COURSE}》的作业题。
硬性要求：
1. 只依据题目给出的信息作答，不要编造题干中不存在的前提。
2. 必须严格输出 JSON，不要输出任何解释性文字，不要用 markdown 代码块包裹。
3. 不确定时给出你认为最可能正确的答案，不要留空。`;

function buildMessages(q) {
  const lines = [];
  lines.push(`题型：${q.typename}`);
  if (q.section) lines.push(`章节：${q.section}`);
  lines.push(`题目：${q.stem}`);

  if (q.kind === 'choice') {
    lines.push('选项：');
    // 统一按 A/B/C/D 编号，避免选项值本身是 true/false 这类非字母值
    q.options.forEach((o, i) => lines.push(`${String.fromCharCode(65 + i)}. ${o.text}`));
    lines.push('');
    if (q.multi) {
      lines.push('这是 **多选题**，正确选项可能不止一个。');
      lines.push('请只输出 JSON：{"choices":["A","C"]}  只填正确选项的字母，按字母升序');
    } else {
      lines.push('请只输出 JSON：{"choice":"<正确选项的字母，如 A>"}');
    }
    return [
      { role: 'system', content: SYSTEM },
      { role: 'user', content: lines.join('\n') },
    ];
  }

  // 多空填空题: 页面上每个空是一个独立答题框，必须按空分别给答案，不能合并成一串
  if (q.blankCount > 1) {
    lines.push('');
    lines.push(`注意：这道题有 ${q.blankCount} 个空，每个空是一个独立的答题框。`);
    lines.push(`请只输出 JSON：{"texts":["第1空答案","第2空答案",...]}  数组长度必须正好是 ${q.blankCount}`);
    lines.push('要求：每一项只填对应那一个空的内容（一个词或短语），不要把多个空的内容合并到一项里，也不要重复题干、不要加序号。');
    return [
      { role: 'system', content: SYSTEM },
      { role: 'user', content: lines.join('\n') },
    ];
  }

  const guide = {
    填空题: '只需填出空处的内容，一个词或短语即可，不要重复题干、不要加序号或解释。',
    简答题: '分点作答，条理清楚，控制在 100-250 字。',
    论述题: '分点展开论述，要有论证和举例，控制在 300-500 字。',
  }[q.typename] || '简明作答，控制在 100-250 字。';

  lines.push('');
  lines.push(`请只输出 JSON：{"text":"<完整答案>"}`);
  lines.push(`要求：${guide}`);
  return [
    { role: 'system', content: SYSTEM },
    { role: 'user', content: lines.join('\n') },
  ];
}

// ---------- 容错 JSON 解析 ----------
function parseModelJson(raw) {
  let s = String(raw || '').trim();
  // 去掉 markdown 代码块围栏
  s = s.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '').trim();
  try { return JSON.parse(s); } catch (e) { /* 继续尝试 */ }
  // 抓第一个平衡的 {...}
  const start = s.indexOf('{');
  if (start >= 0) {
    let depth = 0, inStr = false, esc = false;
    for (let i = start; i < s.length; i++) {
      const c = s[i];
      if (esc) { esc = false; continue; }
      if (c === '\\') { esc = true; continue; }
      if (c === '"') { inStr = !inStr; continue; }
      if (inStr) continue;
      if (c === '{') depth++;
      else if (c === '}') {
        depth--;
        if (depth === 0) {
          try { return JSON.parse(s.slice(start, i + 1)); } catch (e2) { break; }
        }
      }
    }
  }
  return null;
}

// ---------- provider: openai 兼容 ----------
function endpointOf(base) {
  // DeepSeek 的 base 是 https://api.deepseek.com，OpenAI SDK 风格则常带 /v1
  return /\/v\d+$/.test(base) ? `${base}/chat/completions` : `${base}/v1/chat/completions`;
}

async function callOpenAI(messages, { retryStrict = false } = {}) {
  const url = endpointOf(baseUrl);
  const body = {
    model,
    messages,
    temperature,
    response_format: { type: 'json_object' },
  };
  if (retryStrict) {
    body.messages = [
      ...messages,
      { role: 'user', content: '你上一次的输出不是合法 JSON。这次只输出一个 JSON 对象，不要任何其他字符。' },
    ];
  }
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 180000);
  let res;
  try {
    res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
      body: JSON.stringify(body),
      signal: ctl.signal,
    });
  } catch (e) {
    clearTimeout(timer);
    // HTTP 头只允许 Latin-1，key 里混入非 ASCII 时 fetch 会抛这个很难懂的错
    if (/ByteString|greater than 255/i.test(e.message)) {
      throw new Error('API key 含非 ASCII 字符，无法作为 HTTP 头发送。请重新完整复制 key（注意别带入中文或全角字符）');
    }
    throw new Error(`请求失败: ${e.message}${e.cause ? ' / ' + e.cause.code : ''}`);
  }
  clearTimeout(timer);

  const text = await res.text();
  if (!res.ok) {
    const hint = res.status === 401 ? '\n    401 = key 无效或未设置。检查 chaoxing/secrets.json 的 apiKey。'
      : res.status === 402 ? '\n    402 = 账户余额不足。'
        : res.status === 429 ? '\n    429 = 触发限流，降低 --concurrency 后重试。'
          : res.status === 404 ? `\n    404 = 端点或模型名不对。当前: ${url} model=${model}` : '';
    throw new Error(`HTTP ${res.status}${hint}\n    响应: ${redact(text.slice(0, 300))}`);
  }
  let j;
  try { j = JSON.parse(text); } catch (e) { throw new Error('响应不是 JSON: ' + text.slice(0, 200)); }
  const content = j.choices?.[0]?.message?.content;
  if (!content) throw new Error('响应里没有 choices[0].message.content: ' + JSON.stringify(j).slice(0, 200));
  return { content, usage: j.usage || null };
}

// ---------- provider: agent 任务包 ----------
function emitAgentPack() {
  const lines = [];
  lines.push('# 学习通作业解题任务包');
  lines.push('');
  lines.push(`来源: ${qFile.source?.title || '?'} — ${qFile.source?.url || '?'}`);
  lines.push(`生成时间: ${new Date().toISOString()}`);
  lines.push(`共 ${questions.length} 题`);
  lines.push('');
  lines.push('## 给你的指令');
  lines.push('');
  lines.push('逐题解答，然后把结果写成 JSON 文件，保存到：');
  lines.push('');
  lines.push('```');
  lines.push(path.resolve(opt.out));
  lines.push('```');
  lines.push('');
  lines.push('格式（选择题用 `value`，文本题用 `text`）：');
  lines.push('');
  lines.push('```json');
  lines.push('{ "answers": [ { "no": 1, "value": "B" }, { "no": 32, "text": "第一段\\n\\n第二段" } ] }');
  lines.push('```');
  lines.push('');
  lines.push('要点：');
  lines.push('- 选择题的 `value` 填**选项字母**（A/B/C/D），不要填选项原文');
  lines.push('- 文本题的 `text` 用 `\\n\\n` 分段');
  lines.push('- 只写你确实要提交的题目；不写的题会被跳过');
  lines.push('- 写完后用 `node chaoxing/cx-write.mjs --plan <上面的文件>` 推演核对');
  lines.push('');
  lines.push('---');
  lines.push('');
  lines.push('## 题目');
  lines.push('');
  for (const q of questions) {
    lines.push(`### 第 ${q.no} 题（${q.typename}）`);
    lines.push('');
    if (q.section) lines.push(`> 所属：${q.section}`);
    lines.push('');
    lines.push(`**题干**：${q.stem}`);
    lines.push('');
    if (q.kind === 'choice') {
      q.options.forEach((o, i) => lines.push(`- ${String.fromCharCode(65 + i)}. ${o.text}`));
      lines.push('');
      lines.push(`当前答案：${q.currentAnswer ? '`' + q.currentAnswer + '`' : '(未答)'}`);
      lines.push('');
      lines.push('答：`value = ?`');
    } else {
      lines.push(`当前答案：${String(q.currentAnswer || '').trim() ? '`' + String(q.currentAnswer).slice(0, 60) + '…`' : '(未答)'}`);
      lines.push('');
      lines.push('答：`text = ?`');
    }
    lines.push('');
  }
  return lines.join('\n');
}

// ---------- 主流程 ----------
const t0 = Date.now();
const answers = [];
const failures = [];

if (provider === 'agent') {
  const packPath = path.resolve(opt.out).replace(/\.json$/, '') + '.prompt.md';
  fs.mkdirSync(path.dirname(packPath), { recursive: true });
  fs.writeFileSync(packPath, emitAgentPack(), 'utf8');
  console.log(`provider=agent（不调用外部 API）`);
  console.log(`已导出 ${questions.length} 道题的任务包:\n  ${packPath}`);
  console.log(`\n请（让桌面端 AI 或你自己）按任务包里的格式把答案写到:\n  ${path.resolve(opt.out)}`);
  console.log(`\n然后推演核对:\n  node chaoxing/cx-write.mjs --plan ${path.relative(process.cwd(), path.resolve(opt.out))}`);
  process.exit(0);
}

if (provider !== 'openai') {
  console.error(`[X] 不认识的 provider: ${provider}（支持 openai / agent）`);
  process.exit(1);
}

console.log(`provider=openai  endpoint=${endpointOf(baseUrl)}  model=${model}`);
console.log(`key=${apiKey ? maskKey(apiKey) : '(未设置 —— 请写进 ' + opt.config + ')'}  concurrency=${concurrency}  temperature=${temperature}`);
console.log(`待解 ${questions.length} 题${questions.length !== allCount ? ` (共 ${allCount} 题，已筛选)` : ''}\n`);

if (keyIssue) {
  console.error(`[X] API key 有问题: ${keyIssue}\n    位置: ${opt.config}`);
  process.exit(1);
}
if (!apiKey && !opt.dryRun) {
  console.error(`[X] 没有 API key。两种办法：\n    1) 建 ${opt.config}，内容 {"apiKey":"sk-..."}（推荐，也可顺手写 baseUrl/model）\n    2) 设环境变量 DEEPSEEK_API_KEY\n    或者用 --provider agent 走桌面端 AI，不需要 key。`);
  process.exit(1);
}

if (opt.dryRun) {
  const preview = questions.slice(0, 3);
  for (const q of preview) {
    const msgs = buildMessages(q);
    console.log(`--- 第 ${q.no} 题 (${q.typename}) 将要发送 ---`);
    console.log(msgs[1].content);
    console.log('');
  }
  console.log(`(共 ${questions.length} 题，上面只显示前 ${preview.length} 题)`);
  console.log('--dry-run，未调用 API。');
  process.exit(0);
}

// 并发池
let cursor = 0;
let done = 0;
async function worker() {
  for (;;) {
    const i = cursor++;
    if (i >= questions.length) return;
    const q = questions[i];
    let ok = null, err = null;
    for (let attempt = 0; attempt < 2 && !ok; attempt++) {
      try {
        const msgs = buildMessages(q);
        const { content } = await callOpenAI(msgs, { retryStrict: attempt === 1 });
        const parsed = parseModelJson(content);
        if (!parsed) { err = new Error('模型输出无法解析为 JSON: ' + String(content).slice(0, 120)); continue; }
        if (q.kind === 'choice') {
          if (q.multi) {
            // 多选题: 要一组字母
            const letters = Array.isArray(parsed.choices) ? parsed.choices.map((x) => String(x ?? '').trim().toUpperCase()) : null;
            if (!letters || !letters.length) {
              err = new Error(`多选题需要 {"choices":[...]}，模型给的是 ${JSON.stringify(parsed.choices ?? parsed.choice ?? null)}`);
              continue;
            }
            const vals = [];
            let bad = null;
            for (const letter of letters) {
              const idx = letter.charCodeAt(0) - 65;
              if (!/^[A-Z]$/.test(letter) || idx < 0 || idx >= q.options.length) { bad = letter; break; }
              vals.push(q.options[idx].value);
            }
            if (bad) { err = new Error(`模型给出的选项「${bad}」不在范围内（本题 ${q.options.length} 个选项）`); continue; }
            ok = { no: q.no, value: [...new Set(vals)] };
            continue;
          }
          const letter = String(parsed.choice || '').trim().toUpperCase();
          const idx = letter.charCodeAt(0) - 65;
          if (!/^[A-Z]$/.test(letter) || idx < 0 || idx >= q.options.length) {
            err = new Error(`模型给出的选项「${parsed.choice}」不在范围内（本题 ${q.options.length} 个选项）`);
            continue;
          }
          ok = { no: q.no, value: q.options[idx].value };
        } else if (q.blankCount > 1) {
          // 多空填空题: 必须是长度等于空数的数组
          const arr = Array.isArray(parsed.texts) ? parsed.texts.map((x) => String(x ?? '').trim()) : null;
          if (!arr || arr.length !== q.blankCount || arr.some((x) => !x)) {
            err = new Error(`需要 ${q.blankCount} 个空的答案数组，模型给的是 ${JSON.stringify(parsed.texts ?? parsed.text ?? null)}`);
            continue;
          }
          ok = { no: q.no, text: arr };
        } else {
          const text = String(parsed.text ?? '').trim();
          if (!text) { err = new Error('模型返回的 text 为空'); continue; }
          ok = { no: q.no, text };
        }
      } catch (e) {
        err = e;
      }
    }
    if (ok) {
      answers.push({ ...ok, _typename: q.typename, _stem: q.stem, _picked: ok.value ?? null });
      done++;
      const shown = q.kind === 'choice'
        ? `${ok.value}${q.typename === '判断题' ? ` (${q.options.find((o) => o.value === ok.value)?.text || ''})` : ''}`
        : (Array.isArray(ok.text) ? `${ok.text.length} 空 [${ok.text.join(' | ').slice(0, 50)}]` : `${String(ok.text).length} 字`);
      if (!opt.quiet) console.log(`[${String(q.no).padStart(2)}] ${q.typename}  → ${shown}`);
    } else {
      failures.push({ no: q.no, typename: q.typename, error: err ? err.message : '未知错误' });
      console.error(`[${String(q.no).padStart(2)}] ${q.typename}  → [X] ${err ? err.message : '未知错误'}`);
    }
  }
}
await Promise.all(Array.from({ length: Math.min(concurrency, questions.length) }, worker));

// ---------- 落盘 ----------
answers.sort((a, b) => (a.no ?? 999) - (b.no ?? 999));

// 一题都没解出来就不要动文件 —— 否则会把上一份好答案覆盖成空数组
if (!answers.length) {
  console.error('\n[X] 一题都没解出来，未写入任何文件（避免覆盖已有答案）。');
  if (failures.length) console.error(`    共 ${failures.length} 题失败，首个错误: ${failures[0].error}`);
  process.exit(1);
}

// cx-write.mjs 只认 no/value/text；带下划线的字段是给人工复核用的，写页面的脚本会忽略
const outPath = path.resolve(opt.out);
fs.mkdirSync(path.dirname(outPath), { recursive: true });
fs.writeFileSync(outPath, JSON.stringify({
  _generatedBy: 'chaoxing/solve.mjs',
  _generatedAt: new Date().toISOString(),
  _provider: 'openai',
  _model: model,
  answers: answers.map(({ no, value, text }) => (value !== undefined ? { no, value } : { no, text })),
}, null, 2), 'utf8');

// ---------- 复核表（人工核对用）----------
const byNo = new Map(questions.map((q) => [q.no, q]));
const review = [];
review.push('# AI 答案复核表');
review.push('');
review.push(`模型: \`${model}\`  生成: ${new Date().toISOString()}`);
review.push('');
review.push('⚠️ 提交前请逐题核对。客观题由系统自动判分，模型可能给出「读起来合理但是错的」答案。');
review.push('');
review.push('| 题号 | 题型 | 原答案 | AI 答案 | 变化 | 题干 |');
review.push('|---|---|---|---|---|---|');
let changed = 0, same = 0, added = 0;
const flat = (v) => (Array.isArray(v) ? v.map((x) => String(x ?? '').trim()) : [String(v ?? '').trim()]);
const cell = (s) => (Array.isArray(s) ? s.map((x) => `「${x}」`).join(' + ') : String(s == null ? '' : s))
  .replace(/\|/g, '\\|').replace(/\n/g, '<br>').slice(0, 70);
for (const a of answers) {
  const q = byNo.get(a.no);
  const cur = q?.currentAnswer;
  const now = a.value !== undefined ? a.value : a.text;
  const curEmpty = flat(cur).every((x) => !x);
  const curHas = JSON.stringify(flat(cur)) === JSON.stringify(flat(now)) || (flat(cur).length === 1 && flat(cur)[0] === String(now ?? ''));
  let mark;
  if (curEmpty) { mark = '🆕 新增'; added++; }
  else if (curHas) { mark = '＝ 相同'; same++; }
  else { mark = '⚠️ **覆盖**'; changed++; }
  review.push(`| ${a.no} | ${q?.typename || ''} | ${cell(cur) || '(空)'} | ${cell(now)} | ${mark} | ${cell(q?.stem)} |`);
}
review.push('');
review.push(`合计：新增 ${added} · 相同 ${same} · **覆盖已有答案 ${changed}**`);
if (changed) {
  review.push('');
  review.push(`> 有 ${changed} 题会覆盖你原来的答案。若不想动，用 \`--skip-answered\` 重跑，或只把需要的题抄进 answers-cx.json。`);
}
if (failures.length) {
  review.push('');
  review.push(`## 未解出的题（${failures.length}）`);
  review.push('');
  for (const f of failures) review.push(`- 第 ${f.no} 题（${f.typename}）: ${f.error}`);
}
fs.writeFileSync(outPath.replace(/\.json$/, '') + '.review.md', review.join('\n'), 'utf8');

// ---------- 汇总 ----------
const el = ((Date.now() - t0) / 1000).toFixed(1);
console.log(`\n完成: ${answers.length}/${questions.length} 题, 用时 ${el}s`);
console.log(`新增 ${added} · 相同 ${same} · 覆盖已有答案 ${changed}`);
if (failures.length) console.log(`失败 ${failures.length} 题: 第 ${failures.map((f) => f.no).join(',')} 题`);
console.log(`\n答案: ${outPath}`);
console.log(`复核表: ${outPath.replace(/\.json$/, '')}.review.md`);
console.log(`\n下一步:\n  1. 打开复核表逐题核对\n  2. node chaoxing/cx-write.mjs --plan ${path.relative(process.cwd(), outPath)}\n  3. node chaoxing/cx-write.mjs --write --save ${path.relative(process.cwd(), outPath)}`);
if (failures.length) process.exit(1);
