# Reset Tracker 抓取与发布

## 正式页面

站点域名为 `https://codex-reset.opentunnel.asia`。中英文各有 3 个追踪器、时间线、关于页、数据状态页、12 篇静态指南、3 篇动态指南，以及按台账月份生成的归档。归档月数随台账增长。

| 内容 | 中文 | English |
| --- | --- | --- |
| OpenAI Codex 全局额度重置公告 | `/` | `/en/` |
| Antigravity 的 Gemini 配额动态 | `/agy` | `/en/agy` |
| Claude Code 配额重置与备用额度 | `/claude` | `/en/claude` |
| Codex 公告截止时间和观测差值、本站采集实录 | `/reset-deadlines` | `/en/reset-deadlines` |
| Codex 公告与观测跨日比较（五个时区） | `/time-zones` | `/en/time-zones` |
| Codex 完整历史时间线（北京时间） | `/timeline` | `/en/timeline` |
| 关于本站（来源、方法、局限） | `/about` | `/en/about` |
| 台账覆盖情况 | `/status` | `/en/status` |
| 只读 API 文档与免费访问说明 | `/guide/reset-api` | `/en/guide/reset-api` |
| 指南文章 | `/guide/<slug>` | `/en/guide/<slug>` |
| 按月重置记录 | `/archive/YYYY-MM` | `/en/archive/YYYY-MM` |

只读 API 文档使用静态指南模板。免费访问范围、状态与历史记录分别可用 `#access`、`#status`、`#resets` 定位。文档页随指南进入两份 sitemap 和 `/llms.txt`，接口本身保留 `/api/` 抓取限制和 JSON 响应的 `noindex`。

两页均链接到 `/openapi.json`。该文件也在 `/llms.txt` 中列出，允许 API 编辑器跨域导入，响应采用 `noindex`，不进站点地图。业务接口沿用原有的跨域限制。

每个页面直接输出可读 HTML、自指 canonical、双向语言链接和分享摘要。追踪器提供 Dataset、RSS 和 JSON。时间线展示完整 Codex 台账，并以 /api/timeline 提供下载。指南与关于页的 FAQ 与正文使用同一份问答。旧预测页（rhythm、vigil、plan）跳转至对应语言的 Codex 首页。没有台账事件的月份返回真实 404。`/guide/` 与 `/en/guide/` 直接跳转到对应语言的额度重置概览，未知指南沿用限额指南入口。

两份 sitemap 是同一组 URL，主入口为 `/sitemap.xml`。追踪器、时间线和动态指南的 lastmod 取依赖台账实质修改与正文编辑的较晚日期。静态页使用各自的编辑日期，归档取当月最新事件北京时间日期与编辑日期的较晚者。迟到的历史订正需要单独核对月份。采集心跳不会刷新正文日期。发版和采集通过同目录重命名更新源站静态副本。

查阅公告时核对原帖、事件类型、时间依据和确认状态。时间线逐条展示记录，首页统计会合并短时间内的多条公告，两个数可能不同。AGY 允许上游的 `celebration` 标签，Claude 维持原有类型限制。部署后核对 `/__health` 的各路成功时间与失败次数，避免只验证网页可打开。双语 `/llms.txt` 指向实时页面，目录本身不证明 AI 已引用。

## Codex 历史数据下载

[中文下载说明](https://codex-reset.opentunnel.asia/timeline#download)与[英文下载说明](https://codex-reset.opentunnel.asia/en/timeline#download)共用一个 [CSV](https://codex-reset.opentunnel.asia/timeline.csv)。它与 JSON 来自同一公开台账，按事件时间升序排列。下载文件只含事件标识、类型、状态、时间、跨日判定和原帖地址，不含推文正文或账户用量。提供免费下载，不代表取得原帖转载许可。

- `event_at_utc` 与 `event_at_beijing` 表示同一时刻。已确认的全局重置优先使用生效时间，其次是观测时间，缺失时取记录时间。其他事件取记录时间。`time_basis` 对应 `effective`、`observed` 或 `recorded`。台账同步时间另列为 `ledger_updated_at_utc`。
- `announced_at_utc`、`effective_at_utc`、`observed_at_utc` 保留各自的时间，缺测留空。已确认全局重置的公告和观测时间都存在时，`cross_day_beijing` 为 1 表示跨日，0 表示同日。空白记录不计入这项统计。
- `source_url` 为记录来源，存在单独的引用原帖时另列 `quote_source_url`。只导出可核对的 X 或 Twitter 帖子固定链接。用 `id` 定位时间线的 `#event-<id>`。同一轮重置可能有多条记录。
- `GET /timeline.csv` 和 `HEAD /timeline.csv` 由现有 Nginx 默认代理转交应用，下载响应标记 `noindex` 和 `no-store`。CSV 和 JSON 都列为时间线 Dataset 的分发格式，站点地图仍只列网页。

## 中英文搜索与引用

- 公开事件由 [最新分类记录](https://codex-reset.opentunnel.asia/timeline#latest) 和 [Latest by type](https://codex-reset.opentunnel.asia/en/timeline#latest) 给出。按台账事件区分已确认重置、已确认备用次数、待确认公告，标明生效、观测或记录时间。点击分类跳到具体原帖记录。Codex RSS 的事件链接指向英文时间线，保留原帖地址作为 GUID。
- 首页和时间线在初始 HTML 中标明最新已确认全局重置的时间依据。首页按合并后的重置统计，时间线按单条记录分别展示重置、备用和待确认公告，保留对应原帖及个人用量页入口。台账同步时间取 `updated_at`，不能当成重置生效时间，也不用于替代站点地图的内容修改时间。
- [公告与观测跨日对照](https://codex-reset.opentunnel.asia/timeline#announcement-gap) 和 [英文对照](https://codex-reset.opentunnel.asia/en/timeline#announcement-gap) 从同一份台账计算。可下载 `/api/timeline`，只保留 `kind=reset`、`state=confirmed` 且同时有 `announced_at`、`observed_at` 的记录，比较两个时间在 Asia/Shanghai 的日期。统计单位是记录，缺少任一时间就跳过，不用 `at`、生效时间或原帖时间补齐。示例链接回具体事件，这一差值不能预测个人恢复时间。
- 12 篇静态指南的可见编辑日期、Article 的 dateModified 和 sitemap 同源。文末列出参考资料，登录入口不当作结构化引用。涉及账号差异时以 [OpenAI 重置规则](https://help.openai.com/en/articles/20001498-how-resets-work-in-codex) 和实际用量页为准。
- 公开 GitHub 仓库的中英文链接带 `utm_source=github`，规范网址、语言链接和站点地图保持干净。搜索引擎提交只用规范网址。定期核实 Google、Bing、百度各站点权限、地图处理和点击，另查真实回答引用。

## 上线后五步检查与推送

数据状态页的 `#codex-coverage` 展示最新确认记录、公告与观测都有时间戳的记录数及被排除的记录数，适合先核对简短摘要。该段与时间线中的日期比较使用同一统计函数。同页下表按追踪器口径合并同一轮重置。核对引用时记录台账同步时间，并区分指定网址测试和无提示搜索。

1. 完成获授权的部署后，用本次打包生成的 RELEASE.json 执行 `node tools/verify-deployment.js /实际路径/RELEASE.json`。确认全部页面返回 200，旧预测入口与未知 guide 返回 301，两份地图一致。
2. 比较不带参数的 `/sitemap.xml` 和 `/sitemap-main.xml`。两份 XML 的网址和日期应相同，响应头应保留源站的五分钟缓存。2026-12-29 已停用主地图单独缓存一天的 Cloudflare Page Rule。若发布机与本地读到的条数不同，检查两条路径的 `CF-Cache-Status`、`Age` 和 `Last-Modified`。加随机参数读到新版本不能证明裸网址已经刷新。
3. 用 `node tools/submit-indexnow.js --dry-run --changed-on 2026-12-24` 预览线上 `/sitemap-main.xml`，将日期换成实际内容更新日。确认筛出的 `lastmod` 和网址后，保留同一日期，把 `--dry-run` 换成 `--submit` 执行一次。无匹配时不会提交。不带日期的默认预览使用本地生成器，不带日期的正式提交会推送整份线上地图。可用 `--sitemap` 指定同一份地图预览和提交。
4. 在 Google Search Console 的网址检查中测试中英文专题与三个追踪器，核对可抓取性和 canonical，申请编入索引并重新提交 sitemap.xml。
5. 在 Bing Webmaster Tools 从 GSC 导入或选择已验证站点，核对 sitemap.xml 的处理状态与发现 URL 数。

### IndexNow 站点验证

首次配置或更换验证文件时，在发布目录执行 `sudo install -D -m 0644 deploy/indexnow.txt /www/wwwroot/codex-reset.opentunnel.asia/indexnow.txt`。确认已应用 `deploy/codex-reset.nginx.conf` 中的精确路径规则，执行 `sudo nginx -t && sudo systemctl reload nginx`。脚本提交前会核对线上公开文件与本地内容。按 [IndexNow 协议](https://www.indexnow.org/documentation)，HTTP 202 表示已收到、验证待处理，收录情况以站长后台为准。

## 运维历史

- 2026-12-24，更换独立的公开验证文件后，按当天实际内容更新日期筛选 56 个网址，IndexNow 返回 HTTP 202。其余 10 个网址保留原日期。
- 同日重新提交 Google 主地图，实时网址测试能读取，约 10:43（北京时间）两份地图报告仍显示无法抓取。首页已收到申请编入索引的回执，时间线申请失败。Bing AI Performance 在 12 月 13 日至 20 日显示引用为 0。后续需分别复查地图读取、时间线索引和 AI 引用。
- 2026-12-12 迁移到腾讯云后，两份地图各有 66 个唯一网址。状态页与历史频率页按三份台账最近实质变更设置日期。Nginx 优先提供静态 XML，文件缺失时交给当前在线容器。部署验证同时检查不带参数的公开地图和带版本号的源站内容。
- 同日 Google Search Console 对主地图的实时网址测试显示抓取成功，两份站点地图均已重新提交。提交回执不等于地图读取成功，需分别复查报告中的上次读取时间、状态和发现数。Bing 之前一次成功处理了每份 58 个网址。两份是相同集合，不能相加。


- 2026-12-11：修复收录停滞。根因：GSC 中两份 sitemap 自 2026-11-04 提交以来一直是「无法抓取」，新版正式页仅有 10 个且在 11 月被抓取后判为「已抓取 - 尚未编入索引」；与此同时旧版 18 个已编入索引的 URL（按月归档、指南、rhythm/status/about 等）全部 301 到首页/时间线，Googlebot 在 12 月反复重抓 `/en/` 而不是发现新页面。修复：恢复 11 篇指南全文与 `/about`，按台账月份把 `/archive/YYYY-MM` 改回真实页面（无事件月份 404），sitemap/llms 纳入全部页面（共 58 条），各页脚互链至时间线、指南与关于页；旧预测页（rhythm/status/vigil/plan）保留跳转。部署后：GSC 重新提交两份 sitemap 并对首页、双语时间线、核心指南、`/about`、AGY、Claude 共 10 页请求编入索引（Googlebot 当日已回抓）；Cloudflare 清除 `/sitemap.xml` 的旧边缘缓存；从 GSC 导入站点到 Bing Webmaster，两份 sitemap 已接收并在处理中，58 条 URL 已通过 URL Submission 提交。注意：IndexNow 接口仍返回 403（key 文件可正常访问、验证侧不通过），Bing 侧已由 sitemap 与 URL 提交覆盖；如需恢复 IndexNow 直推，检查 Cloudflare 安全事件是否拦截了 IndexNow 验证器，或在 Bing Webmaster 的 IndexNow 页重新完成设置。同日第二轮：三个追踪器首页标题对准「今天重置了吗 / usage reset」意图，时间线标题补入「日历 · 北京时间」；新增 `/status` 服务状态页（真实台账覆盖数据）、重置概率页（24h/48h 历史频率，非预测）、AGY 与 Claude 各一篇指南页，sitemap 扩至 66 条。28 天计划已确认不再使用，不恢复。
- 2026-10-28：版本 `20261028T070504Z-76d2c030d865`（提交 `6a7c2b0`）上线，共 44 个服务端渲染 URL。首次向 IndexNow 提交 40 条，获 HTTP 202。
- 2026-11-02：在 GSC 重新提交 `/sitemap.xml`。为缓解跨境回源超时，Cloudflare 对该路径启用一天的边缘缓存；清理旧缓存后实测命中。
- 2026-11-04：v2 切换到随包发布的自持台账，页面从本地读取数据。
- 2026-11-05：nginx 改为静态提供 `/sitemap.xml`，另设 `/sitemap-main.xml` 避开旧缓存，并将新路径提交至 GSC。当日记录为已提交，等待抓取。

### 2026-10-28 抓取故障与隧道切换

原计划用 Cloudflare 代理，执行时发现一个更底层的问题：**这台阿里云主机的 443 端口对 Cloudflare 边缘入站握手失败（错误 525），和 Googlebot 抓不到是同一个原因**——面向境外大厂网段的入站 TLS 被拦截。Cloudflare 的出站方向反而是通的，所以改用 **Cloudflare Tunnel**：

```
访客 / Googlebot → Cloudflare 边缘（全球）→ 隧道（源站主动外连）→ 源站 nginx:443 → Node 应用
```

已完成的操作：

1. 域名 `opentunnel.asia` 的 NS 已从 `dns31/dns32.hichina.com` 改为 `kia.ns.cloudflare.com` / `kipp.ns.cloudflare.com`，Cloudflare 区域状态 **active**。
2. Cloudflare 里补齐 5 条解析记录：`@`、`www`、`baohu`、`sketchive`（DNS only）与 `codex-reset`（**CNAME → 隧道，已代理**）。
3. 源站安装 `cloudflared` 并注册为 systemd 服务（`/usr/local/bin/cloudflared`，服务名 `cloudflared`），隧道 ID `2dcac739-af3b-461f-9fd8-658c9b585842`，隧道入口指向 `https://127.0.0.1:443`（SNI 保持站点域名，走 nginx）。
4. SSL/TLS 模式 **Full (strict)**、Always Use HTTPS、Brotli 全部打开；边缘证书已签发。
5. **Google 已能抓取**：富媒体搜索结果测试「抓取成功，检测到 1 项有效内容（数据集）」。
6. **Search Console 已通过验证**（HTML 文件 + HTML 标记双方法），`sitemap.xml` 已提交，44 个 URL 已再次推给 IndexNow。

### 旧源站运维记录（2026-10-28）

以下路径属于旧阿里云源站。腾讯云 Ubuntu 的 Nginx、证书和迁移步骤见 [DEPLOY.md](../DEPLOY.md)。

- 源站证书已换成 **Cloudflare Origin CA**（2026-10-28 装好，有效期到 **2041-10-24**，15 年）：`/www/server/panel/vhost/cert/codex-reset.opentunnel.asia/{fullchain.pem,privkey.pem}`，原 Let's Encrypt 证书备份在同目录 `backup-le-20261028163007/`，新证书另存一份在 `/root/cf-origin-cert/`。
- 已把该域名从 acme.sh 的续期列表里移除（`acme.sh --remove -d codex-reset.opentunnel.asia --ecc`），避免 2027 年续期失败时覆盖文件。**注意**：`baohu.opentunnel.asia` 仍在 acme.sh 里，且它用的是阿里云 DNS 插件——NS 迁到 Cloudflare 后这个域名的续期会失败，需要另行处理。
- 隧道服务随机器自启；排查命令：`systemctl status cloudflared`、`journalctl -u cloudflared -n 50`。
- 发布流程没变：GitHub Actions / `npm run deploy` 仍然是改 nginx 后面的 blue-green 容器，Cloudflare 与隧道不用动。
- Cloudflare 免费版会缓存静态资源；HTML 是 `DYNAMIC` 不缓存，发布后立刻生效。

应用响应头只作用于经 Node 返回的请求，因此两条公网路径都需要实测。
