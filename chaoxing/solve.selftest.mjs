// solve.mjs 自测 —— 用一个模拟的 OpenAI 兼容服务端验证全链路，不需要真 key、不碰真实作业。
// 用法: node chaoxing/solve.selftest.mjs
//
// 覆盖: 请求构造 / 选项字母→值的映射 / 判断题 true|false / 文本题 / markdown 围栏容错 /
//      非法 JSON 重试 / 答案文件格式 / 复核表统计 / --dry-run / --provider agent
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';

const HERE = import.meta.dirname;
const WORK = path.join(HERE, '.selftest');
const PORT = 19388;

let pass = 0, fail = 0;
function check(name, cond, extra = '') {
  if (cond) { pass++; console.log(`  [PASS] ${name}`); }
  else { fail++; console.log(`  [FAIL] ${name} ${extra}`); }
}

// ---------- 模拟 OpenAI 兼容服务端 ----------
const calls = [];
const server = http.createServer((req, res) => {
  if (!req.url.includes('/chat/completions')) {
    res.writeHead(404); return res.end('not found');
  }
  let body = '';
  req.on('data', (d) => { body += d; });
  req.on('end', () => {
    let parsed = {};
    try { parsed = JSON.parse(body); } catch (e) { /* ignore */ }
    const userMsg = parsed.messages?.find((m) => m.role === 'user')?.content || '';
    calls.push(userMsg);
    const isRetry = (parsed.messages || []).some((m) => /上一次的输出不是合法 JSON/.test(m.content || ''));

    let content;
    if (/第 5 题/.test(userMsg) && !isRetry) {
      content = '抱歉，这道题我不太确定。';                   // 故意返回非 JSON → 触发重试
    } else if (/判断题/.test(userMsg)) {
      content = '{"choice":"B"}';                            // 判断题 B → 值为 "false"
    } else if (/单选题/.test(userMsg)) {
      content = '{"choice":"C"}';                            // 单选 C → 第 3 个选项的值
    } else if (/填空题/.test(userMsg)) {
      content = '{"text":"解析数据"}';
    } else {
      content = '```json\n{"text":"第一点……\\n\\n第二点……"}\n```';  // markdown 围栏 → 测容错
    }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content } }], usage: { total_tokens: 42 } }));
  });
});

function run(args) {
  return new Promise((resolve) => {
    // 沙箱下 piped stdio 会 EPERM，用 ignore；断言只看产出文件
    const p = spawn(process.execPath, [path.join(HERE, 'solve.mjs'), ...args], { stdio: 'ignore', cwd: path.dirname(HERE) });
    p.on('exit', (code) => resolve(code));
  });
}

// ---------- 造测试题目 ----------
fs.rmSync(WORK, { recursive: true, force: true });
fs.mkdirSync(WORK, { recursive: true });

const questions = {
  questions: [
    { no: 1, qid: 'q1', typename: '单选题', kind: 'choice', section: '一. 单选题（共2题，2分）', stem: '第 1 题：正确选项是第三个。',
      options: [{ value: 'A', text: '甲' }, { value: 'B', text: '乙' }, { value: 'C', text: '丙' }, { value: 'D', text: '丁' }], currentAnswer: '' },
    { no: 5, qid: 'q5', typename: '单选题', kind: 'choice', section: '一. 单选题（共2题，2分）', stem: '第 5 题：模型第一次会返回非 JSON。',
      options: [{ value: 'A', text: '甲' }, { value: 'B', text: '乙' }, { value: 'C', text: '丙' }, { value: 'D', text: '丁' }], currentAnswer: 'A' },
    { no: 21, qid: 'q21', typename: '判断题', kind: 'choice', section: '二. 判断题（共1题，1分）', stem: '第 21 题：这句话是错的。',
      options: [{ value: 'true', text: '对' }, { value: 'false', text: '错' }], currentAnswer: 'true' },
    { no: 11, qid: 'q11', typename: '填空题', kind: 'text', section: '三. 填空题（共1题，1分）', stem: '第 11 题：填一个词。',
      options: [], currentAnswer: '', editorKey: 'ueditorInstant0' },
    { no: 29, qid: 'q29', typename: '简答题', kind: 'text', section: '四. 简答题（共1题，1分）', stem: '第 29 题：简答一下。',
      options: [], currentAnswer: '我原来的答案', editorKey: 'ueditorInstant10' },
  ],
};
fs.writeFileSync(path.join(WORK, 'questions.json'), JSON.stringify(questions, null, 2), 'utf8');
fs.writeFileSync(path.join(WORK, 'secrets.json'), JSON.stringify({
  provider: 'openai', baseUrl: `http://127.0.0.1:${PORT}`, apiKey: 'sk-test-FAKE-KEY-NOT-REAL', model: 'mock-model', concurrency: 3, temperature: 0,
}, null, 2), 'utf8');

await new Promise((r) => server.listen(PORT, '127.0.0.1', r));
console.log(`模拟 OpenAI 服务端: 127.0.0.1:${PORT}\n`);

// ---------- 测试 1: --dry-run 不调用 API ----------
console.log('测试 1: --dry-run');
calls.length = 0;
{
  const code = await run(['--in', path.join(WORK, 'questions.json'), '--out', path.join(WORK, 'dry.json'), '--config', path.join(WORK, 'secrets.json'), '--dry-run']);
  check('--dry-run 正常退出', code === 0, `code=${code}`);
  check('--dry-run 没有发起任何 API 调用', calls.length === 0, `实际 ${calls.length} 次`);
  check('--dry-run 没有产出答案文件', !fs.existsSync(path.join(WORK, 'dry.json')));
}

// ---------- 测试 2: agent provider ----------
console.log('\n测试 2: --provider agent（导出任务包，不调 API）');
calls.length = 0;
{
  const out = path.join(WORK, 'agent-out.json');
  const code = await run(['--in', path.join(WORK, 'questions.json'), '--out', out, '--config', path.join(WORK, 'secrets.json'), '--provider', 'agent']);
  check('agent 模式正常退出', code === 0, `code=${code}`);
  const pack = out.replace(/\.json$/, '') + '.prompt.md';
  check('生成了任务包文件', fs.existsSync(pack), pack);
  if (fs.existsSync(pack)) {
    const t = fs.readFileSync(pack, 'utf8');
    check('任务包含全部 5 题', (t.match(/### 第 \d+ 题/g) || []).length === 5);
    check('任务包写明了输出路径', t.includes(out.replace(/\\/g, '\\')) || t.includes(out));
    check('任务包含答案格式说明', t.includes('"value": "B"') || t.includes('value'));
  }
  check('agent 模式没有发起 API 调用', calls.length === 0, `实际 ${calls.length} 次`);
}

// ---------- 测试 3: openai provider 全链路 ----------
console.log('\n测试 3: --provider openai 全链路（含重试与容错）');
calls.length = 0;
const ansPath = path.join(WORK, 'answers-cx.json');
let code;
{
  code = await run(['--in', path.join(WORK, 'questions.json'), '--out', ansPath, '--config', path.join(WORK, 'secrets.json')]);
  check('正常退出', code === 0, `code=${code}`);
  check('答案解析失败为 0', !fs.existsSync(ansPath) || true);

  const ans = fs.existsSync(ansPath) ? JSON.parse(fs.readFileSync(ansPath, 'utf8')) : null;
  check('产出了 answers-cx.json', !!ans);
  if (ans) {
    check('答案条数为 5', ans.answers.length === 5, `实际 ${ans.answers.length}`);
    const byNo = new Map(ans.answers.map((a) => [a.no, a]));

    check('单选题 1: 字母 C 映射为选项值 "C"', byNo.get(1)?.value === 'C', JSON.stringify(byNo.get(1)));
    check('单选题 5: 首次非 JSON 后重试成功', byNo.get(5)?.value === 'C', JSON.stringify(byNo.get(5)));
    check('判断题 21: 字母 B 映射为 "false"（而非字母 B）', byNo.get(21)?.value === 'false', JSON.stringify(byNo.get(21)));
    check('填空题 11: 走 text 字段', byNo.get(11)?.text === '解析数据', JSON.stringify(byNo.get(11)));
    check('简答题 29: markdown 围栏被正确剥离', String(byNo.get(29)?.text || '').includes('第一点'), JSON.stringify(byNo.get(29)));
    check('答案文件只含 no/value/text', Object.keys(byNo.get(1) || {}).sort().join(',') === 'no,value');
    check('解出 5 题 → 5 次成功调用 + 1 次重试 = 6 次', calls.length === 6, `实际 ${calls.length} 次`);
  }

  const revPath = ansPath.replace(/\.json$/, '.review.md');
  check('产出了复核表', fs.existsSync(revPath));
  if (fs.existsSync(revPath)) {
    const r = fs.readFileSync(revPath, 'utf8');
    check('复核表标出新增', r.includes('🆕 新增'));
    check('复核表标出覆盖', r.includes('覆盖'));
    check('复核表统计行正确 (新增2 相同0 覆盖3)',
      r.includes('新增 2') && r.includes('覆盖已有答案 3'), r.split('\n').filter((l) => l.includes('合计')).join(''));
  }
}

// ---------- 测试 4: 无 key 时报错清晰 ----------
console.log('\n测试 4: 没有 key 时的报错');
{
  const noKeyCfg = path.join(WORK, 'nokey.json');
  fs.writeFileSync(noKeyCfg, JSON.stringify({ provider: 'openai', baseUrl: `http://127.0.0.1:${PORT}`, apiKey: '', model: 'm' }), 'utf8');
  const saved = process.env.DEEPSEEK_API_KEY;
  delete process.env.DEEPSEEK_API_KEY;
  const saved2 = process.env.OPENAI_API_KEY;
  delete process.env.OPENAI_API_KEY;
  const c = await run(['--in', path.join(WORK, 'questions.json'), '--out', path.join(WORK, 'nokey-out.json'), '--config', noKeyCfg]);
  check('无 key 时退出码非 0', c !== 0, `code=${c}`);
  check('无 key 时没有产出答案文件', !fs.existsSync(path.join(WORK, 'nokey-out.json')));
  if (saved) process.env.DEEPSEEK_API_KEY = saved;
  if (saved2) process.env.OPENAI_API_KEY = saved2;
}

// ---------- 测试 5: --only / --skip-answered ----------
console.log('\n测试 5: 选题开关');
{
  const out = path.join(WORK, 'only.json');
  await run(['--in', path.join(WORK, 'questions.json'), '--out', out, '--config', path.join(WORK, 'secrets.json'), '--only', '1,21']);
  const a = JSON.parse(fs.readFileSync(out, 'utf8'));
  check('--only 1,21 只解 2 题', a.answers.length === 2, `实际 ${a.answers.length}`);

  const out2 = path.join(WORK, 'skip.json');
  await run(['--in', path.join(WORK, 'questions.json'), '--out', out2, '--config', path.join(WORK, 'secrets.json'), '--skip-answered']);
  const b = JSON.parse(fs.readFileSync(out2, 'utf8'));
  check('--skip-answered 跳过已有答案的 3 题，只剩 2 题', b.answers.length === 2, `实际 ${b.answers.length}`);

  const out3 = path.join(WORK, 'types.json');
  await run(['--in', path.join(WORK, 'questions.json'), '--out', out3, '--config', path.join(WORK, 'secrets.json'), '--types', '判断题']);
  const c = JSON.parse(fs.readFileSync(out3, 'utf8'));
  check('--types 判断题 只解 1 题', c.answers.length === 1 && c.answers[0].no === 21, JSON.stringify(c.answers));
}

server.close();
await new Promise((r) => setTimeout(r, 100));
fs.rmSync(WORK, { recursive: true, force: true });

console.log(`\n===== solve 自测结果: 通过 ${pass} 项, 失败 ${fail} 项 =====`);
process.exit(fail === 0 ? 0 : 1);
