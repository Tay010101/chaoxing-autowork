---
name: chaoxing-homework
description: Fill Chaoxing homework via the bundled CDP toolkit.
version: 0.1.0
author: Your Name, Hermes Agent
license: MIT
platforms: [windows]
metadata:
  hermes:
    tags: [chaoxing, 学习通, homework, cdp, browser-automation, edgelink]
    related_skills: []
---

# Chaoxing Homework Skill

驱动 `{{REPO_DIR}}` 工作区的 CDP 工具链，完成学习通（chaoxing）作业的**抓题 → AI 解题 → 复核 → 写入 → 保存草稿 → 刷新校验**。
本技能只写答案与存草稿，**永不点提交**。需要上传附件（实物照片 / Word）的作业不在能力范围内。

本文件是**源文件**，装在 `{{REPO_DIR}}/skill\SKILL.md`；运行副本在
`{{AGENT_SKILLS_DIR}}/chaoxing-homework\SKILL.md`。改完源文件要重新安装（见 How to Run 最后一条）。

## When to Use

- 用户要求完成、批量作答或核对学习通作业
- 用户要求查看学习通未读作业 / 某份作业的题目结构
- **Don't use for:** 需要拍照 + 上传 Word 附件的实操作业；`workOrExam=exam` 的考试（有计时与防切屏，未验证）

## Prerequisites

- 工作区 `{{REPO_DIR}}`，脚本在 `{{REPO_DIR}}/chaoxing\`，Node ≥ 18
- **Edge 带调试端口运行**（`127.0.0.1:9222`），且用固定 profile `{{REPO_DIR}}/edge-profile` 保留登录态：

  ```
  terminal(command='Start-Process "C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe" -ArgumentList "--remote-debugging-port=9222","--remote-allow-origins=*","--user-data-dir={{REPO_DIR}}/edge-profile","--no-first-run","--no-default-browser-check","https://i.chaoxing.com"')
  terminal(command='Invoke-WebRequest -UseBasicParsing http://127.0.0.1:9222/json/version')
  ```

  第二条返回 `Browser: Edg/...` 才算就绪。
  **注意**：若在受限沙箱里启动 Edge 会因命名管道被拒而崩溃（错误码 0x5），必须用有完整权限的 `terminal`。
- AI 后端：`{{REPO_DIR}}/chaoxing\secrets.json`（`baseUrl` + `model` + `apiKey` 或 `keyFile`），
  或加 `--provider agent` 走无 key 的任务包模式。切换厂商只改配置，不改代码。

## How to Run

所有命令都在 `{{REPO_DIR}}` 下执行：

```
terminal(command='node chaoxing/<script>.mjs <args>', workdir='{{REPO_DIR}}', timeout=180)
```

安装/更新本技能（改过源文件后执行）：

```
terminal(command='Copy-Item "{{REPO_DIR}}/skill\SKILL.md" "{{AGENT_SKILLS_DIR}}/chaoxing-homework\SKILL.md" -Force', timeout=30)
```

**新装的技能要新会话才加载**（技能加载器在会话启动时初始化），当前会话看不到，这是预期行为。

## Quick Reference

```
node chaoxing/inbox.mjs                        列收件箱，★ 标未读
node chaoxing/inbox.mjs --open <序号>          打开某条作业（穿透三层 iframe）
node chaoxing/inbox.mjs --from-detail          从已展开的详情读取（重试时用这个）
node chaoxing/extract.mjs --out <file>         抓题 → questions JSON（只读）
node chaoxing/survey.mjs                       只读全题普查（题型/控件/当前答案）
node chaoxing/solve.mjs --in <file> --course "课程名"
node chaoxing/review.mjs --questions <q> --answers <a>
node chaoxing/cx-write.mjs --plan  <a>         推演，不写
node chaoxing/cx-write.mjs --write --save <a>  写入 + 暂时保存 + 自动备份原值
node chaoxing/verify.mjs <a>                   刷新页面，逐题核对是否真持久化
node chaoxing/solve.selftest.mjs               solve 自测（mock 服务端，不需要 key）
```

## Procedure

1. **确认 Edge 就绪** —— `json/version` 返回 `Edg/`；不通则按 Prerequisites 启动。
   *完成标准：调试端口有响应。*

2. **定位作业** —— `inbox.mjs` 列表；未读只有几条时要**先跟用户确认写哪一份**，不要猜。
   然后 `inbox.mjs --open <序号>`。
   *完成标准：新标签页标题变成「作业作答」，URL 含 `dowork`。*
   *若标题是「提示」且正文「无效的作业或已经被删除」，说明这条通知是失效的旧通知 —— 同款作业在收件箱里常有多条，换一条试。*

3. **抓题** —— `extract.mjs --out chaoxing/questions-<id>.json`。
   *完成标准：章节里「抓到 N 题」与标题声明的「共 N 题」逐节吻合；末尾若有「多个空/多个答题框」清单，记下哪些题是多空题。*

4. **解题** —— `solve.mjs --in <file> --course "<课程名>"`。
   **`--course` 必填**：默认提示词写死「Python 网络爬虫课程」，给模型错误的学科背景会污染答案。
   *完成标准：`answers-cx.json` 题数 = 抓到的题数，失败 0 条。*

5. **复核（不可跳过）** —— `review.mjs` 并排打印题目与 AI 答案，**逐题判断**。
   *完成标准：每道题你都能说出「为什么对」；有疑问的题按 Hard Rules 处理，并把订正写进一份小的 `answers-*.json`。*

6. **推演** —— `cx-write.mjs --plan <answers>`。
   *完成标准：每条动作都是「点选项 X」或「写入 N 个空」，没有 `ERROR`；多空题显示「写入 N 个空 → ueditorInstant…」。*

7. **写入并保存** —— `cx-write.mjs --write --save <answers>`。
   *完成标准：每题回读 `OK`；页面提示「保存成功！完成后请及时提交作业！」。*

8. **刷新校验** —— `verify.mjs <answers>`。
   *完成标准：「一致 N / N」且输出「草稿已持久化到服务器」。*
   **没刷新验证过的保存不算保存** —— 内存里的改动刷新即失。

9. **交还给用户** —— 报告写了哪些题、哪儿有疑问、哪些没做，并提醒**提交必须用户本人点**。

## Hard Rules

1. **永不点「提交」**。脚本里没有任何提交调用点，也不要自己加。提交前必须由用户核对。
2. **先 `--plan` 再 `--write`**。推演能抓出键名/空数/定位错误，直接写等于拿真实作业试错。
3. **写后必须 `verify.mjs`**。
4. **多空填空题的 `text` 必须是数组**，长度等于空数：`{"no": 23, "text": ["?", "=", "&"]}`。
5. **选择题用 `value`，文本题用 `text`**。键名写错会以空内容覆盖答案。
6. **AI 只产出候选答案**，写入前必须人工复核 —— 实测 55 题里 AI 原始正确 50 题（90.9%），且错的那几题**能骗过自动校验**。
7. **不要用 `cdp.mjs fill`**。它按坐标点击、在顶层帧校验、用全局 `Ctrl+A` 清空，在真实作业页必然失败且有删答案风险。

## Pitfalls

- **多空填空只取第一个框**：`editorOf()` 只返回第一个 UEditor 实例，会把「A、B、C」整串写进第一个空、其余留空，
  而回读校验也只验第一个框，**表面全 OK**。工具现已改成 `editorsOf()` 全取 + 空数不匹配直接中止。
- **选项值被页面打乱**：显示顺序 A/B/C/D 与 `span[data]` 的存储值不对应（如第 1 题是 `D/C/B/A`）。
  按**显示位置**答题，脚本已按索引映射回 `data`，不要按存储值猜。
- **多选题机制不同**：`answertype=1` / `role=checkbox` / `addMultipleChoice`（**不清空其它项**，可累加），
  且拼接结果会被 `sortMultiAnswer` 排序（存成 `"ABC"`）→ 校验必须按**字符集合**比较。
- **「暂时保存」按钮可能不存在**：某些加载方式下顶部只有「提交」。工具会自动回退调页面自身的 `saveWork()`
  （`saveStatus=1`，与提交的 `submitValidate → ready2Submit` 是两条路径）。
- **收件箱详情抽屉开着时不切换**：点另一行会被标已读但详情仍是上一条 → 误开同一份作业。
  工具会先重置 `frame_content` 并比对详情 iframe 的 `src` 确认切换。
- **`answers-cx.json` 每次 solve 都被覆盖**，留档要先改名。
- **`verify.mjs` 不能等 UEditor 就绪**：纯选择题作业一个 UEditor 都没有。已改为等 `readyState` + `.questionLi`。
- **`getContentTxt()` 丢段落分隔符**：回读字数比写入少是正常的，比较时忽略空白。

## Verification

一次完整达标要同时满足：

- `extract.mjs` 每节「抓到 N 题」= 标题声明的题数
- `cx-write.mjs --write` 每题 `OK`，多空题逐空 `OK`
- 页面出现「保存成功！完成后请及时提交作业！」
- `verify.mjs` 输出「一致 N / N」+「草稿已持久化到服务器」
- 用户侧确认：**未提交**、疑问题已告知

深入阅读（都在 `{{REPO_DIR}}/chaoxing\`）：`WORKFLOW.md` 步骤 SOP、`README.md` 架构与 13 条设计决策、
`LOGBOOK.md` AI 错误模式与 12 个工程 bug（含可自动化的后处理规则）。
