# Reset Tracker · Codex、AGY 与 Claude

[中文站](https://codex-reset.opentunnel.asia/?utm_source=github) · [English site](https://codex-reset.opentunnel.asia/en/?utm_source=github) · [订阅 Codex RSS / Subscribe](https://codex-reset.opentunnel.asia/feed.xml)

[免费下载 Codex 重置历史 CSV](https://codex-reset.opentunnel.asia/timeline?utm_source=github#download) · [Download Codex reset history and check the fields](https://codex-reset.opentunnel.asia/en/timeline?utm_source=github#download)

The [live CSV](https://codex-reset.opentunnel.asia/timeline.csv) lists one row per public event. Filter for `kind=reset` and `state=confirmed` to exclude banked grants and pending announcements. Check `time_basis` before quoting the timestamp. Multiple posts can describe the same reset.

CSV 每条公告一行。只比较同时记录公告和观测时间的已确认全局重置时，`cross_day_beijing` 为 1 表示跨日，0 表示同日，空白不参与计算。可用下面的命令复算网页上的比例。

```sh
curl -fsSL https://codex-reset.opentunnel.asia/timeline.csv -o codex-reset-timeline.csv
python3 - <<'PY'
import csv
with open("codex-reset-timeline.csv", encoding="utf-8-sig", newline="") as f:
    pairs = [r["cross_day_beijing"] for r in csv.DictReader(f) if r["cross_day_beijing"] in ("0", "1")]
print(f"Different dates in UTC+8: {pairs.count('1')} of {len(pairs)}" if pairs else "No paired timestamps")
PY
```

想知道 Codex 上次全局重置的时间？在[重置时间线](https://codex-reset.opentunnel.asia/timeline?utm_source=github#latest)核对确认状态和原帖。留意[公告和观测跨日的记录](https://codex-reset.opentunnel.asia/timeline?utm_source=github#announcement-gap)，观测时间可能晚于实际生效时间。查个人恢复时间，请打开 ChatGPT「设置 → 用量」或在 Codex CLI 输入 `/status`。

Check the [last confirmed global Codex reset](https://codex-reset.opentunnel.asia/en/timeline?utm_source=github#latest) against the original post. [Compare announcement and observation dates](https://codex-reset.opentunnel.asia/en/timeline?utm_source=github#announcement-gap) for events with both timestamps. A reset may have taken effect before it was observed. For your own reset time, open Settings → Usage in ChatGPT or run `/status` in Codex CLI.

本站独立运营，与 OpenAI、Anthropic 和 Google 均无隶属关系。Codex 跟踪 [Tibo](https://x.com/thsottiaux) 的公告，Gemini 数据来自 [AGY Resets](https://agyresets.com/) 整理的 Antigravity 团队公告，Claude Code 数据来自 [Claude Resets 公开 API](https://claude-resets.com/api/resets)。

![Codex Reset Tracker showing the latest public event, time zone switch, and history statistics](docs/reset-tracker.png)

*2026-12-29 英文版截图 · Snapshot taken on 29 December 2026. [查看实时记录 / Live timeline](https://codex-reset.opentunnel.asia/en/timeline?utm_source=github)*

## 本地运行

需要 Node.js 18 或更高版本，无需安装依赖或构建前端。

```sh
node server.js --port 4173
```

打开 <http://localhost:4173/>。可用 `PORT` 指定端口，`STATE_DIR` 指定计数器目录（默认 `./state`），`DATA_DIR` 指定持续更新的台账目录（默认 `./data`）。

| 追踪对象 | 简体中文 | English | RSS |
| --- | --- | --- | --- |
| Codex | `/` | `/en/` | `/feed.xml` |
| Claude Code | `/claude` | `/en/claude` | `/claude/feed.xml` |
| Antigravity / Gemini | `/agy` | `/en/agy` | `/agy/feed.xml` |

切换语言时保留当前追踪对象。每页依次显示最近重置、可选预告、三项统计、按所选时区划分的日期热图和公告列表。按月归档（`/archive/YYYY-MM`）、指南文章（`/guide/<slug>`）、数据状态页（`/status`）与关于页（`/about`）均由服务端渲染。旧的预测类页面（rhythm、vigil、plan）会跳转到对应语言的 Codex 首页。

## 数据如何到达页面

1. **采集**。独立命令 `tools/ingest.js` 获取公开数据，校验来源和时间后写入 JSON。Codex 使用 `ledger.json` 和 `meta.json`，Claude 使用 `claude-ledger.json`，AGY 使用 `agy-ledger.json`。首次使用运行时目录时，服务会从项目的 `data/` 补入缺失的初始台账。
2. **统计**。`lib/trackers.js` 读取本地台账。Codex 只统计已确认的重置，合并不足六小时的同一波公告，预告和备用额度单列。首页、间隔和热图使用生效或确认观察时间，公告本身保留原帖发布时间。平均数、中位数使用相邻重置的实际间隔，最长等待还计入尚未结束的本轮等待。日期热图默认按访客设备的本地时区统计，切换到美国太平洋时间会重算每天的次数。
3. **呈现**。`server.js` 和 `seo/render.js` 直接返回包含统计、历史记录和搜索元数据的完整 HTML。两种语言共用 `public/css/style.css` 和 `public/js/app.js`。浏览器脚本负责主题、时区、列表展开、计数和通知。启用通知后，页面在前台每分钟检查一次本地 API。关闭标签页后不会推送。
4. **持久化**。`lib/pleas.js` 将各自的计数按追踪对象和最近重置分开，以临时文件和重命名更新 `$STATE_DIR/pleas.json`。新重置后的首个 24 小时，按钮显示“谢谢重置”。

运行中的站点不访问第三方接口。头像、字体和图标都随项目提供，原帖链接由读者自行打开。

## 离线采集

采集脚本使用 Node.js 22，和 GitHub Actions 保持一致。

```sh
node tools/ingest.js                            # 预览三个来源的变更
node tools/ingest.js --apply                    # 写入三套台账
node tools/ingest.js --only claude --no-ai       # 预览 Claude 数据
node tools/ingest.js --only agy --apply          # 仅同步 AGY
node tools/ingest.js --only codex --source x    # 预览 X 主页备用来源
```

Claude 从 `GET https://claude-resets.com/api/resets` 的 `providers.claude.events` 读取公告。已核实的重置含备用重置，额度调整不计入统计，待核实公告显示在观察卡。可通过 `INGEST_CLAUDE_URL` 覆盖采集地址。

三个服务独立采集、校验和发布。AGY 读取上游状态及所有分页的重置记录。可用 `--agy-base-url` 指定 API 所在站点，Codex 使用 `--timeline-url` 或 `--profile`。每次检查都会更新各自的采集健康记录，台账无内容变化时默认每 48 小时刷新 `updated_at`。间隔由 `--heartbeat-hours` 控制，`--force-touch` 可立即刷新。没有 `--apply` 不写文件。

### 采集时翻译公告和提取时间

本地采集从项目根目录的 `.env.local` 读取 `OPENROUTER_API_KEY`。GitHub 定时采集从仓库的同名 Actions Secret 读取。密钥只供采集脚本使用。

采集脚本分批把公开公告、备注和原帖发布时间发给 OpenRouter 的 `google/gemma-4-31b-it:free`。一次请求同时生成页面所需的译文和 `mentioned_times`。网页按当前语言显示内容，读者可以展开译文核对原文。读取页面、切换语言或时区均使用已保存的数据。

首选模型限流时，待处理记录会交给同平台的免费备用模型。采集请求把输入、输出和每次请求的最高价格都设为零。可用 `OPENROUTER_FALLBACK_MODELS` 覆盖默认备用列表（用逗号分隔），设为空字符串可以只用首选模型。

例如，Tibo 在洛杉矶 11 月 30 日晚发帖说 “tomorrow around 4pm PST”。中文译文保留「明天下午 4 点左右（PST）」。时间记录另存 UTC 时刻 `2026-12-02T00:00:00.000Z`，上海设备会在正文下方单列「本地时间 12月2日上午8点左右」。手动切到美国太平洋时间时，这一行显示「美国太平洋时间 12月1日下午4点左右」。英文页使用 AM/PM。原文没有给出可确定的时间时，页面只显示文字。

```sh
node tools/ingest.js --ai-only --apply                  # 只补译现有台账，跳过上游采集
node tools/ingest.js --ai-only --only agy --retranslate --apply  # 重新翻译全部 AGY 记录
node tools/ingest.js --no-ai --apply                    # 只同步原文，跳过 AI
```

已有完整结果会复用。普通 `--apply` 先发布原文，再尝试补译。VPS 定时任务分别执行 `--no-ai --apply` 与 `--ai-only --apply`。缺少的译文留待下次补齐。`--ai-only --apply` 会保留成功项，有未完成项时以非零状态退出。去掉 `--apply` 可以预览结果，预览仍会调用模型。

VPS 每分钟采集一次并更新运行时目录。GitHub Actions 的 Ingest 每 12 小时归档一次，也可手动触发。归档更新跳过应用部署。`tools/ingest.sh` 是会提交和推送的归档脚本。只想更新本地台账时，请直接运行上述 Node 命令。

## HTTP 接口

[只读 API 文档](https://codex-reset.opentunnel.asia/guide/reset-api?utm_source=github) · [Read-only API reference](https://codex-reset.opentunnel.asia/en/guide/reset-api?utm_source=github)

将 [OpenAPI 3.0.3 定义](https://codex-reset.opentunnel.asia/openapi.json) 导入 API 客户端即可查看请求参数和响应示例。仅定义文件允许跨域读取。

Import the [OpenAPI definition](public/openapi.json) into an API client to inspect the operations and response examples. For browser apps, call the data endpoints from your own backend.

`GET /api/v1/status` 与 `GET /api/v1/resets` 持续免费开放，无需账号、密钥或银行卡。请按需调用，避免密集轮询。两个接口只提供公开事件，无法读取个人额度。

Both endpoints offer ongoing free access with no trial period, account, API key or credit card. See the [access policy](https://codex-reset.opentunnel.asia/en/guide/reset-api?utm_source=github#access) for usage limits and terms.

```sh
curl -fsS --max-time 10 'https://codex-reset.opentunnel.asia/api/v1/status'
```

只读接口支持 GET 和 HEAD。`tracker` 可取 `codex`、`agy` 或 `claude`，查询时省略默认为 `codex`，非法值返回 400。

| 请求 | 返回内容 |
| --- | --- |
| `GET /api/v1/status?tracker=agy` | `data` 包含最新重置、统计、预告、观察状态和 `content_version`。Codex `latest_reset.reset_at` 是重置时间，`posted_at` 是原帖时间 |
| `GET /api/v1/resets?tracker=codex` | `data` 是从新到旧的公告数组。加 `&include_banked=1` 可列出 Codex 备用额度事件 |
| `GET /api/reset-requests?tracker=agy` | 当前的 `tracker`、`epoch`、`mode`、`count`、`writable` |
| `POST /api/reset-requests` | 同源 JSON，例如 `{"tracker":"agy","n":1}`。每次最多加 20，返回最新计数 |
| `GET /api/timeline` | 兼容接口，返回原始 Codex 事件时间线 |
| `GET /api/health`、`GET /__health` | 三套数据摘要及独立采集健康记录。后者另含运行时间和发布标识 |

另提供 `/robots.txt`、`/sitemap.xml`、`/llms.txt`。未知页面返回真正的 404 并禁止索引。

## 验证与发布

```sh
npm run check          # JS 语法、运行时外部请求检查、统计、存储与离线采集用例
npm run check:server   # 本地 HTTP 接口、计数写入、错误及重定向
npm run check:seo      # 中英文页面的 SSR、搜索元数据及站点地图
npm run check:deploy   # 在本机模拟成功发布及错误的发布包
```

本地测试允许 AGY 台账为空。生产切换要求 Codex 超过 50 条、AGY 和 Claude 各超过 10 条重置，三套状态接口均须返回最新重置。首次发布前请先采集并打包数据。部署流程见 [DEPLOY.md](DEPLOY.md)。
