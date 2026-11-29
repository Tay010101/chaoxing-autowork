// 合并 AI 答案与人工订正，产出最终写入文件
// 用法:
//   node chaoxing/apply-fixes.mjs --answers answers-cx.json --fixes answers-xxx-fix.json --out answers-xxx.json
//   --answers 和 --fixes 顺序无关，--fixes 里的题覆盖 --answers 里的同题号
//   --only-fixes   只输出订正的那几题（不合并）
//
// 这个步骤以前是临时脚本，出现过两种事故：忘了合并导致只写了订正的题、以及合并时把数组答案拍平成字符串。
// 这里对多选题(数组 value) 与多空填空题(数组 text) 都按原样保留。
import fs from 'node:fs';
import path from 'node:path';

const args = process.argv.slice(2);
const getArg = (n, d) => { const i = args.indexOf(n); return i >= 0 ? args[i + 1] : d; };
const aFile = getArg('--answers', path.join(import.meta.dirname, 'answers-cx.json'));
const fFile = getArg('--fixes', null);
const outFile = getArg('--out', null);
const onlyFixes = args.includes('--only-fixes');

if (!fFile) { console.error('用法: node chaoxing/apply-fixes.mjs --answers <ai.json> --fixes <fix.json> --out <out.json>'); process.exit(1); }
if (!outFile) { console.error('缺少 --out'); process.exit(1); }
for (const f of [aFile, fFile]) {
  if (!fs.existsSync(f)) { console.error(`[X] 找不到文件: ${f}`); process.exit(1); }
}

const ai = JSON.parse(fs.readFileSync(aFile, 'utf8')).answers || [];
const fixes = (JSON.parse(fs.readFileSync(fFile, 'utf8')).answers) || [];

const fixMap = new Map(fixes.map((x) => [x.no, x]));
const seen = new Set();
const out = [];

if (!onlyFixes) {
  for (const a of ai) {
    const f = fixMap.get(a.no);
    if (f) {
      seen.add(a.no);
      out.push(f.value !== undefined ? { no: f.no, value: f.value } : { no: f.no, text: f.text });
    } else {
      out.push(a.value !== undefined ? { no: a.no, value: a.value } : { no: a.no, text: a.text });
    }
  }
}
// 订正里有、但 AI 答案里没有的题（新增题）也要带上
for (const f of fixes) {
  if (seen.has(f.no)) continue;
  out.push(f.value !== undefined ? { no: f.no, value: f.value } : { no: f.no, text: f.text });
}

out.sort((x, y) => x.no - y.no);

// 结构自检：数组类答案原样保留，不能被拍平
let multiCount = 0;
let blankCount = 0;
for (const o of out) {
  if (Array.isArray(o.value)) multiCount++;
  if (Array.isArray(o.text)) blankCount++;
}

fs.mkdirSync(path.dirname(path.resolve(outFile)), { recursive: true });
fs.writeFileSync(path.resolve(outFile), JSON.stringify({
  _generatedBy: 'chaoxing/apply-fixes.mjs',
  _generatedAt: new Date().toISOString(),
  _sources: { answers: path.basename(aFile), fixes: path.basename(fFile) },
  _stats: { total: out.length, appliedFixes: fixes.length, multiChoiceArrays: multiCount, multiBlankArrays: blankCount },
  answers: out,
}, null, 2), 'utf8');

console.log(`AI 答案 ${ai.length} 题 + 订正 ${fixes.length} 题 → 输出 ${out.length} 题`);
console.log(`其中 多选题数组 ${multiCount} 个、多空填空数组 ${blankCount} 个（均已保留结构）`);
if (fixes.length) {
  console.log('\n已应用的订正:');
  for (const f of fixes.sort((x, y) => x.no - y.no)) {
    const v = f.value !== undefined ? JSON.stringify(f.value) : JSON.stringify(f.text);
    console.log(`  第 ${f.no} 题 → ${v}`);
  }
}
console.log(`\n已写入: ${path.resolve(outFile)}`);
console.log(`下一步: node chaoxing/cx-write.mjs --plan ${path.relative(process.cwd(), path.resolve(outFile))}`);
