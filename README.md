# 缺口挖掘助手 · MVP v0.2

> 公开仓库：https://github.com/wangchaofelix/gap-miner-mvp  
> 测试报告：[测试报告.md](测试报告.md)

> 输入文献 → 抽取证据 → 找到研究缺口 → 给出带证据的选题建议。
> 完全离线运行的规则引擎 MVP；无账号、无数据库、无外部 API。

## 1. 这是什么

本目录是阶段⑥的可运行 MVP，依据 `04-PRD.md` v0.3、`05-原型/` 与 `06-MVP/开发计划.md` v0.1 实现。

主流程：

```text
上传文本型 PDF
→ 校验（类型 / 大小 / 页数 / 数量 / 重复）
→ pdfjs-dist 解析文本 + 分页标记
→ 分节 / 分段
→ 单篇抽取（研究问题 / 理论 / 方法 / 样本 / 结论 / 局限）
→ 缺口候选（局限 / 未来方向）
→ 关键词 + Jaccard 聚类
→ quote 归一化子串校验
→ 缺口强度 / 排序 / 去重
→ 选题生成（可行性 5 维）
→ 中文报告 + 证据附录
```

关键红线：

- 每条缺口至少 1 条已验证 quote；未通过校验的候选直接丢弃。
- A/B 级跨文献缺口至少 2 篇文献支持；C 级允许单篇明确局限并标注。
- 少于 5 条已验证缺口时明确输出「证据不足」，不硬凑。
- 2 条选题来自不同主缺口；每条标「待验证」。
- 报告标「AI 生成，需核验」。

## 2. 技术栈

| 层 | 选型 |
| --- | --- |
| 运行时 | Node.js 24（`engines` 要求 >=20） |
| 后端 | Express 4 + Multer 2 |
| PDF 解析 | `pdfjs-dist` 4.10.38 |
| 示例 PDF 生成 | `pdfkit` |
| 前端 | 原生 HTML / CSS / JS（无构建、无 CDN） |
| 存储 | 内存 Map + `tmp/` 临时文件；TTL 24h |
| 分析 | 规则 / 启发式引擎；无 LLM、无联网 |

> 这是可复现的规则引擎 MVP，不等同于 LLM 的语义能力。抽取与缺口质量依赖 PDF 文本质量与规则覆盖；真实研究判断必须人工核验。

## 3. 启动

要求：Node.js >=20（开发计划基准为 Node 24）、npm。

```bash
cd 06-MVP
npm install
npm start
```

打开 <http://localhost:3000>。

- 端口：默认 3000；可用 `PORT=3001 npm start` 覆盖。
- 健康检查：`GET http://localhost:3000/api/health`，正常返回 HTTP 200。
- 静态页面：`public/index.html`、`styles.css`、`app.js`。
- 临时文件：`06-MVP/tmp/`（启动时自动创建；不要提交或手工依赖）。

## 4. API

| 方法 | 路径 | 作用 |
| --- | --- | --- |
| POST | `/api/analyze` | multipart 上传 PDF + direction；返回 `{ jobId }` |
| POST | `/api/demo` | `mode=normal\|sparse\|allfail`；服务端生成示例 PDF 并真实解析；返回 `{ jobId }` |
| GET | `/api/jobs/:id` | 状态、阶段、进度、文件状态、失败原因 |
| GET | `/api/jobs/:id/result` | 报告 JSON（overview、gaps、topics、evidence、failures、papers） |
| GET | `/api/health` | 健康检查 |
| POST | `/api/jobs/:id/cancel` | 取消分析；保留已完成部分 |
| POST | `/api/jobs/:id/retry` | 重试失败文件（可带 `{ fileIds: [] }`） |
| DELETE | `/api/jobs/:id` | 删除会话与临时文件 |

### 4.1 示例

健康检查：

```bash
curl -s http://localhost:3000/api/health
```

上传 PDF：

```bash
curl -s -X POST http://localhost:3000/api/analyze \
  -F "files=@paper1.pdf" \
  -F "files=@paper2.pdf" \
  -F "direction=平台经济中的数字劳动"
```

返回：

```json
{ "jobId": "…", "status": "queued", "mode": "upload" }
```

演示模式：

```bash
curl -s -X POST http://localhost:3000/api/demo \
  -H "Content-Type: application/json" \
  -d "{\"mode\":\"normal\"}"
```

`mode`：`normal`（20 篇）、`sparse`（10 篇）、`allfail`（5 个真实失败文件）。

轮询状态：

```bash
curl -s http://localhost:3000/api/jobs/<jobId>
```

获取报告：

```bash
curl -s http://localhost:3000/api/jobs/<jobId>/result
```

取消 / 重试 / 删除：

```bash
curl -s -X POST http://localhost:3000/api/jobs/<jobId>/cancel
curl -s -X POST http://localhost:3000/api/jobs/<jobId>/retry \
  -H "Content-Type: application/json" -d "{}"
curl -s -X DELETE http://localhost:3000/api/jobs/<jobId>
```

### 4.2 状态与阶段

- 任务状态：`queued → processing → completed / partial / failed / cancelled`。
- 阶段：`generating_corpus`（仅演示）→ `validating → parsing → extracting → analyzing → verifying → generating → completed`。
- 文件状态：`pending / parsing / success / failed / skipped`。
- 失败码：`NOT_PDF`、`ENCRYPTED`、`ZERO_BYTE`、`CORRUPT`、`TOO_MANY_PAGES`、`NO_TEXT`、`TOO_LARGE`、`BATCH_TOO_LARGE`、`TOO_MANY_FILES`、`DUPLICATE`、`READ_ERROR`、`EXTRACT_ERROR`。
- `partial`：部分文件失败但仍有可用结果。
- `failed`：全部文件或关键阶段失败；不生成假缺口。
- `cancelled`：用户取消；保留已完成部分。

## 5. 校验与限制

| 规则 | 行为 |
| --- | --- |
| 仅 PDF | 扩展名 + 文件头 `%PDF-` 双重校验；非 PDF / 伪装 PDF 进入失败清单 |
| 单文件 ≤50MB | 超限文件进入失败清单，其余继续 |
| 总大小 ≤200MB | 超出总预算的文件不处理，其余继续 |
| ≤100 文件 | 超出部分标记失败并提示 |
| ≤300 页/篇 | 解析后超页标记失败 |
| 加密 PDF | `pdfjs-dist` 报密码错误 → `ENCRYPTED` |
| 损坏 / 截断 | 解析失败 → `CORRUPT` |
| 扫描件 / 无文本层 | 提取文本过短 → `NO_TEXT`；MVP 不做 OCR |
| 零字节 | `ZERO_BYTE` |
| 重复文件 | 按 SHA-256 hash 去重；跳过并计 1 篇 |
| 文件名 | 清洗路径与控制字符；每个任务独立目录 |

## 6. 分析管线说明

### 6.1 解析与定位

- 自定义 `pagerender` 在每页文本前写入页码标记；解析后拆分为页。
- 若页码标记不可得，位置标「页码未定位」，但仍记录章节 + 段落。
- 标题 / 摘要 / 方法 / 结果 / 讨论 / 结论 / 局限 / 参考文献按标题规则切分。
- 段落按空行切分；无空行时按章节聚合，位置至少含 `section + paragraph`。

### 6.2 单篇抽取

每篇输出：研究问题、理论 / 框架、方法、样本、结论、局限 / 未来方向；缺失标「未提取」。抽取为规则匹配，不生成原文中没有的字段。

### 6.3 缺口与证据

- 候选只来自局限 / 未来方向句（含明确触发词）。
- 按维度与关键词分类到 P0 类型：方法缺口、理论缺口、情境/人群缺口、结论冲突。
- 同类型下按主题或 Jaccard 相似度聚类。
- 每个候选 quote 必须通过：`normalizeForMatch(quote)` 是 `normalizeForMatch(fullText)` 的子串；归一化包括 NFKC、空白折叠、标点移除。未匹配直接丢弃。
- 证据强度：
  - A：≥2 篇、至少 2 篇明确局限；
  - B：≥2 篇支持但明确局限较少；
  - C：单篇明确局限，单独标注。
- 结论冲突会额外从结果 / 讨论句中对配对相反极性证据（若可验证）。
- 排序：强度 → 来源数 → 证据数；Top 5 高亮但其余缺口仍显示。

### 6.4 选题

- 至少 2 条（当不同缺口 ≥2）；主缺口不同。
- 每条含研究问题、价值 / 创新、可行性 5 维（数据可得性、方法可行性、范围/时间、伦理/访问、理论契合）、数据 / 方法、理论框架、待验证标记。
- 可行性评分为启发式，不是实证结论。

## 7. 演示模式

演示数据不是前端假数据：

- `normal`：pdfkit 生成 20 篇英文文本 PDF（平台劳动主题，含明确局限），走同一解析 / 证据校验管线。
- `sparse`：10 篇高度同质、无明确局限的 PDF；期望 0 条缺口，页面显示「证据不足」。
- `allfail`：5 个真实失败文件（损坏、零字节、非 PDF、空白页、截断/损坏），期望全部进入失败清单。

示例语料为程序生成的演示文本，不代表真实文献，也不能作为学术引用来源。

## 8. 隐私与安全

- 本机运行；不调用外部 AI / 网络服务。
- 上传文件保存在 `06-MVP/tmp/jobs/<jobId>/`；结果在内存。
- 会话 TTL 24 小时；支持在「隐私与数据」中立即删除。
- 日志只记录方法、路径、状态码、耗时；不记录 PDF 全文或 quote。
- 文件按任务隔离，不跨任务读取。
- PDF 内容视为不可信输入；不执行 PDF 内脚本，不把文本插入 shell / 模板执行。
- 每 IP 每 10 分钟限 60 次分析 / 演示请求（`RATE_LIMIT_MAX` 可调）。

## 9. 已知限制

- 规则引擎不具备 LLM 的语义理解；真实文献的抽取和缺口质量有限。
- 缺口标题 / 摘要从证据片段与关键词生成，不再硬编码平台劳动主题；仍可能出现 C 级单篇碎片，需要人工判断。
- 只支持文本型 PDF；不做 OCR；扫描件、加密 PDF 会失败。
- 中文 / 混合 PDF 尽力解析，不承诺质量；中文文件名编码已修复（latin1→utf8）。
- 页码依赖解析器；拿不到时标「页码未定位」。
- 研究方向用于排序加权，不删除已验证缺口（避免方向词缺失导致假阴性）。
- 20 篇为 MVP 规模；30–100 篇的分批与统一综合未在本 MVP 实现（P1）。
- 无账号、无数据库、无协作；刷新后可恢复服务端任务，但上传页未提交的本地选择不恢复。
- 无 Word / Zotero 导出；提供复制、打印、Markdown 导出。



## 10. 目录

```text
06-MVP/
├── package.json
├── server.js
├── src/
│   ├── store.js      # 内存任务、TTL、临时目录
│   ├── pdf.js        # PDF 解析、分页、分节、归一化校验
│   ├── extract.js    # 单篇字段抽取
│   ├── gaps.js       # 候选、聚类、验证、强度、排序
│   ├── topics.js     # 选题与可行性 5 维
│   └── demo.js       # 20 / 10 / 5 示例语料
├── public/
│   ├── index.html
│   ├── styles.css
│   └── app.js
├── README.md
└── 开发计划.md
```

## 11. 版本

- 06-MVP 初始实现：v0.1（2026-12-04）。
- 真实 PDF 适配修复：v0.2（2026-12-04）；pdfjs-dist 解析、通用缺口标题/选题、中文触发、噪声过滤、中文文件名。
- 版本对照与回滚路径见项目根 `CHANGELOG.md`；决策记录见 `dialog.md`。
