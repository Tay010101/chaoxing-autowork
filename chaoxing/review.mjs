// 人工复核助手 —— 把题目 + AI 答案并排打印，方便逐题核对
// 这是 WORKFLOW.md 第 6.3 步「复核」缺的那个工具：AI 只产出候选答案，必须人看一遍。
//
// 用法:
//   node chaoxing/review.mjs                     打印全部题目与 AI 答案
//   node chaoxing/review.mjs --range 1-20        只看第 1~20 题
//   node chaoxing/review.mjs --type 填空题       只看某题型
//   --answers answers-cx.json  --questions questions.json
import fs from 'node:fs';
import path from 'node:path';

const args = process.argv.slice(2);
const getArg = (name, dflt) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : dflt;
};
const qFile = getArg('--questions', path.join(import.meta.dirname, 'questions.json'));
const aFile = getArg('--answers', path.join(import.meta.dirname, 'answers-cx.json'));
const range = getArg('--range', null);
const typeFilter = getArg('--type', null);

if (!fs.existsSync(qFile)) { console.error(`[X] 找不到 ${qFile}，先跑 node chaoxing/extract.mjs`); process.exit(1); }
if (!fs.existsSync(aFile)) { console.error(`[X] 找不到 ${aFile}，先跑 node chaoxing/solve.mjs`); process.exit(1); }

const questions = JSON.parse(fs.readFileSync(qFile, 'utf8')).questions;
const answers = JSON.parse(fs.readFileSync(aFile, 'utf8')).answers;
const ai = new Map(answers.map((x) => [x.no, x.value !== undefined ? x.value : x.text]));
let list = questions;
if (range) {
  const [a, b] = range.split('-').map(Number);
  list = list.filter((q) => q.no >= a && q.no <= (Number.isFinite(b) ? b : a));
}
if (typeFilter) list = list.filter((q) => q.typename === typeFilter);

console.log(`共 ${list.length} 题（总 ${questions.length} 题，AI 已答 ${answers.length} 题）`);
console.log('AI 标记为 ← 的是它选的选项。核对后把要改的题抄成 answers-cx.reviewed.json。\n');

for (const q of list) {
  const ans = ai.get(q.no);
  // 多选题的答案是「存储值数组」（如 ["A","C","B"]），必须以集合方式匹配，
  // 用 === 永远不相等 —— 曾经因此多选题一个 ← 都不显示。
  const chosen = Array.isArray(ans) ? new Set(ans.map(String)) : null;
  const isAiPick = (o) => (chosen ? chosen.has(String(o.value)) : o.value === ans);
  console.log('─'.repeat(78));
  console.log(`【第 ${q.no} 题】${q.typename}   ${q.section || ''}`);
  console.log(q.stem);
  if (q.options.length) {
    for (let i = 0; i < q.options.length; i++) {
      const o = q.options[i];
      console.log(`  ${String.fromCharCode(65 + i)}. ${o.text}${isAiPick(o) ? '   ← AI' : ''}`);
    }
    if (chosen) {
      const letters = q.options.map((o, i) => (isAiPick(o) ? String.fromCharCode(65 + i) : null)).filter(Boolean);
      console.log(`  （AI 选了 ${letters.length} 项: ${letters.join(',')}）`);
    }
  } else {
    console.log(`  AI 答: ${JSON.stringify(ans)}`);
    if (String(q.currentAnswer || '').trim()) console.log(`  原答案: ${JSON.stringify(q.currentAnswer)}`);
  }
  if (ans === undefined) console.log('  [!] AI 没有给出这题的答案');
}
console.log('─'.repeat(78));
