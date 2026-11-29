# 学习通做题工作流

本文记录的是**在真实学习通页面上验证过**的流程，不是设计设想。每一步的结论都来自实测，踩过的坑都写在
[第 6 节](#6-陷阱清单)。

适用范围：chaoxing 系（`i.chaoxing.com` 个人空间 → 收件箱 → 作业作答页）。
工具：`chaoxing/` 目录下的脚本 + 根目录的 `cdp.mjs`（零依赖 CDP 客户端）。
本目录的组织方式与依赖边界见 [README.md](README.md)。

> ⚠️ **本工作流只写入答案，永不点击「提交」。** 提交是不可逆的，必须由本人核对后手动完成。

---

## 1. 前置：启动带调试端口的 Edge

**Edge 无法在 DSH 受限沙箱里启动。** 沙箱禁止创建命名管道，而 Chromium 的 Mojo 进程间通道就是命名管道，
进程一起来就 `FATAL` 退出：

```
FATAL:mojo\public\cpp\platform\platform_channel.cc:187] Check failed: 拒绝访问。 (0x5)
```

所以启动 Edge 必须有**一次不受限调用**（或在资源管理器里双击 `run.cmd`）：

```powershell
& "C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe" `
  --remote-debugging-port=9222 `
  --remote-allow-origins=* `
  --user-data-dir="{{REPO_DIR}}/edge-profile" `
  --no-first-run --no-default-browser-check
```

Edge 起来之后，后续所有 `node cdp.mjs ...` 都能在沙箱内正常跑——它们只需要访问 `127.0.0.1:9222`。

验证：

```powershell
node cdp.mjs 9222 version      # 应输出 Edg/<版本> + 协议 1.3
node cdp.mjs 9222 list         # 列出标签页
```

---

## 2. 打开学习通 → 收件箱

```powershell
# 新建标签页（注意是 PUT，且 URL 要转义）
$u = [uri]::EscapeDataString('https://i.chaoxing.com')
Invoke-WebRequest -UseBasicParsing -Method Put "http://127.0.0.1:9222/json/new?$u"
```

登录后 `i.chaoxing.com` 会跳到个人空间。**收件箱不是独立页面**，点侧边栏是用 `setUrl()` 把内容塞进
`iframe#frame_content`，顶层 URL 不变：

```
i.chaoxing.com  (顶层, document.domain = chaoxing.com)
 └─ iframe#frame_content        notice.chaoxing.com/pc/notice/myNotice
     └─ iframe.iframeModeIframe  .../detail?noticeIframe=true      ← 点开某条通知后才出现
         └─ iframe.attach-insertWeb  noteyd.chaoxing.com/attachment/insertWeb.html
```

`document.domain` 被两端都设成 `chaoxing.com`，所以这些跨子域 iframe 的 `contentDocument` **可以直接访问**
（前提是对方没发 `Origin-Agent-Cluster: ?1`，那会禁用 `document.domain`）。

---

## 3. 找出「带红点」的未读作业

列表行是 `div.openNotice`。**每一行的 `.dataBody_file` 里都有两个 `<span class="redDot">`**：

- 第一个带内联 `style="opacity:0"`，`aria-label="这是一条通知"` —— 纯装饰
- 第二个没有任何内联样式，默认 `opacity:1` —— **这才是真红点**

判定方法（只看 opacity，不看类名，更不要靠肉眼缩略图）：

```js
const visible = Array.from(row.querySelectorAll('.redDot')).filter((el) => {
  const st = getComputedStyle(el), r = el.getBoundingClientRect();
  return st.display !== 'none' && st.visibility !== 'hidden'
      && Number(st.opacity) > 0.05 && r.width >= 2 && r.height >= 2;
});
```

行上的 `notice_unread` 类名**不能**作为依据——所有行都有。点开后红点消失，可用来自查。

---

## 4. 打开作业页

点行 → 右侧详情在嵌套 iframe 里展开。详情里的作业入口本身又是第三层 iframe，它的 `name` 属性是
**base64(URL 编码的 JSON)** 双层编码，解开就能拿到作业参数和真实地址：

```js
const obj = JSON.parse(decodeURIComponent(Buffer.from(nameAttr, 'base64').toString()));
obj.att_web.url   // https://mooc1-api.chaoxing.com/examApi/intoexamorwork?taskrefId=...&workOrExam=work&enc=...
```

`workOrExam=work` 表示**作业**（`exam` 才是考试，考试可能有计时，谨慎）。点它会在新标签页打开
`mooc1-api.chaoxing.com/mooc-ans/mooc2/work/dowork?...`。

---

## 5. 作业页：5 种题型，2 套机制

先普查一遍（**只读**）：

```powershell
node chaoxing/survey.mjs
```

题目块统一是 `div.questionLi`，带 `typename`（题型）、`data`（qid）、`id="question<qid>"`。
答案分两套机制：

### 5.1 选择题（单选 / 判断）

**不用 `input[type=radio]`**，而是自定义 div + 隐藏域：

```html
<div class="questionLi" typename="单选题" data="123456789">
  <input type="hidden" id="answertype123456789" value="0">   <!-- 0=单选 3=判断 -->
  <input type="hidden" id="answer123456789" value="B">       <!-- 答案存在这里 -->
  <div class="clearfix answerBg" onclick="addChoice(this);" role="radio" qid="123456789">
    <span class="choice123456789 num_option fl" data="A">A</span>
    ...
```

`addChoice()` 的行为（读源码确认）：

1. 点已选中的 → **取消选中**（是 toggle）
2. 点未选中的 → 先清空同题所有 `check_answer`，再给当前项加上
3. 把所有带 `check_answer` 的 `span[data]` 拼起来，写进 `$("#answer" + qid).val(...)`

**写入方法**（无坐标、不受 iframe 影响）：

```js
const block = document.querySelector('.questionLi[data="' + qid + '"]');
const opt = [...block.querySelectorAll('.stem_answer > div[role=radio]')]
  .find(o => o.querySelector('span[data]').getAttribute('data') === want);
if (opt.getAttribute('aria-checked') !== 'true') opt.click();   // ← 必须先判断，否则会取消选中
```

回读校验：`document.getElementById('answer' + qid).value === want`。

> 多选题（`role=checkbox`）本卷没有，机制未经验证；`addChoice` 拼接多个值的写法暗示支持多选，
> 但需要拿到真实多选题页才能确认。

### 5.2 文本题（填空 / 简答 / 论述）

都是 UEditor 富文本，实例挂在顶层 window 上：

```js
window.UE.instants['ueditorInstant13']   // 每个实例对应一道题
```

归属判定：实例的 `ed.container` 落在哪个 `.questionLi` 里面，就是哪一题。
每个实例都带一个已同步的隐藏 textarea（如 `answer406322423`），正是表单提交用的字段。

**写入方法**：

```js
ed.setContent('<p>第一段</p><p>第二段</p>');
ed.sync();                        // 同步到隐藏 textarea，漏了这步提交时可能丢失
```

回读校验：`ed.getContentTxt()`（⚠️ 会去掉段落分隔符，比较多段文本时必须忽略空白再比）
+ `textarea.value === ed.getContent()`。

---

## 6. 抓题与 AI 解题

### 6.1 抓题（只读）

```powershell
node chaoxing/extract.mjs                     # → chaoxing/questions.json
```

导出每道题的题号、qid、题型、章节、题干、选项、当前答案、控件句柄。会顺带核对每章
「抓到几题」与标题里声明的「共 N 题」是否一致，不一致会打 `[!]` 警告。

### 6.2 解题

两条路，挑一条：

```powershell
# A. 调 AI API（需要 key，见 secrets.json）
node chaoxing/solve.mjs

# B. 不联网：导出解题任务包，交给桌面端 AI 或你自己作答
node chaoxing/solve.mjs --provider agent      # → answers-cx.prompt.md
```

常用开关：

```powershell
node chaoxing/solve.mjs --dry-run             # 只打印将要发送的提示词，不调 API
node chaoxing/solve.mjs --only 1,2,3          # 只解指定题号
node chaoxing/solve.mjs --types 判断题        # 只解指定题型
node chaoxing/solve.mjs --skip-answered       # 跳过已有答案的题，只补空题
```

产出两个文件：

- `answers-cx.json` —— 答案全集，供 `cx-write.mjs` 直接使用
- `answers-cx.review.md` —— **复核表**，逐题列出「原答案 / AI 答案 / 变化」，
  变化标为 `🆕 新增` / `＝ 相同` / `⚠️ 覆盖`，末尾给合计

### 6.3 复核（关键，别跳）

**AI 只产出候选答案。** 实测 32 题里 AI 与原答案 24 同 8 异，逐个查证后**只有 4 题该改**：
AI 完全答对 2 处、答错 1 处、答成重写 1 处（详见 [README.md](README.md) 第 9 节）。

复核方式：打开 `answers-cx.review.md`，把确认要改的题抄成一份小文件（如 `answers-cx.reviewed.json`）：

```json
{ "answers": [
    { "no": 10, "value": "C" },
    { "no": 13, "text": "Response" }
] }
```

> ⚠️ 键名与结构按题型区分：
> - **选择题**用 `value`（选项字母，或 `true`/`false`）
> - **文本题**（填空/简答/论述）用 `text`；**多空的填空题 `text` 必须是数组**，长度等于空数：
>
>   ```json
>   { "answers": [
>       { "no": 10, "value": "C" },
>       { "no": 23, "text": ["?", "=", "&"] }
>   ] }
>   ```
>
> - 文本题误用 `value` → 推演阶段报错中止（防的是以空内容覆盖答案）
> - 多空题给成一整串 → 推演阶段报「有 N 个空，答案却给了 1 段」并中止。
>   实测这个坑会让答案只写进第一个空、其余留空，而回读校验也只验第一个空，**表面全 OK**
> - 复核前可以先 `node chaoxing/extract.mjs` 看输出末尾的「多个空/多个答题框」清单，确认每道填空题有几个空

---

## 7. 写入、保存与校验

```powershell
node chaoxing/cx-write.mjs --plan  answers-cx.reviewed.json            # 1. 先推演
node chaoxing/cx-write.mjs --write --save answers-cx.reviewed.json     # 2. 写入 + 保存
node chaoxing/verify.mjs answers-cx.reviewed.json                      # 3. 刷新校验持久化
```

答案文件格式（`answers-cx.example.json` 是可直接跑的示例）：

```json
{ "answers": [
    { "no": 1,  "value": "B" },
    { "no": 21, "value": "false" },
    { "no": 32, "text": "第一段\n\n第二段" }
] }
```

### 各步做什么

1. **`--plan` 推演**：定位每条的控件，打印「当前值 → 目标值 → 将执行的动作」，**不写任何东西**。
   有题定位失败或键名用错 → 整体中止。
2. **`--write` 写入**：先把受影响题目的**原值备份**到 `*.backup.json`，再逐条写入并**立即回读校验**。
   文本题比较时忽略空白（`getContentTxt()` 会去掉段落分隔符，实测 212 字写成后回读 204 字）。
3. **`--save` 保存草稿**：
   - 优先点「暂时保存」按钮，点击前用 `elementFromPoint` 自校验：命中元素必须就是它本身、且不含「提交」
     —— 这两个按钮是紧挨着的兄弟节点，误点是灾难。
   - 按钮不存在时（实测某些加载方式下会被页面省略）**回退调页面自身的 `saveWork()`**，
     它正是该按钮 onclick 的实现（`syncAnswer` 全部题目 + `saveAnswer()` 带 `&saveStatus=1`），
     与提交（`submitValidate` → `ready2Submit`）是两条独立路径。
   - 成功标志：页面提示 `保存成功！完成后请及时提交作业！`
4. **`verify.mjs` 刷新校验**：`Page.reload` 从服务器重新加载，逐条核对答案是否真的还在。
   **没刷新验证过的保存不算保存** —— 内存里的改动刷新即失。
5. **提醒本人手动提交**。脚本到此为止，永不点提交。

---

## 8. 陷阱清单

| 陷阱 | 后果 | 正确做法 |
|---|---|---|
| Edge 在沙箱里启动 | Mojo `0x5` 崩溃 | 用一次不受限调用启动，或手动双击 `run.cmd` |
| 用 `scan` 输出的坐标点击 | **14 个框坐标全是 `(365,37)`**（帧内坐标），点击全落一处 | 不要用坐标；在帧内调 API / `.click()` |
| 全局 `Ctrl+A` + `Delete` 清空 | 焦点没落进目标框时会选中整页并删除已有答案 | 帧内 `setContent()` 覆盖，别用键盘清空 |
| 靠缩略图肉眼找红点 | 会认错行（实测错过一次） | 按 `opacity` 判定 |
| `.redDot` 第一个元素 | 带 `opacity:0`，是装饰 | 取第二个 / 或按 opacity 过滤 |
| `notice_unread` 类名 | 所有行都有，区分不出未读 | 不用它 |
| `scan` 的「已填 N 字」 | `cdp.mjs` 里 `slice(0,40)` 截断，>40 字一律显示 40 | 别信这个数，用 `survey.mjs` |
| `getContentTxt()` | 段落分隔符被去掉 | 比较时忽略空白 |
| `addChoice` 是 toggle | 对已选中的选项再点会取消 | 写前判断 `aria-checked` |
| iframe 的 `name` vs `id` | UEditor 的帧是 **id** = `ueditor_13`，不是 name | 用 `UE.instants` 定位，别用选择器拼 |
| 页面 `.questionLi` 里没有 radio | 用 `input[type=radio]` 找控件会一无所获 | 找 `div[role=radio]` + 隐藏域 |
| `cdp.mjs fill` 用在真实作业页 | 必然失败（坐标错帧 + 校验取错文档） | 用 `cx-write.mjs` |
| **文本题误用 `value` 键名** | 解析出空串 → **以空内容覆盖原有答案** | 文本题必须用 `text`；推演阶段会报错中止，写入循环另有兜底 |
| **多空填空题只给一整串** | 答案只进第一个空，其余留空；**回读校验也只验第一个空，表面全 OK** | `text` 用数组按空给，长度必须等于空数；推演阶段会报错中止 |
| **收件箱详情抽屉开着时点别的行** | 行被标已读，但详情面板仍是上一条 → **误开同一份作业** | 先重置 `frame_content` 关掉抽屉；并比对详情 iframe 的 src 确认真的切换 |
| **以为保存过就没事了** | 内存里的改动刷新即失 | 必须 `verify.mjs` 刷新后核对 |
| **「暂时保存」按钮不存在** | 直接打开作业 URL 时顶部可能只有「提交」 | 脚本回退调 `saveWork()`；两条路径都不行就人工保存 |
| **全量覆盖 AI 答案** | 实测 8 处分歧只有 2 处 AI 正确，会覆盖掉更好的答案 | 看复核表，只写确认要改的题 |
| `getContentTxt()` 丢换行 | 回读字数比写入少（差的就是换行数） | 比较时忽略空白即可，不是错误 |
| key 里混入全角字符/空格 | fetch 抛 `Cannot convert argument to a ByteString` | 脚本提前校验并指出第几个字符不是 ASCII |
| API 返回 402 | 账户余额不足，不是 key 错 | 充值或换厂商；401 才是 key 问题 |

---

## 9. 文件清单

| 文件 | 作用 |
|---|---|
| `survey.mjs` | **只读**全题普查：题型、qid、当前答案、控件可操作性 |
| `extract.mjs` | **只读**抓题 → `questions.json` |
| `solve.mjs` | 解题：`provider=openai` 调 API，`provider=agent` 导出任务包（不需 key） |
| `solve.selftest.mjs` | solve 自测（mock OpenAI 服务端，29 项断言，不需要真 key） |
| `cx-write.mjs` | 写入器：推演 / 写入 / 回读校验 / 保存 / 写前备份 |
| `verify.mjs` | 刷新后校验持久化 |
| `lib.mjs` | 共用入口：`listPages()`（含「Edge 没启动」的可操作提示）+ `fatal()` |
| `shot.mjs` | 给指定标签页截图 |
| `secrets.json` ★ | AI 配置（含 key，或指向 key 文件），**别外传** |
| `secrets.example.json` | 配置模板 + 各厂商 baseUrl/model 对照 |
| `answers-cx.example.json` | 答案文件格式示例（内容 = 当前答案，误跑 `--write` 也是空操作） |
| `answers-cx.reviewed.json` | 人工复核后确认要写的子集（示例） |
| `backup/*.json`、`*.backup.json` | 改写前的原文备份（回滚用） |
| `README.md` | 本目录的架构文档（分层、依赖边界、设计决策、扩展指南） |

本目录之外的依赖：

| 文件 | 作用 |
|---|---|
| `../cdp.mjs` | CDP 客户端（`version`/`list`/`scan`/`fill`/`probe`）。**真实学习通作业页请勿用 `fill`** |
| `../run.cmd` / `../launch.ps1` | 一键启动带调试端口的 Edge |
| `../fixtures/quiz.html` | 本地模拟答题页（含禁止粘贴拦截），不碰真实作业的练手环境 |
| `../selftest.mjs` / `../citest.mjs` | 无浏览器的自测（模拟 CDP 服务端），改 `cdp.mjs` 后跑 |

---

## 10. 实测记录（2026-10-15）

作业：《大数据采集与清洗》第 2 讲，`workId=...`，`courseId=...`，`classId=...`，
`answerId=...`，题量 32 / 满分 100。

### 打通链路

| 环节 | 结果 |
|---|---|
| 连接 Edge（CDP 9222） | ✅ |
| 个人空间 → 收件箱 → 按红点定位未读作业 | ✅ 唯一未读是《大数据采集与清洗》第2讲 |
| 三层 iframe 穿透 → 打开作业作答页 | ✅ |
| `survey.mjs` 普查 32 题 | ✅ 5 种题型，32/32 已作答 |
| 选择题隐藏域与高亮选项一致性 | ✅ 18/18 |
| UEditor 实例与 textarea 绑定 | ✅ 14/14 |
| 第 32 题写入完整答案（507 字 / 4 段） | ✅ 回读逐字一致 + 保存 + 刷新仍在 |

### AI 解题（本次新增）

| 环节 | 结果 |
|---|---|
| `extract.mjs` 抓题 | ✅ 32 题，章节数 10/10/8/3/1 与标题声明完全一致 |
| `solve.mjs` + `deepseek-chat` 解题 | ✅ 32/32，耗时 11.7 秒 |
| `solve.selftest.mjs`（mock 服务端） | ✅ 29/29 |
| AI 与原答案对比 | 24 相同 / 8 不同 |
| **逐个查证 8 处分歧** | **AI 完全正确仅 2 处**；1 处双方都不对；1 处原答案更好（AI 举了编造案例）；1 处 AI 更完整 |
| 复核后写入 | ✅ 4 题（10、13、17、30）|
| 保存草稿 | ✅ 页面提示「保存成功」（按钮缺失，走 `saveWork()` 回退）|
| `verify.mjs` 刷新校验 | ✅ 4/4 持久化，其余 28 题未动 |

### 过程中抓到并修掉的 4 个会毁数据的 bug

| bug | 后果 |
|---|---|
| 全失败时仍写出空答案文件 | 会覆盖掉上一份好答案 |
| key 打码规则失效 | 占位 key 被原样打印 |
| 文本题误用 `value` 键名 | 以空内容覆盖答案（推演拦下）|
| `--write` 前不备份 | 改错无法回滚 |
