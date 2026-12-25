# regyre 发布手册

## 准备候选版本

在 `dev` 维护 Web 和 Worker 的 `package.json` 及对应锁文件、[MCP 服务实现](../../internal/mcpapi/server.go) 与 [桌面入口](../../desktop/main.go) 中的版本号。将 [CHANGELOG](../../CHANGELOG.md) 中的实际变化归入唯一的版本章节，日期使用发布日，简体中文在前、英文在后。检查两种语言的内容和顺序，并按 [工程指南](../../AGENTS.md#verify) 执行验证。

以下命令以 Bash 为例，打包与烟测仅依赖 Go 和 Node.js：

```sh
tag=v0.0.4
node scripts/release.mjs "$tag"
node scripts/package.mjs linux windows
node scripts/release.mjs "$tag" --assets dist
(cd dist && sha256sum -c SHA256SUMS)
```

分别在 Linux 和 Windows 上从空目录启动对应单二进制执行烟测（默认使用嵌入式 SQLite，零外部数据库依赖）：

```sh
node scripts/smoke.mjs dist/regyre-"$tag"-linux-amd64
```

烟测会复制单个可执行文件到独立临时目录，清除 `DATABASE_URL` 与 `REGYRE_*` 环境变量后启动，核对 `/readyz`、内嵌网页与静态资源、建书、追加、修订、分叉、删除、JSON/Markdown 导入导出、MCP 接力及重启持久化。核对发布正文预览中的版本、语言、文件名和下载路径。

## 合并和发布

### 复核 PR

复核拟公开的历史和文件，推送 `dev`，从 `dev` 向 `main` 提交 PR。核对 PR 头提交与 [CI](../../.github/workflows/ci.yml) 运行记录，确认文档、双库集成测试及多平台单二进制打包烟测均成功。按仓库规则合并，保留 `dev`。

### 标记合并结果

执行 `git fetch origin --tags`，核对合并 SHA 与 `origin/main`，确认这个 SHA 的 main push CI 全部成功。检查 `git ls-remote origin refs/tags/<tag>`、`gh release list` 和 Actions 的已有运行。版本尚未使用时，由维护者在已认证终端执行 `git tag <tag> <合并SHA>` 和 `git push origin refs/tags/<tag>`。

### 核对发布工作流

[发布工作流](../../.github/workflows/release.yml) 从精确 Tag 验证版本和 CI，复用[候选打包任务](../../.github/workflows/packages.yml)。发布作业生成校验文件和双语正文，上传草稿并重新下载，逐文件比对成功后发布正式版。只有发布作业需要写入权限。

### 验收正式下载

匿名访问仓库和 Release 页面，确认标题、正文、正式状态、Tag 指向和五个资产（`regyre-<tag>-linux-amd64`、`regyre-<tag>-windows-amd64.exe`、`regyre-desktop-<tag>-windows-amd64.exe`、`regyre-desktop-<tag>-linux-amd64.AppImage`、`SHA256SUMS`）。将资产下载到新目录，执行 `sha256sum -c SHA256SUMS` 或使用 PowerShell `Get-FileHash` 逐项比对，分别在两个平台执行 `node scripts/smoke.mjs` 复测无头程序，并核对桌面客户端 `--version` 输出。程序未签名，哈希只用于检查完整性。

## 失败与恢复

检查 PR、远端 Tag、运行记录和草稿。CI 失败时在 `dev` 修复，在新的候选提交上重新验证。发布期间出现临时故障时对原运行执行 `gh run rerun <运行ID> --failed`，复用成功构建的资产。草稿恢复上传资产时使用 `--clobber` 覆盖并清理已过期的旧资产，校验哈希一致后再继续发布。

Tag 指向冲突、正式资产错误或权限不足时停止发布，保留现有 Tag 和文件。已发布版本的问题通过新版本修正。用户可取回上一份已验证的单二进制，切换前先确认数据库结构兼容，必要时从备份恢复到独立库并验证。

GitHub 发布不更新托管实例。Worker、Go 服务和数据库的部署、备份与恢复见[部署手册](DEPLOYMENT.zh-CN.md)。
