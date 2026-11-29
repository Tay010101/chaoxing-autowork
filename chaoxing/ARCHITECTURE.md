# chaoxing —— 连接 Edge 实现学习通答题

本目录把「连接 Edge → 进入学习通 → 定位作业 → **抓题 → AI 解题 → 人工复核 → 写入 → 保存草稿**」这条链路的
**流程文档**与**支撑代码**收在一处。所有结论均来自真实学习通页面上的实测，不是设计设想。

- 想按步骤操作 → 看 [WORKFLOW.md](WORKFLOW.md)（步骤级 SOP，含陷阱清单）
- 想改代码 / 理解结构 → 看本文档

> ⚠️ 本目录的代码**只写入答案与保存草稿，永不点击「提交」**。提交不可逆，必须由本人核对后手动完成。

---

## 1. 边界：做什么，不做什么

| 做 | 不做 |
|---|---|
| 读取作业页结构（题型、选项、当前答案） | 不点「提交」 |
| 调 AI（API 或桌面端）生成候选答案 | 不自动判断答案对错后就写入 |
| 写入选择题选项 / 文本题内容，点「暂时保存」 | 不绕过任何登录、验证码 |
| 产出复核表、写入前备份、刷新校验持久化 | 不处理考试（`workOrExam=exam`）计时场景 |

**核心立场：AI 只产出候选答案，写入前必须有人（或 agent）逐题复核。** 这不是形式主义，
第 9 节有本次实测的量化证据。

---

## 2. 整体架构

```
┌──────────────────────────────────────────────────────────────────────────┐
│ 人工层   登录学习通 · 提供 AI key · 复核答案 · 点「提交」                  │
├──────────────────────────────────────────────────────────────────────────┤
│ 编排层   WORKFLOW.md   步骤级 SOP（人执行的编排）                          │
├──────────────────────────────────────────────────────────────────────────┤
│ 业务层   extract.mjs  抓题  → questions.json                              │
│          solve.mjs    解题  → answers-cx.json + answers-cx.review.md      │
│          cx-write.mjs 写入  → 页面（推演/写入/校验/保存/备份）             │
│          verify.mjs   校验  → 刷新后核对是否真持久化                       │
│          survey.mjs   普查  → 只读全题报表（不写任何东西）                 │
├──────────────────────────────────────────────────────────────────────────┤
│ 适配层   solve.selftest.mjs   mock OpenAI 服务端，无 key 自测              │
│          （题型适配规则内联在 extract/cx-write 的页面表达式里）             │
├──────────────────────────────────────────────────────────────────────────┤
│ 传输层   lib.mjs        listPages() / fatal() —— 统一入口与报错            │
│          ../cdp.mjs     WebSocket + CDP 帧编解码（零依赖，仓库根共享）      │
├──────────────────────────────────────────────────────────────────────────┤
│ 浏览器   Edge  --remote-debugging-port=9222                               │
│          必须由不受限上下文启动（沙箱会因命名管道被拒而杀它）               │
└──────────────────────────────────────────────────────────────────────────┘
```

分层原则：**越往下越通用**。`cdp.mjs` 不认识学习通，`cx-write.mjs` 不认识 CDP 帧格式，
`solve.mjs` 不认识页面 DOM。领域知识集中在 `extract.mjs` 与 `cx-write.mjs` 的页面表达式里。

---

## 3. 目录结构

```
chaoxing/
├─ README.md                    本文档
├─ WORKFLOW.md                  操作流程 SOP
├─ LOGBOOK.md                   ★ 答题经验日志（AI 错误模式 + 工程 bug，供训练本地模型）
│
├─ lib.mjs                      共用入口：listPages() + fatal() + 转出 WS
├─ inbox.mjs                    收件箱：列未读通知 / 穿透三层 iframe 打开作业页
├─ survey.mjs                   只读全题普查（不点击、不写入）
├─ extract.mjs                  抓题 → questions.json
├─ solve.mjs                    解题 → answers-cx.json（provider: openai | agent）
├─ review.mjs                   复核助手：并排打印题目与 AI 答案
├─ cx-write.mjs                 写入器（推演/写入/回读校验/保存/备份）
├─ verify.mjs                   刷新后校验持久化
├─ solve.selftest.mjs           solve.mjs 自测（mock 服务端，不需要 key）
│
├─ secrets.json                 ★ 含 key，别外传（key 也可用 keyFile 指向外部文件）
├─ secrets.example.json         配置模板 + 各厂商 baseUrl/model 对照
├─ DeepSeek-API.txt             ★ 用户的 key 文件（由 secrets.json 的 keyFile 指向）
│
├─ questions.json               extract 的产物（题目快照）
├─ answers-cx.json              solve 的产物（AI 答案全集）
├─ answers-cx.review.md         solve 的产物（复核表：原答案/AI答案/变化）
├─ answers-cx.prompt.md         provider=agent 的产物（解题任务包）
├─ answers-cx.reviewed.json     人工复核后确认要写的子集
├─ *.backup.json                cx-write 写入前自动备份的原值
└─ backup/q32-original.json     某次手工改写的回滚备份
```

### 文件职责

| 文件 | 输入 | 输出 | 副作用 |
|---|---|---|---|
| `lib.mjs` | 端口 | 页面列表 / 退出 | 无 |
| `survey.mjs` | 端口 | 题型、qid、当前答案、可操作性报表 | **无（严格只读）** |
| `extract.mjs` | 端口 | `questions.json` | **无（严格只读）** |
| `solve.mjs` | `questions.json` | `answers-cx.json` + 复核表 | 调外部 AI API（或只写任务包） |
| `cx-write.mjs` | 答案 JSON、`--plan/--write/--save` | 逐条回读结果 | **写入页面**；`--save` 触发保存；写备份文件 |
| `verify.mjs` | 答案 JSON | 一致/不一致报表 | **刷新页面** |
| `solve.selftest.mjs` | 无 | 通过/失败统计 | 起本地 mock 服务端、建临时目录后清理 |

---

## 4. 端到端数据流

```
[手动] 启动 Edge --remote-debugging-port=9222
   │
   ├─[人工] 收件箱 → 按红点定位未读作业 → 打开作业作答页
   │
   ├─ survey.mjs        只读普查：题型/qid/当前答案/控件可操作性
   │
   ├─ extract.mjs  ──►  questions.json          题干 + 选项 + 当前答案（只读）
   │
   ├─ solve.mjs    ──►  answers-cx.json         provider=openai → 调 API 逐题解
   │                    answers-cx.review.md    provider=agent  → 导出任务包，由 agent/人作答
   │
   ├─[人工/agent 复核] 读复核表，把确认要改的题抄成 answers-cx.reviewed.json
   │
   ├─ cx-write.mjs --plan      定位每题控件，打印「将做什么」，不写
   │                            └─ 文本题漏了 text 字段 → 直接 ERROR 中止
   │
   ├─ cx-write.mjs --write     写前备份原值 → 逐条写入 → 立即回读校验
   │       ├─ 选择题: opt.click() → 触发页面 addChoice() → 隐藏域 #answer<qid>
   │       └─ 文本题: ed.setContent(html) + ed.sync() → 隐藏 textarea
   │
   ├─ cx-write.mjs --save      保存草稿
   │       ├─ 优先: 点「暂时保存」按钮（elementFromPoint 自校验，防误点提交）
   │       └─ 回退: 按钮不存在时调页面自身的 saveWork()（同一条代码路径）
   │
   ├─ verify.mjs               刷新页面 → 从服务器重新加载 → 逐条核对是否真持久化
   │
   └─[人工] 核对 → 点「提交」
```

---

## 5. 领域模型：2 套控件机制覆盖 5 种题型

题目块统一是 `div.questionLi`，带三个可用属性：`typename`（题型）、`data`（qid）、`id="question<qid>"`。
但**答案控件分两套完全不同的机制**：

### 机制 A —— 选择题（单选 / 判断）

不用 `input[type=radio]`，而是自定义 div + 隐藏域：

```html
<div class="questionLi" typename="单选题" data="123456789">
  <input type="hidden" id="answertype123456789" value="0">   <!-- 0=单选 3=判断 -->
  <input type="hidden" id="answer123456789" value="B">       <!-- 答案存在这里 -->
  <div onclick="addChoice(this);" role="radio" qid="123456789" qtype="0">
    <span class="choice123456789 num_option fl" data="A">A</span>
```

- 定位：`.questionLi[data="<qid>"] .stem_answer > div[role=radio]`，值在 `span[data]`
- 写入：`opt.click()`（目标已选中则跳过 —— `addChoice` 是 **toggle**，再点会取消）
- 校验：`document.getElementById('answer' + qid).value`

### 机制 B —— 文本题（填空 / 简答 / 论述）

UEditor 富文本，实例挂在顶层 window：

```js
window.UE.instants['ueditorInstant13']    // 归属：看 ed.container 落在哪个 .questionLi 内
ed.setContent('<p>…</p>'); ed.sync();     // sync() 同步进隐藏 textarea，漏了提交时会丢
```

> ⚠️ **一道填空题可能有多个空，每个空是独立的 UEditor 实例 + 独立隐藏 textarea。**
> 实测《大数据采集与清洗》作业3 的 10 道填空题共 **23 个答题框**（每题为 2/2/3/2/3/2/3/1/2/3 个）。
> 所以 `questions.json` 的文本题带 `blankCount` 与 `blanks[]`，答案文件里 `text` 必须是**长度等于空数的数组**：
>
> ```json
> { "no": 23, "text": ["?", "=", "&"] }
> ```
>
> 只取第一个实例，会把「A、B、C」整串写进第一个空、其余全空着 —— 这是本项目踩过最隐蔽的坑，
> 工具现在会在空数不匹配时**直接报错中止**。

### 覆盖矩阵

| 题型 | 章节 | 数量 | 机制 | 状态 |
|---|---|---|---|---|
| 单选题 | 一 | 10 / 20 | A | ✅ 已验证 |
| 填空题 | 二 | 10 / 10 | B（**多空**）| ✅ 已验证（含 23 个答题框的多空写入）|
| 判断题 | 三 | 8 / 10 | A | ✅ 已验证 |
| 简答题 | 四 | 3 | B | ✅ 已验证 |
| 论述题 | 五 | 1 | B | ✅ 端到端（AI 解题 → 复核 → 写入 → 保存 → 刷新校验）|
| 多选题 | — | 0 | 疑似 A（`role=checkbox`） | ❓ **无样本，未验证** |
| 考试 `exam` | — | 0 | 未探索 | ❓ 有计时风险，未碰 |

> 数量列写 `作业3 / 另一份` 两处实测值，说明同一题型在不同作业里题量会变，脚本按页面实际结构走。

---

## 6. 依赖边界：为什么 `cdp.mjs` 不搬进来

`cdp.mjs` 是**通用** CDP 客户端，同时被两条流程使用：

```
通用录入流程            学习通流程
run.cmd / launch.ps1    chaoxing/*.mjs
selftest.mjs / citest.mjs
        │                      │
        └──────► ../cdp.mjs ◄──┘
                 （仓库根，共享）
```

把它搬进 `chaoxing/` 会让通用流程反向依赖学习通模块（`run.cmd` 要跑到 `chaoxing/` 里找客户端），
依赖方向就反了。所以按「共享的留在根、专属的收进目录」划分。

**若将来要独立分发 `chaoxing/`**：只需把 `cdp.mjs` 一并拷入，并把 `lib.mjs` 的
`import { WS } from '../cdp.mjs'` 改成 `'./cdp.mjs'`。整个目录只有这一处跨目录依赖。

### AI 接入是外部依赖，且完全可替换

`solve.mjs` 只依赖 **OpenAI 兼容的 `/v1/chat/completions`** 一种协议，换厂商只改配置：

| 厂商 | baseUrl | model 示例 |
|---|---|---|
| DeepSeek | `https://api.deepseek.com` | `deepseek-chat` |
| 硅基流动 | `https://api.siliconflow.cn` | `Qwen/Qwen2.5-7B-Instruct` |
| 智谱 | `https://open.bigmodel.cn/api/paas/v4` | `glm-4-flash` |
| OpenRouter | `https://openrouter.ai/api` | `deepseek/deepseek-chat` |

`provider=agent` 则完全不联网：导出任务包，由桌面端 AI 或人作答。

---

## 7. 关键设计决策

| # | 决策 | 理由（实测证据） |
|---|---|---|
| D1 | **用页面自身 API，不用鼠标坐标** | 真实作业页 14 个 UEditor 答题框，`scan` 报的坐标**全是帧内的 `(365,37)`**，而真实顶层坐标各不相同（`(464,-3960)` … `(410,792)`）。按坐标点会 14 次全落一处。帧内调 `setContent()` / `.click()` 不受 iframe 嵌套影响 |
| D2 | **不用 `cdp.mjs fill`** | 它按坐标点击，且在**顶层帧**回读 `document.activeElement` 校验；更危险的是它用全局 `Ctrl+A`+`Delete` 清空，焦点没落对时会选中整页并删掉已有答案 |
| D3 | **写入前先 `--plan` 推演** | 真实作业上试错代价高。推演打印每条的目标控件、当前值、将执行的动作。实测它当场拦下过一次「文本题误用 `value` 键名 → 会以空内容覆盖答案」 |
| D4 | **选择题统一按 A/B/C/D 编号再映射回选项值** | 判断题的选项值是 `true`/`false` 而非字母，直接让模型答值极易出错。统一字母后由代码映射，自测专门覆盖了这条（模型答 `B` → 正确得到 `"false"`）|
| D5 | **AI 只产出候选答案，写入前必须复核** | 本次实测：32 题里 AI 与原答案 24 同 8 异，逐个查证后**只有 4 题该改** —— AI 答对 2 题、答错 1 题、答成重写 1 题。见第 9 节 |
| D6 | **永不点提交；保存按钮点击前自校验** | 「暂时保存」与「提交」是紧挨着的兄弟节点。点击前用 `elementFromPoint` 确认命中项就是目标自身、且文本不含「提交」 |
| D7 | **保存按钮不存在时回退调 `saveWork()`** | 实测某些页面加载方式下顶部只有「提交」，`暂时保存` 按钮不在 DOM 里。`saveWork()` 正是该按钮 onclick 的实现（`syncAnswer` 全部题目 + `saveAnswer()` 带 `&saveStatus=1`），与提交（`submitValidate` → `ready2Submit`）是两条独立路径 |
| D8 | **写后必须回读校验 + 写前备份** | 只相信页面回读的值。文本题比较时**忽略空白** —— `getContentTxt()` 会去掉段落分隔符（实测 212 字写成后回读 204 字，差的就是 8 个换行）|
| D9 | **文本题必须给 `text` 字段，否则中止** | 用 `value` 写文本题会解析出空串 → 清空原有答案。推演阶段报错中止，写入循环里还有一层兜底 |
| D10 | **错误出口统一走 `fatal()`** | 本流程最常见的失败是「Edge 没启动」。裸 `ECONNREFUSED` 堆栈会让人查错方向，`lib.mjs` 把它翻译成「沙箱限制 + 手动启动命令」 |
| D11 | **key 一个字符都不打印** | 日志只报 `***MASKED***(len=35)`；响应体不做整体打码（那会把 `Insufficient Balance` 这类关键信息也抹掉），只替换里面形如 key 的串 |
| D12 | **文本题按空数校验，不匹配就中止** | 多空填空题每个空是独立答题框。答案给成一整串时，实测会被写进第一个空、其余全空着，而回读校验也只验了第一个空，**表面全 OK、实际大面积丢分**。现在 `text` 必须是长度等于 `blankCount` 的数组，否则推演阶段报 ERROR、写入循环再兜底 |
| D13 | **详情抽屉开着时不切换内容** | 收件箱点另一行时，行会被标已读但详情面板仍是上一条（实测据此误开了同一份作业）。所以 `inbox.mjs` 在点击前先重置 `frame_content` 把抽屉关掉，并比对详情 iframe 的 src 确认真的切换了 |

---

## 8. 安全性设计

- **不提交**：只有 `--save` 会碰按钮，且只碰「暂时保存」；「提交」在代码里没有任何调用点
- **可回滚**：`--write` 前自动把受影响题目的原值写成 `*.backup.json`，照着重跑即可还原
- **幂等**：写入前判断「是否已一致」，一致就跳过
- **最小暴露**：调试端口只监听 `127.0.0.1`；key 只从本地文件或环境变量读，日志打码
- **不进仓库**：`secrets.json` 与 `DeepSeek-API.txt` 含密钥，别外传
- **用完即关**：调试通道随 Edge 进程结束而关闭

---

## 9. 实测记录：AI 解题的准确率

作业：《大数据采集与清洗》第 2 讲，32 题 / 满分 100。模型 `deepseek-chat`，`temperature=0`，32 题 11.7 秒解完。

**AI 与原答案：24 题相同，8 题不同。逐个查证后只有 4 题该改。**

| 题 | 原答案 | AI 答案 | 查证结论 |
|---|---|---|---|
| 10 单选 | B | C | ✅ **AI 对**。B 写的是「find_all() 只返回第一个」，这本身就是错误表述 |
| 13 填空 | requests | Response | ✅ **AI 对**。题干已说「通过 requests 库」，空处要的是**对象类型** |
| 17 填空 | `'hhtml.parser'` | 解析器类型 | ❌ **都不对**。原答案拼错（双 h），AI 答成了题干自己的解释。正确是 `'html.parser'` |
| 18 填空 | find_all | find_all( ) | 都对，原答案更干净 |
| 29 简答 | 课程四步术语 | 通用教材框架 | ✅ **原答案更好**。本卷第 11 题填空题自己定义了「获取数据、____、提取数据、存储数据」，AI 把「解析」和「提取」并成了一步 |
| 30 简答 | 只答「为什么用 wb」 | 代码 + 原因 | ✅ **AI 更完整**。题干要求「写出关键代码」，原答案**没写代码** |
| 31 简答 | 有错别字 | 更严谨 | 都可 |
| 32 论述 | 用户撰写 | AI 重写 | ✅ **保留原答案**。AI 版编造了「某公司…被判赔偿」这种**没有依据的具体案例** |

**量化结论：8 处分歧中，AI 完全正确的只有 2 处。** 如果直接把 AI 答案全量写回，
会覆盖掉 6 处本来更好的答案——包括把用户自己写的论述题换成含编造案例的版本。
这就是「必须复核」不是形式主义的原因。

复核后实际写入 4 题（10、13、17、30），保存草稿，刷新后校验 4/4 持久化，其余 28 题未动。

---

## 10. 扩展指南

**加一种新题型**
1. 先 `node chaoxing/survey.mjs` 看该题的 `typename` 与内部控件
2. 若属于机制 A：`cx-write.mjs` 的 `optOf()` 已按 `span[data]` 匹配，通常无需改动
3. 若是新的编辑器：在 `extract.mjs` 与 `cx-write.mjs` 的 `editorOf()` 旁加探测分支
4. 在 `survey.mjs` 与 `solve.mjs` 的 `buildMessages()` 里补题型对应的提示词

**换 AI 厂商**：改 `secrets.json` 的 `baseUrl` + `model` 即可，代码不用动

**换到别的学习通页面（如考试 `exam`）**
- 先确认页面是否也有 `.questionLi` + `#answer<qid>` 结构
- 考试可能有计时与防切屏，**不要**在有计时的页面上做试错探测

**批量多份作业**：各脚本都只操作「当前打开的作业页」，一次一份。批量需在外层循环里逐份打开再调用

---

## 11. 已知不足

| 项 | 说明 |
|---|---|
| AI 答案准确率有限 | 第 9 节实测：8 处分歧只有 2 处 AI 正确。**永远要复核**，尤其论述题的举例 |
| 多选题未验证 | 本卷无多选题。`addChoice` 会拼接所有 `check_answer` 的值，暗示支持，但无样本 |
| 考试未探索 | `workOrExam=exam` 页面结构可能不同，且有计时风险 |
| 「暂时保存」按钮缺失的原因未查明 | 实测直接打开作业 URL 时顶部只有「提交」。已用 `saveWork()` 回退绕过，但为何被省略不清楚；若某次连 `saveWork` 也不可用，只能人工保存 |
| 依赖固定 URL 关键词 | `cx-write.mjs`/`survey.mjs`/`extract.mjs`/`verify.mjs` 用 `/dowork/` 匹配作业页 |
| 无并发保护 | 假定只有一个作业页标签；多开时取第一个匹配项 |
| 一次一份作业 | 没有多作业队列，逐份手工打开 |
