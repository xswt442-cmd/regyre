<div align="center">
  <img src="logo/transparent-bg/regyre-logo-256.png" alt="regyre" width="88" height="88">
  <h1>regyre</h1>
  <p><strong>从同一段历史，写出不同的后来。</strong></p>
  <p>记录有据可查的事件，从任意一处提出假设，自己续写或交给 AI Agent 推演。</p>
  <p>
    <a href="README.en.md">English</a> ·
    <a href="https://github.com/xswt442-cmd/regyre/releases/latest">下载</a> ·
    <a href="#快速开始">快速开始</a> ·
    <a href="CHANGELOG.md">更新记录</a>
  </p>
  <p>
    <a href="https://github.com/xswt442-cmd/regyre/actions/workflows/ci.yml"><img alt="CI" src="https://github.com/xswt442-cmd/regyre/actions/workflows/ci.yml/badge.svg?branch=main"></a>
    <a href="https://github.com/xswt442-cmd/regyre/releases"><img alt="最新版本" src="https://img.shields.io/github/v/release/xswt442-cmd/regyre?color=88602e"></a>
    <a href="LICENSE"><img alt="MIT" src="https://img.shields.io/badge/license-MIT-88602e"></a>
  </p>
</div>

## 如果铁路改走北湾？

在虚构的《雾港铁路志》里，铁路通到了旧港。码头扩建，沿河的仓库连成了一条街。

回到 1908 年勘测完成的那一天，另开一条分支，把车站建在北湾。几年后，渡船为了接上末班火车开通了夜班，湾口渐渐有了新街市。

![雾港铁路志的关系图。两条分支共用勘测记录，分别从旧港设站和北湾设站开始。](docs/images/railway.png)

## 功能

- **记录史书**　按顺序写下事件，附上日期、资料说明和来源链接，作为推演的基线。
- **分叉与比较**　从任一事件分叉，写下改变的条件。两条分支共享此前的记录，之后各自发展，可以并排阅读。
- **关系图**　实线表示事件先后，虚线表示因果。点选事件可查看依据和解释，也可以回到正文的同一位置。
- **接力续写**　通过 MCP 让外部 Agent 读取当前分支的假设和前史。换一个会话也能接着写，日常读写无需接入模型。

## 快速开始

[下载发布包](https://github.com/xswt442-cmd/regyre/releases/latest) · Linux amd64（tar.gz）与 Windows amd64（ZIP）。两个包都包含网页界面，只需另备 PostgreSQL。

准备一个专用空库，首次启动时 regyre 会自动建表。下面的命令使用仓库 [Docker Compose](compose.yaml) 的本机连接地址，已有数据库时请替换 `DATABASE_URL`。

<details>
<summary>Linux · 运行下载包</summary>

```sh
tar -xzf regyre-v0.0.1-linux-amd64.tar.gz
cd regyre-v0.0.1-linux-amd64
export DATABASE_URL='postgres://regyre:regyre@127.0.0.1:55432/regyre?sslmode=disable'
./regyre
```

</details>

<details>
<summary>Windows · 运行下载包（PowerShell）</summary>

```powershell
Expand-Archive .\regyre-v0.0.1-windows-amd64.zip -DestinationPath .
Set-Location .\regyre-v0.0.1-windows-amd64
$env:DATABASE_URL = 'postgres://regyre:regyre@127.0.0.1:55432/regyre?sslmode=disable'
.\regyre.exe
```

</details>

<details>
<summary>从源码运行 · Go 1.26+、Node.js 24、Docker Compose</summary>

在仓库根目录启动 PostgreSQL 17 并构建网页界面。

```sh
docker compose up -d --wait
npm --prefix web ci
npm --prefix web run build
```

在当前终端设置环境变量。服务从进程环境读取配置，示例见 [.env.example](.env.example)。

```sh
export DATABASE_URL='postgres://regyre:regyre@127.0.0.1:55432/regyre?sslmode=disable'
go run ./cmd/regyre
```

使用 PowerShell 时，将 `export DATABASE_URL=` 换成 `$env:DATABASE_URL=`。按 Ctrl+C 停止服务，运行 `docker compose stop` 停止数据库并保留数据。

</details>

打开[本地书架](http://127.0.0.1:8080/)，新建一本史书，录入几个事件。选中其中一个，点击「从此事件分叉」，填入假设并续写。回到分叉点，点击「比较后续」即可对照两条分支。

## 连接 MCP Agent

在支持 Streamable HTTP 的客户端中添加 `http://127.0.0.1:8080/mcp`。以 Claude Code 为例：

```sh
claude mcp add --transport http regyre http://127.0.0.1:8080/mcp
```

在正文、关系图或比较页点击「生成交接」，把复制的指令和想推演的问题一起发给 Agent。

> 接着写「铁路改走北湾」这条分支。夜班渡船开通后，旧港的商户会搬去北湾吗？写两个事件，说明它们之间的因果关系，并把阅读链接发给我。

交接从分支末尾继续。要改变更早的事件，请先在那里分叉。本机模式信任同机用户，远程使用请按[私人托管指南](docs/development/DEPLOYMENT.zh-CN.md)配置网关和 Agent 凭据。

## 文档

[术语表](docs/development/GLOSSARY.zh-CN.md) · [HTTP 与 MCP API](docs/development/API.zh-CN.md) · [架构](docs/development/ARCHITECTURE.zh-CN.md) · [托管部署](docs/development/DEPLOYMENT.zh-CN.md) · [贡献指南](.github/CONTRIBUTING.md) · [MIT 许可证](LICENSE)
