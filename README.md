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

## 停止

在 Go 服务和前端开发终端分别按 Ctrl+C。运行 `docker compose stop` 可停止数据库并保留数据卷。
