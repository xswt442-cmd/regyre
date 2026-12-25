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

## 如果 1991 年任天堂没有悔约？

1991 年 6 月 1 日，索尼在芝加哥 CES 公开了与任天堂联合开发的 Play Station 原型机。第二天，任天堂当众宣布终止合作并改签飞利浦；被激怒的索尼拍板自己造主机，三年后推出了初代 PlayStation。

回到 6 月 1 日那场发布会另开分支，假设双方没有公开决裂而是重谈分成联手发售。SFC 光驱如期上市，索尼留在音效与硬件供货赛道，之后的主机市场也走上另一条路。

![1991 CES 任天堂与索尼的关系图。两条分支共用“索尼公布联合主机”节点，分别走向索尼单干推出初代 PS 与按原协议联手发售。](docs/images/ces-1991.png)

## 功能

- **记录与修订史书**　按顺序写下事件，附上日期、资料说明和来源链接，作为推演的基线；支持安全修订书、分支、事件与删除无依赖分支。
- **分叉与比较**　从任一事件分叉，写下改变的条件。两条分支共享此前的记录，之后各自发展，可以并排阅读。
- **关系图与外观**　实线表示事件先后，虚线表示因果。点选事件可聚焦关联链与解释，支持 4 套配色、3 种字体、3 档画面氛围与 3 档动效反馈。
- **接力续写与导入导出**　通过 MCP 让外部 Agent 读取当前分支的假设和前史，日常读写无需接入模型；支持单书无损 JSON 导入/导出与 Markdown 导出，托管模式支持按书切换公开只读浏览。

## 快速开始

[下载发布程序](https://github.com/xswt442-cmd/regyre/releases/latest) · 提供 Linux amd64 与 Windows amd64 的零依赖单二进制和桌面客户端，内嵌网页界面与 SQLite，下载即可启动。

<details>
<summary>桌面客户端 · Windows 与 Linux（托盘常驻 + 原生设置）</summary>

Windows 下载 `regyre-desktop-v0.0.4-windows-amd64.exe` 后可直接双击启动，无控制台窗口。Linux 下载 `regyre-desktop-v0.0.4-linux-amd64.AppImage` 后授予执行权限并运行（需系统提供 GTK 4.14+ 与 WebKitGTK 6.0）：

```sh
chmod +x ./regyre-desktop-v0.0.4-linux-amd64.AppImage
./regyre-desktop-v0.0.4-linux-amd64.AppImage
```

关闭主窗口默认最小化到系统托盘并保持 `/mcp` 在线；可通过托盘菜单复制 MCP 地址、在浏览器中打开，或在原生设置小窗调整端口策略、SQLite 路径和关窗行为。

</details>

<details>
<summary>Linux · 直接运行单二进制（零配置 SQLite）</summary>

```sh
chmod +x ./regyre-v0.0.4-linux-amd64
./regyre-v0.0.4-linux-amd64 --open
```

</details>

<details>
<summary>Windows · 直接运行单二进制（PowerShell）</summary>

```powershell
.\regyre-v0.0.4-windows-amd64.exe --open
```

</details>

<details>
<summary>Docker 自托管 · 应用 + PostgreSQL 17</summary>

在仓库根目录启动本地容器栈（应用发布在宿主机 `127.0.0.1:8080`，PostgreSQL 仅在 Compose 网络内访问）：

```sh
docker compose -f deploy/selfhost/compose.yaml up --build -d
```

</details>

<details>
<summary>从源码运行 · Go 1.27+、Node.js 24</summary>

先构建前端静态资源（供 Go 内嵌），再启动本地服务（默认使用嵌入式 SQLite）：

```sh
npm --prefix web ci
npm --prefix web run build
go run ./cmd/regyre --open
```

如需连接开发用 PostgreSQL 17，可先启动仓库根目录 [Docker Compose](compose.yaml) 并设置 `DATABASE_URL`：

```sh
docker compose up -d --wait
export DATABASE_URL='postgres://regyre:regyre@127.0.0.1:55432/regyre?sslmode=disable'
go run ./cmd/regyre
```

使用 PowerShell 时，将 `export DATABASE_URL=` 换成 `$env:DATABASE_URL=`。按 Ctrl+C 停止服务，运行 `docker compose stop` 停止数据库并保留数据。更多参数见[部署文档](docs/development/DEPLOYMENT.zh-CN.md)。

</details>

打开[本地书架](http://127.0.0.1:8080/)，新建一本史书，录入几个事件。选中其中一个，点击「从此事件分叉」，填入假设并续写。回到分叉点，点击「比较后续」即可对照两条分支。

## 连接 MCP Agent

在支持 Streamable HTTP 的客户端中添加 `http://127.0.0.1:8080/mcp`。以 Claude Code 为例：

```sh
claude mcp add --transport http regyre http://127.0.0.1:8080/mcp
```

在正文或比较页点击「生成交接」（关系图页在工具栏点击「交给 Agent 续写」），把复制的指令和想推演的问题一起发给 Agent。

> 接着写「按原协议联手发售」这条分支。SFC 光驱在 1992 年上市后，第三方厂商还愿意投入大容量光盘游戏吗？世嘉在次世代主机竞争里会怎么应对？写两个事件，说明它们之间的因果关系，并把阅读链接发给我。

交接从分支末尾继续。要改变更早的事件，请先在那里分叉。本机模式信任同机用户，远程使用请按[私人托管指南](docs/development/DEPLOYMENT.zh-CN.md)配置网关和 Agent 凭据。

## 文档

[术语表](docs/development/GLOSSARY.zh-CN.md) · [HTTP 与 MCP API](docs/development/API.zh-CN.md) · [架构](docs/development/ARCHITECTURE.zh-CN.md) · [托管部署](docs/development/DEPLOYMENT.zh-CN.md) · [贡献指南](.github/CONTRIBUTING.md) · [MIT 许可证](LICENSE)
