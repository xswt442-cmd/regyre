# regyre 架构

[English](ARCHITECTURE.en.md)

regyre 是单维护者的史书工作区。浏览器负责阅读、维护和关系图，外部 Agent 通过 MCP 读取上下文并提交续写。Go 应用层统一执行领域规则，SQLite 或 PostgreSQL 保存持久状态。

## 运行形态

本地模式是默认形态。一个无 CGO 的 Go 二进制内嵌 React 构建产物，未设置 `DATABASE_URL` 时在用户配置目录创建 SQLite 文件，默认监听 `127.0.0.1:8080`。本地模式不依赖 Docker、PostgreSQL 或模型提供商。

桌面客户端位于独立子模块 `desktop/`，复用 `internal/localapp` 在进程内启动本地 loopback HTTP/MCP 服务，用 MyGo 与系统 WebView 直接加载 `http://127.0.0.1:<port>/`，并提供系统托盘常驻与原生设置小窗（配置保存在 `desktop.json`）。根 `go.mod` 与无头 `cmd/regyre` 不引入任何 GUI 依赖。

本地模式也可以使用 `deploy/selfhost/compose.yaml` 启动应用和 PostgreSQL。该模板仍以本地写入权限运行，只把应用发布到宿主机回环地址，PostgreSQL 仅在 Compose 网络内可见。

托管模式使用 Cloudflare Worker 提供静态页面、维护者会话门禁、MCP 机器身份校验和回源代理。Go 服务位于私有网络，只监听回环地址并连接 PostgreSQL。匿名访客可读取公开史书，维护者登录后可读取和修改全部史书。

```mermaid
flowchart LR
    Browser["React 阅读器"]
    Agent["外部 MCP 客户端"]
    Worker["Cloudflare Worker"]
    App["Go 应用（HTTP 与 MCP）"]
    SQLite[("SQLite")]
    Postgres[("PostgreSQL")]

    Browser -->|本地模式| App
    Agent -->|本地模式| App
    Browser -->|托管页面| Worker
    Agent -->|托管 MCP| Worker
    Worker -->|已认证 API| App
    App -->|本地默认| SQLite
    App -->|托管或显式配置| Postgres
```

## 组件职责

| 组件 | 职责 |
| --- | --- |
| `cmd/regyre` | 解析启动参数和环境变量，选择存储后端，执行迁移，装配 HTTP 与 MCP 服务。 |
| `internal/localapp` | 封装本地 SQLite 打开与迁移、HTTP/MCP 服务装配、端口自动回退与固定端口冲突判定、以及优雅停机，供 CLI 与桌面端共用。 |
| `desktop` | 独立 Go 子模块，提供 MyGo WebView 桌面壳、单实例锁、系统托盘、原生设置小窗与外链/导出适配。 |
| `internal/app` | 执行史书、分支、事件、可见性、修订、归档、分页、并发和幂等规则。 |
| `internal/store/sqlite` | 使用纯 Go 驱动实现 SQLite 事务和迁移。 |
| `internal/store/postgres` | 使用 PostgreSQL 实现同一存储接口和迁移。 |
| `internal/httpapi` | 提供 JSON API、本地静态资源、托管网关校验、维护者会话和就绪检查。 |
| `internal/mcpapi` | 注册 MCP 工具，转换错误并生成阅读链接。 |
| `web` | 提供书架、正文、关系图、比较页、维护表单和外观设置。 |
| `deploy/worker` | 托管模式下提供静态资源，校验 Access 机器身份，代理 API 和 MCP。 |
| `deploy/selfhost` | 提供本地应用与 PostgreSQL 的多阶段镜像和 Compose 模板。 |

HTTP 与 MCP 共用同一个 `app.Service`。追加、分叉、修订、删除、导入、可见性和冲突规则由应用层执行，适配层只负责协议转换。

## 数据模型

史书包含标题、介绍、稳定 ID、可见性、全书修订版本和基线分支 ID。可见性取值为 `private` 或 `public`，新建和导入的史书默认私密。

分支保存所属史书、名称、当前末尾、基线标记、父分支、分叉事件和假设。事件保存首次写入分支、前驱、标题、正文、展示时间、来源和类型。显式因果边保存源事件、目标事件和解释。追加操作记录保存分支内操作 ID、原始载荷和首次结果。

分支谱系使用 `parentBranchId` 和 `forkEventId`。事件顺序使用 `predecessorId`。显式因果关系独立于前驱顺序，关系图分别展示这两类边。

## 分支与阅读

子分支在父分支事件 B 分叉后，以 B 作为初始末尾。子分支继承从根到 B 的正文，父分支在 B 之后写入的事件不进入子分支。

正文读取沿末尾前驱回溯到根，再按根到末尾返回。上下文读取可以固定到 `snapshotHeadId`，并通过 `nextAfterEventId` 分页；当 `snapshotHeadId` 与当前分支末尾一致时跳过额外可见集合扫描，并按页批量读取事件、来源和因果边。快照之外的末尾和事件不能用于续写。

`activeHypotheses` 按分支创建顺序列出分叉点位于当前快照内的假设。分叉点不在快照中时，相应假设不生效。

## 修订与并发

全书修订版本从 1 开始。修改史书、分支或事件以及删除分支会推进修订版本，追加和分叉不推进该版本。变更版本 `changeVersion` 在每次写入（含追加与分叉）时均会推进，防止过期整书删除误删刚追加的内容。

修改共享事件会影响所有包含该事件的可见历史，存储层沿前驱方向用前向 `UNION ALL` 查询计算受影响分支集合。首次修订返回受影响分支，写入前要求调用方确认完全相同的分支集合。范围变化时重新确认。

追加事务锁定史书和分支，比较预期修订版本与末尾，写入事件、来源、因果边、新末尾和操作结果。相同操作 ID 和相同载荷返回首次结果，相同操作 ID 搭配不同载荷返回冲突。

SQLite 启用 WAL、外键、5 秒 `busy_timeout` 和即时写事务。PostgreSQL 使用行锁。两种后端执行同一应用层校验并返回同类领域错误。

## 访问与可见性

本地模式信任同机用户，所有 API 和 MCP 工具拥有完整读写权限。服务仍校验回环 Host 和请求 Origin。

托管模式由 Worker 校验 `/mcp` 的 Access 机器凭据，并为回源请求设置受信网关头。Go 再次校验回源 Host、网关密钥和客户端类型。

匿名浏览器只能列出和读取 `public` 史书。私密史书、缺失史书和私密深链都返回相同的未找到响应。匿名写请求、导出、导入和维护操作由服务端拒绝。

维护者通过 `/api/session` 使用单组邮箱和密码登录。登录成功后获得 30 天有效期的 `__Host-regyre` Cookie。会话令牌绑定维护者邮箱、密码和网关密钥，任一配置变化都会使旧会话失效。

MCP 只接受通过机器身份校验的 Agent。`update_book` 不提供 `visibility` 字段，公开与撤回只能由维护者界面通过 HTTP 修订完成。所有导入都会创建私密史书，维护者须在导入后单独确认公开。

## 前端与外观

本地 Go 服务提供 `/`、正文、关系图和比较页，并为这些路径返回内嵌 `index.html`。托管模式由 Worker 提供同一组静态页面，并在史书深链请求时先检查该书对当前访问者是否可见。

前端从 `/api/session` 确定当前模式与写权限。公开史书的匿名阅读保留正文、关系图、比较和外观设置，服务端拒绝任何写入尝试。

外观由配色、字体、画面氛围和动效反馈四个独立轴组成。选择保存在当前浏览器的 `localStorage`，首屏同步脚本在 React 加载前写入根元素 class 和 `theme-color`。`prefers-reduced-motion` 会覆盖动效设置。

## 归档与双存储

JSON 导出使用 `regyre.book.v1`，包含史书、按拓扑排序的分支和事件以及显式因果边。导入先校验版本、引用、分支末尾、前驱和因果拓扑，再在单一事务中重新分配全部 ID。失败时整本回滚。

Markdown 导出按书信息、基线事件、子分支、显式因果和资料来源生成可读归档。

SQLite 适合本地单二进制。PostgreSQL 用于托管模式和需要外部数据库的部署。迁移随应用启动执行，`regyre migrate` 可在不启动监听的情况下单独执行迁移。仓库同时通过 Go 双存储测试、前端 Vitest 单元测试和 Playwright 端到端测试验证行为一致。

## 当前限制

当前版本面向单个维护者、单个 Go 服务实例和外部 Agent。托管模式必须使用 PostgreSQL，匿名访问只有史书级公开只读权限，没有团队、多用户或按分支授权。

本地容器模板通过 `--container` 校验本地模式、`DATABASE_URL` 和固定端口，再把进程监听地址改为容器内的 `0.0.0.0`。Compose 仍只把应用发布到 `127.0.0.1:${REGYRE_PORT:-8080}`，数据库不发布宿主机端口。该模板不提供 Cloudflare Worker、维护者会话或 Access 机器身份，不能替代托管部署。

## 相关文档

- [HTTP 与 MCP API](API.zh-CN.md)
- [部署](DEPLOYMENT.zh-CN.md)
- [术语表](GLOSSARY.zh-CN.md)
- [使用说明](../../README.md)
