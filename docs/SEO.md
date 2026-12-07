## 二、抓取问题已解决（2026-10-28 15:40 完成）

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

### 运维注意（重要）

- 源站证书已换成 **Cloudflare Origin CA**（2026-10-28 装好，有效期到 **2041-10-24**，15 年）：`/www/server/panel/vhost/cert/codex-reset.opentunnel.asia/{fullchain.pem,privkey.pem}`，原 Let's Encrypt 证书备份在同目录 `backup-le-20261028163007/`，新证书另存一份在 `/root/cf-origin-cert/`。
- 已把该域名从 acme.sh 的续期列表里移除（`acme.sh --remove -d codex-reset.opentunnel.asia --ecc`），避免 2027 年续期失败时覆盖文件。**注意**：`baohu.opentunnel.asia` 仍在 acme.sh 里，且它用的是阿里云 DNS 插件——NS 迁到 Cloudflare 后这个域名的续期会失败，需要另行处理。
- 隧道服务随机器自启；排查命令：`systemctl status cloudflared`、`journalctl -u cloudflared -n 50`。
- 发布流程没变：GitHub Actions / `npm run deploy` 仍然是改 nginx 后面的 blue-green 容器，Cloudflare 与隧道不用动。
- Cloudflare 免费版会缓存静态资源；HTML 是 `DYNAMIC` 不缓存，发布后立刻生效。

## 三、原计划的 Cloudflare 步骤（留档）

下面这段是最初的接入方案，实际执行时因为上述入站问题改用隧道，步骤留作参考。


推荐 **Cloudflare 免费版**（不换服务器、不动代码）：

1. 注册 Cloudflare，添加站点 `opentunnel.asia`。
2. 到阿里云/万网把域名的 NS 改成 Cloudflare 给的两条 nameserver。
3. Cloudflare DNS 里保留 `codex-reset` 记录指向源站，**代理开关打开（橙色云朵）**。
4. SSL/TLS 模式选 **Full (strict)**（服务器上已有 Let's Encrypt 证书，可直接用）。
5. 打开 `Always Use HTTPS`。

做完以后 Google 看到的是 Cloudflare 的 IP，80 端口由 Cloudflare 边缘处理，备案拦截与抓取不可达的问题一起消失。附带收益：海外访问更快、抗打、证书自动续期。

替代方案：把源站搬到境外（Vercel / Cloudflare Pages / 一台海外 VPS），域名直接解析过去。纯静态托管对这个项目完全够用。

## 四、这次已经做完并上线的改动

线上版本：`20261028T070504Z-76d2c030d865`（commit `6a7c2b0`）。站点结构从「4 个视图 + 空 HTML 壳」变成「44 个服务端渲染的可抓取 URL」。

### 1. 抓取面（之前完全没有）

- 每条路由由服务端输出各自的 `<title>`、`<meta description>`、`canonical`、`hreflang`（zh-Hans / en / x-default）、Open Graph、Twitter 卡片、JSON-LD。
- **首屏正文写进 HTML**：最近一次已确认重置、24/48 小时概率、最近动态、重置记录表、服务状态。不执行 JS 也能读到内容；JS 启动后在原位置接管交互。
- `robots.txt`、`sitemap.xml`（44 个 URL，带 hreflang 与 lastmod）、`llms.txt`。
- 未知路径返回真正的 **404**（之前全部 200 的空壳软 404）；`/index.html`、`/en`、尾斜杠统一 301；`/api/*` 加 `noindex`。
- 结构化数据：`WebSite`、`WebPage`、`Dataset`（开放的重置数据）、`FAQPage`、`Article`、`BreadcrumbList`、`ItemList`。

### 2. 新页面（承接长尾查询）

| 路径 | 目标查询 |
| --- | --- |
| `/plan` | codex 28 天计划 / 28 天更新计划 / 重置日历（Day 1–28 逐日表，数据驱动） |
| `/archive`、`/archive/YYYY-MM` | codex 重置记录 + 月份长尾（按月归档，11 个月 × 中英） |
| `/timeline` | codex 重置记录 / 重置历史 / 北京时间（标题与表头按北京时间定位） |
| `/guide/codex-reset` | codex 重置是什么 / 三类重置的区别 |
| `/guide/codex-5-hour-limit` | codex 5 小时限额 / 额度多久恢复 |
| `/guide/codex-banked-reset` | 备用额度 / banked reset 怎么用、会不会过期 |
| `/en/...` 全套 | 英文侧薄 SERP：`codex usage reset` 等 |

### 3. 其它

- 首页与每个页面底部都有说明区 / 相关阅读，形成内链。
- `og-image.png`（1200×630）社交分享图。
- Search Console 的 HTML 文件与 meta 标记已就位（`google877d75e2becea3b2.html`、`<meta name="google-site-verification">`）。
- IndexNow 密钥文件 `d0142614b0db5dbd2b9d80ebd6972879.txt`，40 个 URL 已提交（202 已接受）。
- 测试：`npm run check:seo` 覆盖 18 条路由、结构化数据、404、重定向；发布验证器改为校验渲染结果。

## 五、接下来要做的事

1. **Search Console**：`https://search.google.com/search-console/` 添加资源 `https://codex-reset.opentunnel.asia/`，两个验证文件已在站点上，直接点「验证」即可通过；然后「站点地图」提交 `sitemap.xml`；再用「网址检查」对首页和 `/plan` 请求编入索引。
2. **Bing Webmaster Tools**：`https://www.bing.com/webmasters` 导入站点，提交 sitemap（IndexNow 已经在推，Bing 首页比 Google 容易进，3–8 周可见）。
3. **外链**：新域名 + 零外链是第二个硬伤。优先做三条：把 GitHub 仓库设为 public 并在 README 首行放站点链接；在 linux.do / V2EX 的相关帖子里自然出现；在 X 上发一条带链接的帖子（这个站的目标用户就在 X）。

## 六、关键词预期（基于 2026-10-28 的 Google 前 10 实测）

**能打的（Cloudflare 接好后 3–6 个月有把握）**

- `codex 28天 更新计划` / `codex 28天 日历` —— 全网没人以 D1–D28 为标题建页，概念独占
- `codex 重置 北京时间` / `codex 什么时候重置 中国时间` —— 本站默认 UTC+8，天然优势
- `codex 重置日历` / `codex 重置记录` / `codex 重置概率` —— 前 10 里有多个无名小站，空缺真实
- `codex usage reset`（英文）—— 实测 SERP 只有 3 条结果，英文侧最薄的口子

**打不动的（别浪费预算）**

- `codex 重置`、`codex 额度重置`、`codex 今天会重置吗`、`codex 重置预测`、`codex reset tracker`：第 1 位是 help.openai.com，2–3 位被 codex-reset.com、opentherank.com、divin.cc 占住，且同类克隆站已有 20+ 个。

**结论**：主词 6 个月内基本无望，长尾可以打。真正的第一步不是内容，是让 Google 能抓到站点。

## 七、运维提醒

- **HTTPS 证书 2027-01-17 到期**，且当前是手动 DNS 验证，不能自动续期。证书一掉，排名会归零。接 Cloudflare 后建议直接切到 Cloudflare 的证书，或给 acme.sh 配 DNS API 自动续期。
- 数据来自 `codex-reset.com` 的公开接口，逐字照抄它原来的标题/描述会被判重复内容——本次已全部改为原创标题与文案。

## 八、GEO（生成式引擎优化）与每日监控

### 已做的技术面（2026-10-28 16:00 上线）

| 项目 | 状态 |
| --- | --- |
| AI 爬虫实测可达 | GPTBot / OAI-SearchBot / ChatGPT-User / ClaudeBot / PerplexityBot / Google-Extended / Bytespider 全部 200 |
| Cloudflare AI 防护 | 全部关闭（`ai_bots_protection: disabled`），不拦 AI 抓取 |
| robots.txt | 显式放行 20 个 agent，声明 llms.txt |
| llms.txt | 4,000+ 字符：带时间戳的当前状态、可直接引用的问答、引用口径与格式、页面与接口索引 |
| 快速回答块 | 首页与 /timeline 服务端渲染一句带时间戳的结论，供答案引擎直接摘取 |
| /about | 中英双语：数据来源、重置判定口径、更新频率、已知限制 + `Organization` / `AboutPage` / `sameAs` |
| JSON-LD | 全站补 `Organization` 节点，首页为 Dataset + FAQPage + Organization + WebPage |

### 性能修复（同一天）

隧道默认走 QUIC（UDP），国内出口对该协议不友好，首字节一度到 12 秒。已改为：

- cloudflared 强制 `--protocol http2 --edge-ip-version 4`（systemd override）
- Cloudflare Cache Rule：只有**无扩展名的页面路径**缓存 60 秒，静态资源仍按源站 no-cache 走回源，避免部署后拿到旧文件

HTML 的 `_cv`（页面更新）和 `_verify_release`（发布验活）查询参数使用 `no-store` 响应。Cloudflare 的 HTML 缓存键需保留查询参数，或对含这两个参数的请求设置绕过缓存。页面的 canonical 继续指向原路径。

改完实测（check-host 全球节点）：美国 **0.54s**、西班牙 0.78s、塞尔维亚 0.85s、俄罗斯 0.26s、印度 2.08s。源站直连仍是 0.16s，但国内访客需要跨境到 Cloudflare 边缘，这是换取 Google 可抓取的代价。

### 每日监控

已设置每天 10:00（北京时间）的例行检查，内容：

1. 服务器日志：请求量与 5xx、真实 AI 爬虫命中、真实 Googlebot 命中、可疑爬虫 IP、隧道健康
2. Google：`site:` 收录数、5 个目标词是否出现及位次、Search Console 索引数与站点地图状态
3. AI 引擎：Perplexity / Google AI 概览是否引用本站（ChatGPT 未登录则跳过）

### 外链与引用源

发布稿见 [外链与GEO发布.md](外链与GEO发布.md)：X（中英）、linux.do、Reddit、V2EX，以及发布顺序和禁忌。

## 2026-11-02 · sitemap「无法抓取」修复记录

**现象**：GSC 站点地图状态连续 6 天「无法抓取」，上次读取停在 10-30；服务器日志里几乎没有真实 Googlebot 抓 sitemap 的记录。

**排查结论**：

| 检查项 | 结果 |
|---|---|
| sitemap 内容 | 200 / application/xml / 27KB / 58 条 URL / XML 合法 |
| 源站直连（nginx → docker，本机） | **TTFB 0.03s**，完全正常 |
| 公网经 Cloudflare | TTFB 在 1.1s / 8.5s / 15.9s 之间抖动，**出现过 20s 超时** |
| Cloudflare 对 Googlebot UA | 200，无挑战、无 cf-mitigated |
| cloudflared 隧道 | 3 天 81 条 `context canceled` / `Failed to proxy` |

**根因**：源站在中国大陆（阿里云），Cloudflare Tunnel 跨境回源不稳定；Google 从境外抓 sitemap 时遇到长尾延迟/超时，且 sitemap 抓取失败后的重试周期很长，于是长期卡在「无法抓取」。

**修复**（2026-11-02 10:xx）：

1. GSC 里重新提交 `/sitemap.xml`（「上次读取时间」立刻更新到 11-02，证明 Google 确实在抓、只是失败）。
2. Cloudflare 加 Page Rule：`*codex-reset.opentunnel.asia/sitemap.xml*` → **Cache Everything + Edge Cache TTL 1 天**，让 Google 从边缘节点取，不再跨境回源。
3. 清理该 URL 缓存，验证 `cf-cache-status` 从 `DYNAMIC` → `MISS` → **`HIT`**。
4. 重启 cloudflared 清理历史异常连接。

**后续观察**：24-48 小时后看 GSC 站点地图是否转为「成功」；若仍失败，下一步把 sitemap 静态托管到 Cloudflare（R2/Pages）彻底脱离中国源站。

> 注：Page Rule id `18e38991316b474a414bd519868ad7fb`，zone `opentunnel.asia`。边缘 TTL 1 天意味着 sitemap 的 lastmod 更新最多延迟一天，可接受。

## 2026-11-04 · v2 自持化改版（去第三方接口 + 28 天计划结束后的重新布局）

**动因**：① 整站数据来自 `codex-reset.com/api/*`，对方接口一抖，页面与 `check:seo` 一起失败（2026-11-04 本地复现：上游不可达 → 快照为空 → SEO 检查直接 assert 失败）；② 28 天计划（Day 1–28）已于 2026-11-01 结束，首页的「活动与重置日历」不再有信息量。

**改动**：

| 项 | 之前 | 之后 |
|---|---|---|
| 数据 | 代理上游 4 个接口，每 2 分钟轮询 | 仓库内 `data/ledger.json` + `data/posts.json`，发布时随包，运行时零外部请求 |
| 预测 | 上游算好的 `forecast` | `lib/model.js` 自算：Weibull 更新过程 + 经验生存率混合、种子固定的自助区间、walk-forward 回测 |
| 动态 / 服务状态 | 上游 feed / OpenAI Status | 移除；`/status` 改为「数据状态」（覆盖、缺口、自检、模型参数与回测） |
| 首页 | 概览 + 28 天日历 + 动态 | 结论台（概率/区间/等待对比/高频窗口）+ 节奏摘要 + 最近记录 + 方法 |
| 新页面 | — | `/rhythm`（间隔分布、周×小时热力图、高发窗口、按月、方法） |
| `/plan` | 进行中的 Day 1–28 日历 | **已结束的复盘页**，URL 保留，title/H1/lead 全部改为过去时 |
| `/vigil` | 读上游 `pray` | 本站后端写 `STATE_DIR/vigil.json`，新增「加入这面墙」表单 |

**SEO 处理**：

- 保留全部已收录 URL（含 `/plan`、`/archive/*`、`/guide/*`、`/en/*`），不做 301 搬迁；`/plan` 用「复盘/已结束」承接原有「28 天计划」长尾。
- 新增 `/rhythm`、`/en/rhythm`，进 sitemap、llms.txt、首页与页脚内链；title/description 按「codex 重置节奏 / 重置时间规律 / reset rhythm」重新写。
- 首页 title 保持「Codex 今天会重置吗」主词，description 改为自持台账口径，避免与克隆站重复内容。
- 结构化数据：`Dataset` 的 `distribution.contentUrl` 指向自建 `/api/timeline`；首页 FAQ 改为「怎么判断这次重置和我有关 / 概率怎么算 / 28 天计划结束了吗」。
- `check:seo` 增加：每路由不得出现 `codex-reset.com` / `status.openai.com` / 「上游数据」；`/rhythm` 必须有 168 个热力格；`/plan` 必须含「已结束」；`/status` 不得再出现「OpenAI Status / 服务状态」。

**给搜索引擎的提醒**：`/plan` 的标题从「完整日历」变成「复盘」，内容类型变化较大，改版后建议在 GSC 对 `/`、`/rhythm`、`/plan` 各请求一次编入索引，并观察 2–4 周「28 天计划」相关查询的点击变化。

## 2026-11-05 · sitemap 彻底修复记录（根因：边缘缓存 + 源站超时）

**现象**：GSC sitemap 连续 4 天「无法抓取」，已发现网页 0；`site:` 收录为 0。

**排查结果**：
| 检查 | 结果 |
|---|---|
| sitemap 是否合法 | ✅ 200 / application-xml / 60 个 url / XML 可解析 |
| robots.txt | ✅ 已有 `Sitemap:` 声明，未拦 sitemap |
| Googlebot 能否抓 | ✅ 抓过，200（gzip 后 1.3KB，正常） |
| 源站响应 | ❌ 经 CF 回源 1.1–20s，曾出现 20s 超时 → 判定失败 |
| 边缘缓存 | ⚠️ 缓存回的是旧动态版本，且真实 Googlebot 抓取未落到源站日志 |

**修复动作**：
1. 源站 nginx 新增 `location = /sitemap.xml` 直出静态文件（不再动态生成）
   - 静态文件：`/www/wwwroot/codex-reset.opentunnel.asia/sitemap.xml`（24,483 B）
   - 源站直连 **0.015s**（原 1–20s）
2. 另建**不在缓存规则内**的新路径 `/sitemap-main.xml`（CF `cf-cache-status: DYNAMIC`，1.0s），避免旧缓存干扰
3. GSC 提交 `/sitemap-main.xml`（已成功提交，等待 Google 抓取）
4. 配置备份：`codex-reset.conf.bak.<ts>`

**待办**：
- 观察 GSC 状态是否转「成功」（Google 定期处理，通常数小时至 1 天）
- robots.txt 的 `Sitemap:` 行仍指向 `/sitemap.xml`（由容器提供，未改）；如需可改指 `/sitemap-main.xml`
- Cloudflare 登录失效，Page Rule 未改；`/sitemap.xml` 的缓存规则仍在，但已是静态文件无影响
- 教训：sitemap 这类给爬虫的端点，**不要依赖动态生成 + 边缘缓存**，静态直出最稳
