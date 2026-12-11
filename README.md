[English](README.en.md)

# regyre

regyre 是一个在本机运行的史书工作区。书架从 PostgreSQL 读取史书。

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

## 停止

在 Go 服务和前端开发终端分别按 Ctrl+C。运行 `docker compose stop` 可停止数据库并保留数据卷。
