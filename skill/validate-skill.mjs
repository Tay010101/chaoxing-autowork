// Hermes 技能文件校验器（对应 hermes-agent-skill-authoring 的硬性规范）
// 用法: node chaoxing/hermes-skill/validate-skill.mjs [SKILL.md 路径]
//   默认校验已安装的 {{AGENT_SKILLS_DIR}}/chaoxing-homework\SKILL.md
import fs from 'node:fs';

const p = process.argv[2] || '{{AGENT_SKILLS_DIR}}/chaoxing-homework/SKILL.md';
if (!fs.existsSync(p)) { console.error(`[X] 文件不存在: ${p}`); process.exit(1); }

const raw = fs.readFileSync(p);
let ok = true;
const chk = (name, cond, extra = '') => {
  console.log(`${cond ? '[PASS]' : '[FAIL]'} ${name}${extra ? '  ' + extra : ''}`);
  if (!cond) ok = false;
};

// BOM / 前导空行会让 Hermes 校验直接失败
chk('无 BOM（EF BB BF）', !(raw[0] === 0xef && raw[1] === 0xbb && raw[2] === 0xbf));
chk('以 --- 开头（byte 0）', raw.subarray(0, 3).toString() === '---');

const c = raw.toString('utf8');
const m = c.slice(3).match(/\n---\s*\n/);
chk('frontmatter 正确闭合', !!m);
if (!m) { console.log('\n结论: 不通过'); process.exit(1); }

const fmText = c.slice(3, m.index + 3);
const body = c.slice(3 + m.index + 3);
const field = (k) => (fmText.match(new RegExp('^' + k + ':\\s*(.+)$', 'm')) || [])[1];

const desc = field('description') || '';
chk('name 存在', !!field('name'));
chk('description 存在', !!desc);
chk('description ≤60 字符', desc.length <= 60, `(${desc.length})`);
chk('description 以句号结尾', desc.trim().endsWith('.'));
chk('description 不含冒号', !desc.includes(':'));
chk('version 存在', !!field('version'));
chk('author 存在', !!field('author'));
chk('license 存在', !!field('license'));
chk('platforms 存在', /^platforms:\s*\[.+\]/m.test(fmText));
chk('metadata.hermes.tags 存在', /^\s+tags:\s*\[.+\]/m.test(fmText));
chk('正文非空', body.trim().length > 0);
chk('总长度 ≤100000', c.length <= 100000, `(${c.length})`);

for (const s of ['When to Use', 'Prerequisites', 'How to Run', 'Procedure', 'Pitfalls', 'Verification']) {
  chk(`含章节 ## ${s}`, body.includes(`## ${s}`));
}

// related_skills 必须都能在 skills 树里找到
const rel = (fmText.match(/related_skills:\s*\[([^\]]*)\]/) || [])[1];
if (rel && rel.trim()) {
  const root = '{{AGENT_HOME}}';
  const names = rel.split(',').map((x) => x.trim()).filter(Boolean);
  for (const n of names) {
    let found = false;
    const walk = (d) => {
      if (!fs.existsSync(d)) return;
      for (const e of fs.readdirSync(d, { withFileTypes: true })) {
        if (e.name.startsWith('.')) continue;
        const full = `${d}/${e.name}`;
        if (e.isDirectory()) {
          if (e.name === n && fs.existsSync(`${full}/SKILL.md`)) { found = true; return; }
          if (e.name !== 'node_modules') walk(full);
        }
      }
    };
    walk(`${root}/skills`);
    walk(`${root}/optional-skills`);
    chk(`related_skills 可解析: ${n}`, found);
  }
} else {
  console.log('[INFO] related_skills 为空，跳过引用校验');
}

console.log(`\n${ok ? '结论: 通过，Hermes 可正常加载' : '结论: 有不通过项'}`);
process.exit(ok ? 0 : 1);
