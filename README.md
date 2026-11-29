# chaoxing-autowork

用 Chrome DevTools Protocol（CDP）驱动 Edge，把**学习通（chaoxing）作业**的作答流程自动化：

```
抓题  →  AI 解题  →  人工复核  →  写入答案  →  保存草稿  →  刷新校验
extract      solve        review       cx-write      --save        verify
```

**它永远不点「提交」。** 脚本只写到「暂时保存」，提交必须由你本人核对后手动完成。

---

## ⚠️ 使用前必读

1. **必须逐题复核。** 实测 AI 原始正确率约 **90%**（55 题错 5 题、65 题错 6 题），
   而错误方式常常是「**看起来完全对**」——例如把两个空的顺序答反、把 `round(3.5)` 当成 4 舍 5 入。
   本仓库提供了 `review.mjs` 和 `apply-fixes.mjs` 就是为此。
2. **学术诚信由你自负。** 这是自动化工具，不是代写服务。请遵守你所在学校/课程的学术规范，
   并对最终提交的内容负责。用它提交未经理解的内容，风险在你。
3. **只用于你自己的账号和你自己的作业。** 不要在他人账号上运行。

---

## 能力边界

| 支持 | 不支持 |
|---|---|
| 单选题、判断题（`div[role=radio]` + 隐藏域） | 需要**拍照 + 上传 Word 附件**的实操作业 |
| 多选题（`div[role=checkbox]`，可多选，答案会被页面排序） | 考试类作业（`workOrExam=exam`，有计时与防切屏，未验证） |
| 填空题（含**一题多空**，每空一个独立 UEditor 答题框） | 任何需要绕过登录、验证码、风控的操作 |
| 简答题、论述题（UEditor） | 自动点提交 |
| 收件箱未读通知识别、三层 iframe 穿透打开作业 | 跨站点的通用化 |

---

## 环境要求

- **Windows** + Microsoft Edge（脚本用 PowerShell 启动浏览器，`platforms: [windows]`）
- **Node.js ≥ 18**（零第三方 npm 依赖）
- 一个 **OpenAI 兼容**的 AI 接口，任选：
  - DeepSeek `https://api.deepseek.com` / `deepseek-chat`
  - 硅基流动 `https://api.siliconflow.cn` / `Qwen/Qwen2.5-7B-Instruct`
  - 智谱 `https://open.bigmodel.cn/api/paas/v4` / `glm-4-flash`
  - OpenRouter `https://openrouter.ai/api`
  - 本地 Ollama `http://127.0.0.1:11434`（`/v1/chat/completions` 兼容）
  - 或者 **完全不联网**：`--provider agent` 导出解题任务包，交给你的 agent 或你自己作答

---

## 安装

### 1. 拿到代码

```powershell
git clone <本仓库地址> chaoxing-autowork
cd chaoxing-autowork
```

### 2. 替换占位符 ⚠️ 必做

仓库里所有**因脱敏而留下的占位符**都在下面这张表里，替换成你自己的路径/信息：

| 占位符 | 含义 | 出现在哪些文件 | 举例 |
|---|---|---|---|
| `{{REPO_DIR}}` | 本仓库在你机器上的**绝对路径** | `skill/SKILL.md`、`chaoxing/WORKFLOW.md`、`chaoxing/ARCHITECTURE.md`、`chaoxing/LOGBOOK.md`、`cdp.mjs`、`chaoxing/lib.mjs` | `D:\tools\chaoxing-autowork` |
| `{{AGENT_SKILLS_DIR}}` | 你的 agent 存放技能的目录 | `skill/SKILL.md`、`skill/validate-skill.mjs` | `%USERPROFILE%\.hermes\skills` |
| `{{AGENT_HOME}}` | 你的 agent 安装根目录 | `skill/SKILL.md`、`skill/validate-skill.mjs` | `%USERPROFILE%\.hermes` |
| `{{COPYRIGHT_HOLDER}}` | LICENSE 里的版权人 | `LICENSE` | 你的名字或 GitHub ID |

**一键替换**（把 `D:\tools\chaoxing-autowork` 换成你的实际路径后执行）：

```powershell
$repo = 'D:\tools\chaoxing-autowork'
$map = @{
  '{{REPO_DIR}}'           = $repo
  '{{AGENT_SKILLS_DIR}}'   = "$env:USERPROFILE\.hermes\skills"
  '{{AGENT_HOME}}'         = "$env:USERPROFILE\.hermes"
  '{{COPYRIGHT_HOLDER}}'   = 'Your Name'
}
Get-ChildItem $repo -Recurse -Include *.md,*.mjs,LICENSE -File |
  Where-Object { $_.FullName -notlike '*\.git\*' } |
  ForEach-Object {
    $p = $_.FullName; $t = Get-Content $p -Raw -Encoding UTF8
    foreach ($k in $map.Keys) { $t = $t.Replace($k, $map[$k]) }
    Set-Content $p -Value $t -Encoding UTF8 -NoNewline
  }
```

> 只有 `skill/` 和 `chaoxing/*.md` / `cdp.mjs` / `chaoxing/lib.mjs` 里出现占位符。
> **不替换也能跑**（占位符只出现在文档和提示文案里），但照着文档执行命令时路径会是错的。

### 3. 配置 AI

```powershell
Copy-Item chaoxing\secrets.example.json chaoxing\secrets.json
notepad chaoxing\secrets.json      # 把 apiKey 换成你自己的
```

`secrets.json` 已在 `.gitignore` 里，不会被提交。也可以用环境变量 `DEEPSEEK_API_KEY` / `OPENAI_API_KEY`。

### 4. 安装成 agent 技能（可选）

本仓库自带一份 **`skill/SKILL.md`**，格式兼容 Hermes 及任何支持 `SKILL.md` 约定的 agent：

```powershell
# Hermes 风格：<agent技能目录>/<分类>/<技能名>/SKILL.md
New-Item -ItemType Directory -Force "$env:USERPROFILE\.hermes\skills\web\chaoxing-homework" | Out-Null
Copy-Item skill\SKILL.md "$env:USERPROFILE\.hermes\skills\web\chaoxing-homework\SKILL.md"
```

- **Hermes**：装完需要**新会话**才生效（技能加载器在会话启动时初始化）。
- **其它 agent**：把 `SKILL.md` 放到它约定的技能目录，或直接把内容作为系统提示附加。
- **不支持技能的 agent**：把 `chaoxing/WORKFLOW.md` 当作步骤说明喂给它即可。
- 校验技能文件格式：`node skill/validate-skill.mjs skill/SKILL.md`

---

## 快速开始

```powershell
# 1) 启动带调试端口的 Edge（必须用独立 profile，才能保住登录态）
Start-Process "C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe" -ArgumentList `
  "--remote-debugging-port=9222","--remote-allow-origins=*",`
  "--user-data-dir=$repo\edge-profile","--no-first-run","--no-default-browser-check",`
  "--disable-background-mode","--disable-features=msEdgeStartupBoost,msEdgeFirstRunExperience",`
  "https://i.chaoxing.com"

# 2) 确认通道就绪（应返回 Browser: Edg/...）
Invoke-WebRequest -UseBasicParsing http://127.0.0.1:9222/json/version

# 3) 列收件箱（★ = 未读），然后打开某份作业
node chaoxing/inbox.mjs
node chaoxing/inbox.mjs --open 0

# 4) 抓题（只读）
node chaoxing/extract.mjs --out chaoxing/questions.json

# 5) AI 解题（--course 一定要填对，否则模型带着错误学科背景答题）
node chaoxing/solve.mjs --in chaoxing/questions.json --course "你的课程名"

# 6) 复核（并排打印题目与 AI 答案，逐题看）
node chaoxing/review.mjs

# 7) 把你确认要改的题写成订正文件，然后合并出最终答案
node chaoxing/apply-fixes.mjs --answers chaoxing/answers-cx.json `
     --fixes chaoxing/answers-fix.json --out chaoxing/answers.json

# 8) 推演（不写入）
node chaoxing/cx-write.mjs --plan chaoxing/answers.json

# 9) 写入 + 暂时保存
node chaoxing/cx-write.mjs --write --save chaoxing/answers.json

# 10) 刷新校验（没验证过的保存不算保存）
node chaoxing/verify.mjs chaoxing/answers.json
```

**最后自己去点提交。** 脚本到此为止。

---

## 答题文件格式

```json
{
  "answers": [
    { "no": 1, "value": "B" },
    { "no": 2, "value": "false" },
    { "no": 3, "text": "单个空的答案" },
    { "no": 4, "text": ["第1空的答案", "第2空的答案"] },
    { "no": 5, "value": ["A", "C"] }
  ]
}
```

| 题型 | 字段 | 说明 |
|---|---|---|
| 单选题 | `value` | 选项字母 `A`/`B`/`C`/`D` |
| 判断题 | `value` | `"true"`（对）/ `"false"`（错） |
| 多选题 | `value` | 数组，如 `["A","C"]` |
| 单空填空题 / 简答 / 论述 | `text` | 字符串 |
| **多空填空题** | `text` | **数组，长度必须等于空数** |

> 多空填空是最容易踩的坑：每个空是独立的 UEditor 答题框，给成一整串会**只写进第一个空**，
> 而回读校验也只验第一个空，表面全 OK。工具现在会在空数不匹配时直接中止。

---

## 目录结构

```
.
├─ cdp.mjs                    零依赖 CDP 客户端（WebSocket + 帧编解码）
├─ chaoxing/
│  ├─ lib.mjs                 共用入口：listPages() / fatal()
│  ├─ inbox.mjs               收件箱：列未读 / 穿透三层 iframe 打开作业页
│  ├─ survey.mjs              只读全题普查（题型、控件、可操作性）
│  ├─ extract.mjs             抓题 → questions.json
│  ├─ solve.mjs               解题 → answers-cx.json（provider: openai | agent）
│  ├─ review.mjs              复核助手：并排打印题目与 AI 答案
│  ├─ apply-fixes.mjs         合并 AI 答案与人工订正
│  ├─ cx-write.mjs            写入器（推演 / 写入 / 回读校验 / 保存 / 备份）
│  ├─ verify.mjs              刷新后校验持久化
│  ├─ shot.mjs                截图
│  ├─ solve.selftest.mjs      解题器自测（本地 mock 服务端，29 项断言，不需要 key）
│  ├─ secrets.example.json     AI 配置模板
│  ├─ answers.example.json     答题文件格式示例
│  ├─ WORKFLOW.md             ★ 步骤级 SOP + 陷阱清单
│  ├─ ARCHITECTURE.md         ★ 架构与设计决策
│  └─ LOGBOOK.md              ★ 实测错误模式（AI 错在哪、工具坑在哪）
├─ skill/
│  ├─ SKILL.md                通用 agent 技能定义
│  └─ validate-skill.mjs      技能文件校验器
└─ LICENSE
```

三份文档都值得读：想跑流程看 `WORKFLOW.md`，想改代码看 `ARCHITECTURE.md`，
想知道「AI 会怎么错、工具会在哪儿骗过你」看 `LOGBOOK.md`。

---

## 工作原理

学习通作业页的结构与常规表单不同，这是本工具存在的理由：

1. **选择题不是 `input[type=radio]`**，而是 `div[role=radio]` + `onclick="addChoice(this)"` + 隐藏域
   `#answer<qid>`。选项的 `data` 值还被页面**打乱**过（显示 A/B/C/D 可能对应存储值 `D/C/B/A`）。
2. **多选题走另一套**：`role=checkbox` + `addMultipleChoice`，不清空其它项（可累加），
   拼接结果可能被 `sortMultiAnswer` **排序**。
3. **文本题是嵌套的 UEditor iframe**，一道填空题的每个空都是**独立的实例 + 独立隐藏 textarea**。
4. 因此**不能用鼠标坐标点击**（坐标是帧内的，跨 iframe 会全落一处），也不能用全局 `Ctrl+A` 清空
   （焦点没落对会删掉整页答案）。工具改为在**帧内调用页面自身 API**：`opt.click()` / `setContent()`。
5. **「暂时保存」按钮有时不在 DOM 里**，工具会回退调用页面自身的 `saveWork()`
   （`saveStatus=1`，与提交的 `submitValidate → ready2Submit` 是两条独立路径）。

细节与实测证据见 `chaoxing/ARCHITECTURE.md` 与 `LOGBOOK.md`。

---

## 常见问题

**`连不上调试端口 9222`**
Edge 没带调试参数运行。注意：**Edge 无法在受限沙箱/容器里启动**（会因命名管道被拒崩 0x5），
必须用有完整权限的终端。另外 Edge 自动更新会重启进程并丢掉调试端口——此时要**先杀掉所有 msedge 再重启**。

**`进程在跑但端口不通`**
优先怀疑 Edge 自我更新重启。`taskkill /F /IM msedge.exe` 后重新带参数启动；
若杀不掉（Access denied），说明那个实例是以更高权限启动的，需要同权限清理。

**抓到的题数少于页面显示的**
`extract.mjs` 会打印「抓到 N 题 / 标题声明共 M 题」，不一致就说明页面结构变了，先跑 `survey.mjs` 看。

**点「收件箱」没反应 / 打开的是同一份作业**
收件箱的详情抽屉开着时点别的行不会切换内容。`inbox.mjs` 会自动重置 `frame_content` 再点，
也可用 `--from-detail` 直接读当前已展开的详情。

**纯选择题的作业 `verify.mjs` 卡住**
旧版本会等 UEditor 就绪；已改为等 `readyState` + 题目块存在。

---

## 免责声明

本项目仅用于**浏览器自动化技术的学习与研究**（CDP、iframe 结构、页面状态机）。
使用者应自行确保其使用方式符合所在院校的学术规范与相关法律法规。
作者不对因使用本工具造成的任何后果负责。

---

## License

MIT，见 [LICENSE](LICENSE)。
