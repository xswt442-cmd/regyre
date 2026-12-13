# regyre 架构

[English](ARCHITECTURE.en.md)

regyre 是单用户史书工作区，可本机运行，也可部署在私有托管环境。浏览器读取和写入正文，外部 Agent 通过 MCP 接力，Go 服务统一执行领域规则，PostgreSQL 保存持久状态。启动和使用步骤见 [README](../../README.md)。

## 范围

当前实现提供书架、基线事件、命名分支、显式因果关系、正文阅读、全书关系图和 Streamable HTTP MCP。读取、写入和分叉由同一个 Go 应用服务处理。

应用不需要模型提供商即可启动、打开史书或读取历史。外部 Agent 负责生成续写，应用只校验并保存它提交的事件与关系。

## 组件

```mermaid
flowchart LR
    Browser["React 阅读器与关系图"]
    Agent["外部 MCP 客户端"]
    Worker["托管 Worker（认证与静态资源）"]
    App["Go 应用服务（HTTP 与 MCP）"]

    Browser -->|本机模式| App
    Agent -->|本机模式| App
    Browser -->|托管页面与 API| Worker
    Agent -->|托管 MCP| Worker
    Worker -->|已认证请求| App
    App --> DB[("PostgreSQL")]
```

| 组件 | 职责 |
| --- | --- |
| `cmd/regyre` | 读取环境配置、执行迁移、监听回环地址并装配 HTTP 与 MCP 处理程序。 |
| `internal/app` | 实现书、分支、事件、因果、分页、事务、幂等和可见性规则。 |
| `internal/httpapi` | 提供 JSON HTTP API、静态前端、Host 与 Origin 校验及健康检查。 |
| `internal/mcpapi` | 注册 MCP 工具、转换应用错误并生成绝对阅读链接。 |
| `internal/postgres` | 保存迁移文件，并在服务启动时通过 Goose 应用迁移。 |
| `web` | 使用 React 和 TypeScript 提供书架、正文与关系图。 |
| `deploy/worker` | 托管模式提供静态资源、维护者会话门禁、MCP 机器身份校验和回源代理。 |

## 请求路径

本机模式由 Go 直接提供前端和 `/api/`、`/mcp`。托管模式由 Worker 提供前端资源，校验浏览器会话或 MCP 机器身份，再把 `/api/` 和 `/mcp` 转发到私有网络中的 Go。HTTP 和 MCP 都调用同一个 `app.Service`。

HTTP API 与 MCP 不复制领域规则。分叉可见性、预期末尾、批量原子性、因果来源和幂等重放都由应用层判定。

## 数据模型

| 对象 | 持久字段与关系 |
| --- | --- |
| 史书 | `id`、标题、介绍、更新时间、`baselineBranchId`。 |
| 分支 | `id`、所属书、名称、当前末尾、基线标记、父分支、分叉事件和假设。 |
| 事件 | `id`、首次写入分支、前驱、标题、正文、展示时间、来源和类型。 |
| 因果关系 | 源事件、目标事件和解释。 |
| 续写操作 | 分支内操作 ID、原始请求、最后事件和批量响应。 |

分支谱系通过 `parentBranchId` 与 `forkEventId` 表示。事件顺序由 `predecessorId` 确定。因果关系保存在 `causal_edges` 表中。

事件的 `branchId` 表示首次写入事件的分支。阅读另一分支时，共享祖先仍保留原写入分支和原事件类型。

## 分支与因果

从父分支事件 B 分叉后，子分支末尾初始为 B。子分支继承从根到 B 的正文，父分支之后写入的事件不进入子分支。

因果来源可以是预期末尾下可见的事件，也可以是同一批中更早的事件。目标必须是本批新事件。应用拒绝跨书来源、兄弟分支独有来源、自环、反向依赖和重复因果。

前驱边表示阅读顺序，因果边表示有解释的影响关系。全书关系图分别返回这两类边，并按稳定事件 ID 去重事件。

## 事务与幂等

续写在一个事务内锁定分支行、比较预期末尾、写入全部事件与来源、写入因果边、推进末尾并记录操作结果。任一步失败都会回滚整批写入。

`operationId` 在单个分支内标识一次续写。相同操作 ID 与相同请求载荷的重试返回首次保存的结果。相同操作 ID 搭配不同载荷返回冲突。

两个客户端从同一末尾提交不同操作时，事务锁使一个操作成功，另一个操作收到当前末尾。调用方应重新读取上下文后决定续写或分叉。

## 读取与分页

正文读取在可重复读事务中完成。应用从当前末尾沿前驱回溯到根，再按根到末尾返回事件，并在同一快照中读取相关因果边。

上下文读取默认固定到当前分支末尾。请求指定 `snapshotHeadId` 时，该事件必须属于当前分支的可见历史。分页从根向末尾推进，`afterEventId` 必须属于同一快照。

上下文每页默认 50 个事件，最大 200 个。存在下一页时，`nextAfterEventId` 给出下一页游标。返回的分支末尾和继承链末端固定到快照，避免 Agent 向未读到的实时末尾续写。

## ID 与阅读链接

书、分支和事件使用 PostgreSQL UUID。API 返回的 ID 持久稳定，正文、关系图和 MCP 使用同一组 ID。

正文链接使用 `/books/{book}?branch={branch}&event={event}`。关系图链接使用 `/books/{book}/graph?branch={branch}&event={event}`。`branch` 和 `event` 是查询参数，允许直接定位共享祖先。

MCP 返回绝对链接。本机模式使用实际监听地址，托管模式使用配置的公开 HTTPS 地址。书和分叉结果包含 `readerUrl`，批量续写还包含按事件 ID 索引的 `eventUrls`。

## 访问边界

服务绑定回环 IP。本机模式仅接受 `localhost` 或回环 IP 的 Host。托管模式校验网关身份、内部客户端类型、回源 Host 和浏览器 Origin。配置和转发规则见 [私人托管](DEPLOYMENT.zh-CN.md)。

本机模式信任同机用户。托管模式由 Go 校验维护者账密和浏览器会话。可信网关校验 Agent 的机器身份。

归档导入和 MCP 请求体上限为 64 MiB，其他 JSON API 请求体上限为 1 MiB。HTTP API 和 MCP 工具调用使用 5 秒应用超时。来源 URL 只接受 http 或 https。

## MCP 会话

MCP 使用 Streamable HTTP 和 JSON 响应。服务端会话是临时的，会话超时为 15 分钟。客户端断开后，新会话需要重新发现工具。

书、分支、事件和续写结果保存在 PostgreSQL。临时会话丢失不影响持久 ID、阅读链接或后续读取。

## 当前限制

当前版本面向单个维护者及其 Agent，使用单个 Go 服务实例。数据库迁移在服务启动时自动执行。

## 相关文档

- [HTTP 与 MCP API](API.zh-CN.md)
- [术语表](GLOSSARY.zh-CN.md)
- [使用说明](../../README.md)
