[English](README.en.md)

# regyre

regyre 是一个在本机运行的史书工作区，可建书并记录有来源的基线事件。

## 启动

准备 Go 1.26 或更新版本、Node.js 24 和 Docker Compose。在仓库根目录启动专用数据库并构建界面。

```sh
docker compose up -d --wait
npm --prefix web ci
npm --prefix web run build
```

按 [.env.example](.env.example) 在当前终端设置 `DATABASE_URL`。Go 服务从进程环境读取配置。以下为 PowerShell 示例。

```powershell
$env:DATABASE_URL = 'postgres://regyre:regyre@127.0.0.1:55432/regyre?sslmode=disable'
go run ./cmd/regyre
```

服务启动时自动迁移数据库。单独执行迁移可运行 `go run ./cmd/regyre migrate`。

打开 [本地书架](http://127.0.0.1:8080/)。开发界面时，在另一终端运行 `npm --prefix web run dev`，再打开 [开发页面](http://127.0.0.1:5173/)。

## 阅读与记录

在书架新建史书，然后在正文末尾录入事件。事件可附上日期或版本、资料说明及链接。复制事件链接后，可以直接重开对应的书、分支与事件。术语见 [regyre 术语表](docs/development/GLOSSARY.zh-CN.md)。

从任一可见事件分叉时，填写分支名和假设。子分支继承截至分叉点的前史，父分支与子分支各自续写。可在同一次续写中提交多条事件和因果说明。

在正文选择「关系图」可浏览全书分支。实线连接前驱，虚线标出因果关系。选中事件即可查看正文、来源和因果说明，也可直接分叉或返回正文。

书架按浏览器保存上次阅读位置。「最近续写」链接指向服务端最后一次成功追加的事件。旧书只有一条分支写过事件时，系统取该分支的末尾。无法确定旧记录的提交顺序时，书架提供基线入口。

在正文或关系图的分叉点选择「比较后续」，可以对照原线与子分支，或比较两条子分支。起点之前的事件只显示一次。选择一侧继续阅读，或复制该侧的 Agent 交接指令。

## 连接外部 Agent

在正文或关系图中选择「交给 Agent 续写」，将指令复制给已配置凭据的 Agent。指令以分支末尾为续写起点。如果想改写旧事件之后的历史，先在该事件处分叉。若末尾已变，请先核对新增内容。

本机模式通过 Streamable HTTP 连接 `http://127.0.0.1:8080/mcp`。以下命令将 regyre 添加到 Claude Code。使用其他 MCP 客户端时，填入相同的地址和传输类型。

```sh
claude mcp add --transport http regyre http://127.0.0.1:8080/mcp
```

> 用 regyre 查找《史书名》的「分支名」并读取假设和前史。根据其中的来源写一段推演，将依据与推测分别说明，再从读到的末尾提交事件与因果关系。提交冲突时先重新读取上下文。

客户端返回的阅读链接可直接在浏览器打开。MCP 和书架使用同一个数据库。Go 监听回环地址，本机模式信任同机用户，私人托管模式使用 [可信网关](docs/development/DEPLOYMENT.zh-CN.md)。

接口参数和错误见 [HTTP 与 MCP API](docs/development/API.zh-CN.md)。组件职责和持久化规则见 [架构](docs/development/ARCHITECTURE.zh-CN.md)，验证命令见 [工程准则](AGENTS.md#verify)。

## 停止

在 Go 服务和前端开发终端分别按 Ctrl+C。运行 `docker compose stop` 可停止数据库并保留数据卷。
