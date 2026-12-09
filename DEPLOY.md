# 服务器部署

使用同一台服务器（地址在 `deploy/.env.local` 或仓库 secret `SERVER_HOST` 里，不写进仓库），独立站点 `codex-reset.opentunnel.asia`。
Node 22 容器只监听本机，由宝塔 Nginx 提供 HTTPS；不需要安装 npm 依赖或执行前端构建。

## GitHub Actions 自动发布

推送到 `main` 的应用改动自动运行 `.github/workflows/deploy.yml`，也可以在 GitHub Actions 的 **Deploy → Run workflow** 手动触发。只改 `data/` 的归档提交跳过发布。
其他分支不会部署。使用 Node 22，复用 `npm run deploy`：先检查，再打包、上传并切换容器，最后检查公网入口。
此项目没有 npm 依赖或构建步骤，无需执行 `npm ci`。

GitHub 仓库需配置两个 Actions secrets：

- `SSH_PRIVATE_KEY`：本项目专用的部署私钥，对应公钥安装在服务器 `/root/.ssh/authorized_keys`，使用 `restrict` 禁止端口转发和 PTY 等功能。
- `SSH_KNOWN_HOSTS`：通过已认证的 SSH 连接核对的服务器公钥。工作流严格校验主机身份，不在发布时临时信任扫描结果。

工作流仅有仓库读取权限，官方 Actions 固定到提交；凭据写入 runner 临时目录并在结束时删除。
发布串行执行，不中途取消正在切换的任务；服务器文件锁也防止与手动发布重叠。
Actions 只允许打包触发提交的干净工作区。发布默认要求候选版本通过三路采集预检。切流和启用采集定时器后，工作流核对公网发布信息、静态文件、三份 RSS 和三个追踪器的重置及状态接口。若公网验证失败，先检查原因，再按需回滚。

## 手动发布、状态与回滚

```bash
npm run deploy
bash deploy/remote-deploy.sh status
bash deploy/remote-deploy.sh logs
bash deploy/remote-deploy.sh rollback
```

默认使用 `root@$SERVER_HOST`（见上）和 `~/.ssh/sketchive_deploy_ed25519`。
可用 `SERVER_HOST`、`SERVER_USER`、`SSH_PORT`、`SSH_KEY`、`SSH_KNOWN_HOSTS_FILE` 覆盖连接配置，密钥不进入源码或部署包。

发布包含当前工作区的运行文件。`RELEASE.json` 记录基础 Git 提交、是否有未提交修改和每个文件的 SHA-256；
`/__health` 返回发布 ID 和内容指纹，因此未提交的修复也能准确核对，不能只看 Git 提交号。

脚本先运行台账、HTTP、SEO 与发布验证器的回归检查，将运行文件和初始台账复制成独立快照，再上传至 `/root/codex-reset/releases/<发布ID>`。
服务器先确认 systemd 在运行、采集配置有效，再验证文件摘要、构建镜像、迁移台账，并通过 systemd 系统总线启动候选镜像做双源采集预检。
预检通过后，在 blue / green 两个容器槽位间切换，分别绑定 `127.0.0.1:8091` 和 `8092`。候选容器必须有正确的发布 ID，且 Codex 超过 50 条重置、AGY 和 Claude 各超过 10 条重置。三个状态接口均有最新重置后，才切换 `/root/codex-reset/active-proxy.conf` 并平滑加载 Nginx。
已配置 HTTPS 时还会核对 TLS 入口返回的发布 ID，失败恢复旧入口；上一版本保留以供回滚。
切换成功后，从发布机器通过公网核对当前发布和全部静态文件；不要同时进行手动发布和 Actions 发布。

每个容器使用非 root 用户、只读文件系统、192MB 内存上限、自动重启和滚动日志。
发布不会清理其他项目的容器、镜像或数据。

## VPS 每分钟采集

`/root/codex-reset/data` 是运行时台账，属主为 UID/GID `1000:1000`。Web 两个槽位通过 `DATA_DIR=/app/live-data` 只读挂载同一目录，独立采集容器使用可写挂载。切流前逐个追踪器比较宿主机、当前活跃 Web 容器、新镜像的数据，采用覆盖现有历史的较新快照，并保留仍匹配原文的译文。宿主机已有台账损坏时，迁移保留原文件并中止部署，恢复有效备份后可重试。若两份现有历史冲突且没有完整版本，部署也会在切流前报错。备份时请保存整个数据目录和下面的计数器目录。开发环境未设置 `DATA_DIR` 时读写项目的 `data/`。macOS 本地检查使用 Python 3 获取文件锁，Linux 使用 `flock`，部署镜像自带 `flock`。

第一次发布前，由 VPS 管理员核对 `/usr/bin/docker`、`/usr/bin/flock` 可执行，并以 root 创建权限为 `0600` 的 `/etc/codex-reset/ingest.env`。空文件会使用默认上游，仅采集原文。以下为可选配置示例。

```dotenv
# 可省略源地址，默认使用下列地址
INGEST_TIMELINE_URL=https://codex-reset.com/api/timeline
INGEST_AGY_BASE_URL=https://agyresets.com
INGEST_CLAUDE_URL=https://claude-resets.com/api/resets
# 启用中文补译时填写。可以省略，原文仍照常采集
OPENROUTER_API_KEY=REPLACE_ON_VPS
# 可选。空的备用列表表示仅使用首选模型
# OPENROUTER_MODEL=google/gemma-4-31b-it:free
# OPENROUTER_FALLBACK_MODELS=
```

密钥由 systemd 从此文件读取，只传给翻译容器。GitHub 归档补译从 Actions Secret `OPENROUTER_API_KEY` 读取。

配置缺失、属主或权限有误时，发布以状态 `78` 在切流前退出。补好配置后，可以在服务器上用 `bash /root/codex-reset/releases/<发布ID>/deploy/activate.sh deploy <发布ID>` 重试同一发布。

候选预检通过 systemd 读取同一个环境文件，在只读挂载的台账上拉取并校验 Codex、AGY 和 Claude。默认任一路失败都会在启动候选 Web 容器前中止。上游故障时如需紧急发布，可运行 `ALLOW_DEGRADED_INGEST_DEPLOY=1 npm run deploy`，或在手动运行 **Deploy** 时勾选 `allow_degraded_ingest`。该模式允许预检失败，仍要求配置文件、Web 检查、采集定时器启用和公网验证通过。

Web 切流成功后，脚本更新 `current-collector`，同步 runner、service、timer 和 drop-in，重新加载 unit，启用并重启两个 timer，再异步触发原文采集。如果定时器安装失败，修复日志中的问题后重跑上面的同一发布命令。已在当前槽位运行的发布会重新检查采集与 Web 并续跑定时器安装，原槽位和上一版本回滚记录都会保留。

采集定时器每分钟第 0 秒运行，Codex、AGY 与 Claude 并行，各自在校验通过后立即发布原文。失败源沿用最后成功的台账。翻译定时器每分钟第 20 秒尝试补译，同类任务重叠时跳过本次触发。强制中止留下的同名容器会在同类任务下次持锁启动时清理。两个阶段共享数据目录内的 `.write.lock`，只在回写时短暂持锁，进程退出时由内核释放。翻译单轮有 10 分钟预算，每批即时保存，回写前核对原帖。GitHub Ingest 每 12 小时运行，也可手动执行，成功归档的数据只提交到 Git。

已启动的任务沿用原镜像，后续任务从 `current-collector` 读取不可变镜像 ID。回滚 Web 不改采集指针，采集继续推进宿主机台账。若 Web 回滚到尚未支持 `DATA_DIR` 的旧版本，网页暂时显示旧快照。

采集镜像同时保留 `codex-reset:collector-current` 标签和 `codex-reset-collector-keep-<发布ID>` 容器引用。即使采集镜像没有运行中的 Web 容器，`docker image prune -a` 也会保留它。清理容器或执行系统清理时加 `--filter 'label!=codex-reset.collector-pin'`，保留采集镜像的引用。切换采集指针成功后才移除上一任保留容器。

### 验证和排查延迟

```bash
systemctl list-timers 'codex-reset-ingest-*'
systemctl status 'codex-reset-ingest@fetch.service' 'codex-reset-ingest@translate.service'
journalctl -u 'codex-reset-ingest@fetch.service' -u 'codex-reset-ingest@translate.service' -n 100 --no-pager
curl -fsS https://codex-reset.opentunnel.asia/__health
```

- 首次上线或紧急发布后，从公网 `/__health` 核对 `ingest.codex.last_success_at`、`ingest.agy.last_success_at` 和 `ingest.claude.last_success_at`。切流前预检校验三路数据，生产台账在切流后的定时采集中更新。
- `last_success_at` 每次成功检查都会推进，即使没有新帖。按「从未成功」或「超过 5 分钟未成功」告警。如果时间停住，检查 timer、容器启动日志和宿主机磁盘。`ok` 表示 Web 存活，采集故障时已有台账仍能正常查看。
- 如果检查一直失败，核对采集容器到三个上游的 DNS、HTTPS 连通性与状态码。AGY 分页条数须吻合状态 API 中的 `stats.total`（上游提供时）。若上游少了已确认记录，采集会记录错误并保留台账和译文。人工核实为正式撤回后，才在现用采集镜像和数据卷上一次性运行 `node tools/ingest.js --apply --no-ai --only agy --allow-agy-shrink`。
- 如果原文已到、译文仍未到，检查翻译日志的密钥、429 和超时。补译完成后 `data.content_version` 会变化。前台页面每分钟轮询一次状态。若经 CDN 后延迟，核对 HTML 与 API 的缓存规则，并确认 JS 缓存按包含 `?v=` 的完整 URL 区分。

## 计数器的持久化目录

宿主机目录 `/root/codex-reset/state` 挂载为容器的 `/app/state`。`activate.sh` 为容器内的 node 用户准备目录。两个槽位共用其中的 `pleas.json`，按追踪对象与重置周期保存计数。备份此文件即可保留计数。目录不可写时，写入接口返回 `503 storage_unavailable`。

## 首次从零接入

1. DNS 添加 `codex-reset` 记录指向源站（现在是 Cloudflare Tunnel 的 CNAME，见 docs/SEO.md）。
2. 在发布机的项目目录运行 `npm run deploy`。容器通过本机检查并激活后，脚本立即验证公网入口。首次从零接入时，第 3、4 步的证书和 Nginx 站点尚未配置，公网验证失败退出是预期的中间状态，已激活的容器继续运行。记下 `Active:` 行中的发布 ID。
3. 签发 `codex-reset.opentunnel.asia` 的证书，安装到
   `/www/server/panel/vhost/cert/codex-reset.opentunnel.asia/`，文件名为 `fullchain.pem` 和 `privkey.pem`。
4. 将 `deploy/codex-reset.nginx.conf` 安装为 `/www/server/panel/vhost/nginx/codex-reset.conf`。
   先运行 `nginx -t`，成功后执行 `nginx -s reload`。
5. 第 3、4 步完成且公网入口生效后，在发布机的项目目录取回该次发布的 `RELEASE.json`，补跑完整公网验证。下例使用默认 SSH 配置，填写部署时的服务器地址和第 2 步的发布 ID。

   ```bash
   server_host='替换为 deploy/.env.local 中的 SERVER_HOST'
   release_id='替换为第 2 步输出的发布 ID'
   scp -o StrictHostKeyChecking=yes -i ~/.ssh/sketchive_deploy_ed25519 \
     "root@$server_host:/root/codex-reset/releases/$release_id/RELEASE.json" \
     "/tmp/codex-reset-$release_id.json" &&
     env -u INGEST_SINCE PUBLIC_URL=https://codex-reset.opentunnel.asia \
       node tools/verify-deployment.js "/tmp/codex-reset-$release_id.json"
   ```

   验证通过后，核对两个 timer 已启用并运行，且公网 `/__health` 的三路 `last_success_at` 都已推进。

已有公网入口的现网升级仍由 `npm run deploy` 自动完成公网验证。

服务器的 HTTP 80 端口目前会被阿里云备案提示拦截，HTTP-01 证书验证不可用。
使用服务器现有 acme.sh / Let's Encrypt 账户进行 DNS 验证。未配置 DNS API 凭据时，
手动 DNS 验证的证书不能无人值守续期；续期需更新验证 TXT 并运行 acme.sh，不能把现有 cron 视为续期已配置。

2026-10-19 已签发并安装证书，到期时间为 **2027-01-17 09:11:18 UTC**（北京时间 17:11:18）。
建议在 2026 年 12 月办理续期。使用当前手动 DNS 方式时，先在服务器运行以下命令取得本次 TXT 值：

```bash
/root/.acme.sh/acme.sh --renew --server letsencrypt \
  -d codex-reset.opentunnel.asia --ecc \
  --yes-I-know-dns-manual-mode-enough-go-ahead-please
```

按输出更新 `_acme-challenge.codex-reset` 的 TXT，等待权威 DNS 返回新值后再次运行。
不要复用首次签发的 TXT 值。acme.sh 已保存证书安装路径和 Nginx 检查、重载命令；
续期后仍需核对公网实际证书的到期时间。

## 线上核对

```bash
curl -fsS https://codex-reset.opentunnel.asia/__health
for tracker in codex agy claude; do
  curl -fsS "https://codex-reset.opentunnel.asia/api/v1/status?tracker=$tracker"
  curl -fsS "https://codex-reset.opentunnel.asia/api/v1/resets?tracker=$tracker"
done
```

健康检查通过只表示应用进程正常。发布后仍需核对实际页面、接口数据和活动日历内容。

2026-10-19 公网检查通过：HTTPS 证书验证、四个页面路由、feed / timeline / status 接口，以及 29 个静态文件的字节比对。
（以上为历史核查记录。当前双追踪器发布要求见上文。）
首次手动发布 ID 为 `20261019T100446Z-2efac1dbe3ff`，当时包含基于 `d007eb3` 的未提交修复；
不能用该 Git 提交代替那次发布内容。首次接入已实际回滚至 blue 后恢复 green。
后续当前版本以 `/__health` 和 GitHub Actions 运行记录为准。

## 服务器访问加固（2026-10-28）

- **SSH 只接受密钥**：`/etc/ssh/sshd_config.d/99-hardening.conf`（`PasswordAuthentication no`、`PermitRootLogin prohibit-password`、`MaxAuthTries 3`），并在 `sshd_config` 首行加了 `Include /etc/ssh/sshd_config.d/*.conf` 让 drop-in 生效。原配置备份在 `/etc/ssh/sshd_config.bak.*`。
- **fail2ban**：`sshd` jail，10 分钟内失败 5 次封 1 小时。
- 部署用的 `~/.ssh/sketchive_deploy_ed25519` 不受影响；GitHub Actions 走仓库 secrets `SSH_PRIVATE_KEY` / `SSH_KNOWN_HOSTS`。
- 如果哪天密钥丢了：走宝塔面板或阿里云控制台 VNC 进去改配置。

## 源站证书与部署自检

源站装的是 **Cloudflare Origin CA** 证书（私有根），所以 `deploy/activate.sh` 里的回环 TLS 自检要显式信任这个根：

- 根证书位置：`/etc/ssl/certs/cloudflare-origin-ca.pem`
- 自检优先用 `--cacert` 走真实校验；文件不存在时退回 `-k`（公网 TLS 另有 `check-deploy` 校验）
- 没了这个根，部署会在「TLS route verification」这一步失败并回滚（站点不受影响，但新版本发不出去）
