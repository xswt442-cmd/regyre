# regyre 部署

[English](DEPLOYMENT.en.md)

regyre 提供本地单二进制、桌面客户端和私有托管三种运行形态。它们共用同一套 Go 领域服务，区别在存储后端、桌面外壳、静态资源来源和访问边界。

## 本地单二进制

本地模式是默认配置。运行 `regyre` 或 `regyre.exe` 即可启动，默认使用 SQLite 并监听 `127.0.0.1:8080`。

```sh
./regyre
```

首次启动会创建数据库目录、执行迁移并校验 SQLite 完整性。默认数据库位于用户配置目录下的 `regyre/regyre.db`。以下选项可以改变位置和启动行为。

```sh
./regyre --db ./data/regyre.db --addr 127.0.0.1:8080 --open
```

| 配置 | 作用 |
| --- | --- |
| `--db <path>` | 指定 SQLite 文件，优先级高于环境变量。 |
| `REGYRE_SQLITE_PATH` | 指定默认 SQLite 文件位置。 |
| `--addr <loopback:port>` | 覆盖 `REGYRE_ADDR`。只接受回环 IP 和数字端口。 |
| `REGYRE_ADDR` | 默认 `127.0.0.1:8080`。 |
| `--open` 或 `REGYRE_OPEN=true` | 启动后在本地模式打开默认浏览器。 |
| `REGYRE_WEB_DIR` | 使用外部 Web 构建目录替代内嵌资源，适合前端开发。 |

本地二进制内嵌 Web 产物。构建时先执行 `npm --prefix web run build`，再用 `CGO_ENABLED=0` 构建 Go 程序。启动日志会列出监听地址、MCP 地址和数据库位置。

`regyre migrate` 执行迁移后退出。正常启动也会在监听前执行同一组迁移。托管模式下运行 `regyre migrate` 只需提供 `REGYRE_MODE=hosted` 和 `DATABASE_URL`，无需 HTTP 监听或维护者认证变量。

## 桌面客户端

桌面客户端使用独立子模块 `desktop/` 构建，不依赖 CGO，启动后复用默认 SQLite 路径和本地 loopback HTTP/MCP 服务：

- Windows：`regyre-desktop-v0.0.4-windows-amd64.exe` 直接双击启动，无控制台窗口。
- Linux：`regyre-desktop-v0.0.4-linux-amd64.AppImage` 授予执行权限后运行，需系统提供 GTK 4.14+ 与 WebKitGTK 6.0（Ubuntu/Debian `libwebkitgtk-6.0-4`、Fedora `webkitgtk6.0`、Arch `webkitgtk-6.0`）。

客户端支持 `--version` 输出版本号并退出。配置文件位于用户配置目录的 `regyre/desktop.json`（与默认 `regyre.db` 同目录）：

| 字段 | 默认值 | 说明 |
| --- | --- | --- |
| `port` | `8080` | 目标监听端口（1–65535）。 |
| `portMode` | `"auto"` | `"auto"` 遇占用自动回退空闲端口；`"fixed"` 遇占用弹窗提示。 |
| `sqlitePath` | `""` | 空值表示使用默认路径，也可指定自定义 `.db` 文件。 |
| `closeBehavior` | `"minimize_to_tray"` | `"minimize_to_tray"` 关窗隐藏并保持 `/mcp` 在线；`"quit"` 关窗直接退出。 |

## 本地容器

`deploy/selfhost/compose.yaml` 启动应用与 PostgreSQL 17。镜像在 Node 和 Go 构建阶段生成内嵌前端的无 CGO 二进制，打包系统 CA 根证书（`/etc/ssl/certs/ca-certificates.crt`）以支持 TLS PostgreSQL 连接，并以非 root 用户运行。Compose 默认启用只读根文件系统（`read_only: true`）、`cap_drop: [ALL]`、`no-new-privileges:true` 及内置 `regyre healthcheck` 健康检查。应用通过 Compose 网络连接 PostgreSQL，数据库不发布宿主机端口。

```sh
docker compose -f deploy/selfhost/compose.yaml up --build -d
curl http://127.0.0.1:8080/readyz
```

启动后打开 `http://127.0.0.1:8080/`。应用只发布到宿主机回环地址，局域网不能直接连接。需要改用其他端口时设置 `REGYRE_PORT`，容器内监听和宿主机发布端口会保持一致。

镜像入口使用 `regyre --container`。该参数要求本地模式、`DATABASE_URL` 和固定端口，并把容器内监听地址设为 `0.0.0.0`，使 Compose 端口映射可以到达应用。宿主机绑定仍由 Compose 固定为 `127.0.0.1`。该模板属于本地部署，不包含托管 Worker、维护者会话或 Access 机器身份。

PostgreSQL 数据保存在 Compose 卷中。停止并重新创建应用容器不会删除该卷。查看状态和日志使用 `docker compose -f deploy/selfhost/compose.yaml ps` 与 `docker compose -f deploy/selfhost/compose.yaml logs app`。

## 本地 PostgreSQL

本地模式也可以通过 `DATABASE_URL` 使用 PostgreSQL。仓库根目录的 `compose.yaml` 只启动开发用 PostgreSQL 17，并把数据库端口发布到 `127.0.0.1:55432`。

```sh
docker compose up -d --wait
export DATABASE_URL='postgres://regyre:regyre@127.0.0.1:55432/regyre?sslmode=disable'
./regyre
```

这个 Compose 文件不启动 regyre 应用，也不用于托管部署。

## 托管拓扑

托管模式由公开 Worker、私有 Go 服务和私有 PostgreSQL 组成。Worker 提供前端资源并校验浏览器与 Agent 身份。Go 服务只接受 Worker 回源请求，不能直接暴露到公网。

```mermaid
flowchart LR
    Browser["浏览器"]
    Agent["MCP Agent"]
    Worker["Cloudflare Worker"]
    Go["Go 服务"]
    DB[("PostgreSQL")]

    Browser --> Worker
    Agent --> Worker
    Worker -->|受信回源头| Go
    Go --> DB
```

托管模式要求 `DATABASE_URL`。未配置 PostgreSQL 时，`REGYRE_MODE=hosted` 会拒绝启动。

## Go 配置

| 环境变量 | 托管模式取值 |
| --- | --- |
| `REGYRE_MODE` | `hosted` |
| `DATABASE_URL` | 私有 PostgreSQL 连接地址 |
| `REGYRE_ADDR` | 回环 IP 和端口，例如 `127.0.0.1:8080` |
| `REGYRE_PUBLIC_ORIGIN` | 浏览器使用的公开 HTTPS 来源，不含路径、查询、片段或凭据 |
| `REGYRE_ORIGIN_HOST` | Worker 转发请求时使用的独立 DNS 主机名，不含端口或路径 |
| `REGYRE_GATEWAY_SECRET` | 32 字节随机值的 64 字符小写十六进制表示 |
| `REGYRE_OWNER_EMAIL` | 唯一维护者邮箱 |
| `REGYRE_OWNER_PASSWORD` | 至少 20 个字符的随机密码 |

`REGYRE_PUBLIC_ORIGIN` 与 `REGYRE_ORIGIN_HOST` 必须使用不同主机名。网关密钥由 `openssl rand -hex 32` 一类安全随机源生成，并同时配置到 Worker 和 Go。

Go 不读取 `.env` 文件。服务管理器必须在启动进程前注入环境变量。[regyre.env.example](../../deploy/selfhost/regyre.env.example) 提供托管回源模板。

## Worker 配置

Worker 的构建命令和产物说明见 [Worker README](../../deploy/worker/README.md)。

| 绑定 | 取值 |
| --- | --- |
| `ACCESS_TEAM_DOMAIN` | Cloudflare Access 团队 HTTPS 域名 |
| `MACHINE_AUD` | 保护 `/mcp` 的 Access 应用 AUD，64 字符小写十六进制 |
| `CANONICAL_ORIGIN` | 浏览器公开 HTTPS 来源，与 `REGYRE_PUBLIC_ORIGIN` 相同 |
| `ORIGIN_BASE_URL` | 回源 HTTPS 来源，主机名与 `REGYRE_ORIGIN_HOST` 相同 |
| `VERSION` | Worker 构建的不可变版本标识 |
| `ORIGIN_ACCESS_CLIENT_ID` | 访问独立源站的 Access 服务令牌 Client ID |
| `ORIGIN_ACCESS_CLIENT_SECRET` | 对应服务令牌 Secret |
| `GATEWAY_SECRET` | 与 `REGYRE_GATEWAY_SECRET` 相同的 64 字符小写十六进制值 |

公开 `/mcp` 使用每个 Agent 独立的 Access 服务令牌。Worker 访问 Go 源站使用另一组服务令牌。浏览器、Agent 和回源凭据分别管理。

## 网关契约

| 公开路径 | Worker 行为 | 转发到 Go 的客户端类型 |
| --- | --- | --- |
| `/`、`/books/{book}`、关系图、比较页和静态资源 | 提供静态页面。史书深链先检查可见性。 | 页面不经过业务代理 |
| `/api/session` | 允许登录请求和现有会话检查 | `owner` |
| 其他 `/api/*` 读取 | 转发。Go 区分维护者会话与匿名公开只读。 | `owner` |
| `/api/*` 写入、删除和导出 | 写入与导出要求维护者会话 | `owner` |
| `/mcp` | 校验 Access 机器身份 | `agent` |
| `/readyz` | 要求维护者会话 | `owner` |

Worker 删除客户端提供的 `X-Regyre-Gateway-Secret` 和 `X-Regyre-Client`，再使用自身受限配置写入这两个头。Go 校验回环源站 Host、网关密钥和客户端类型。浏览器写请求还必须带公开 Origin。

Worker 只向 Go 转发会话 Cookie `__Host-regyre`，并保留 MCP 协议头和流式请求所需字段。动态响应与 HTML 页面设置 `Cache-Control: no-store`；带内容哈希的 `/assets/*` 静态资源返回 `public, max-age=31536000, immutable`。Worker 默认下发 `Strict-Transport-Security: max-age=31536000; includeSubDomains`，启用前需确保主域及全部子域均已配置有效 HTTPS。

## 会话与可见性

匿名浏览器访问首页和公开史书时不会遇到登录墙。无公开史书时，首页显示“暂无公开史书”的空书架状态。私密史书深链返回 `404`。

维护者点击“维护者登录”，向 `/api/session` 提交邮箱和密码。成功后得到 30 天有效期的安全 Cookie。登录后可见全部史书并恢复写入、修订、删除、导入、导出和交接功能。

修改 `REGYRE_OWNER_EMAIL`、`REGYRE_OWNER_PASSWORD` 或 `REGYRE_GATEWAY_SECRET` 后重启 Go，或通过有效会话调用 `DELETE /api/session` 轮换 `epoch`，旧会话均会失效。轮换单个 Agent 时只替换它在 Access 中的机器凭据。轮换回源密钥时同步更新 Worker 与 Go。

建议在 Cloudflare WAF 中为 `POST /api/session` 配置边缘限流规则，与源站内置的单 IP 限流（IPv6 按 `/64` 前缀聚合）和全局滑动窗口退避配合使用。

史书导入始终以 `private` 落库。维护者须在导入成功后单独打开“维护史书”并确认公开。MCP 工具不能代替这一步。

## 运维检查

本地和托管服务都提供 `GET /readyz`。数据库可用时返回 `{"ready":true}`，检查失败时返回 `503` 和 `{"ready":false}`。托管模式下，Worker 的 `/readyz` 要求有效维护者会话；Go 源站的 `/readyz` 仅校验受信网关头（`Host`、`X-Regyre-Gateway-Secret` 和 `X-Regyre-Client`）。容器健康检查直接执行 `regyre healthcheck`。

SQLite 在每次迁移后执行外键和完整性检查。停止应用后备份数据库文件及其同目录中的 WAL 文件即可保留完整状态。PostgreSQL 使用常规数据库备份与恢复流程。

数据库迁移在服务启动时自动执行。部署新版本前应备份数据库，并在独立空库上验证迁移和恢复。

## 相关文档

- [架构](ARCHITECTURE.zh-CN.md)
- [HTTP 与 MCP API](API.zh-CN.md)
- [术语表](GLOSSARY.zh-CN.md)
- [使用说明](../../README.md)
