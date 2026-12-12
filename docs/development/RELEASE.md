# regyre 发布手册

## 准备候选版本

在 `dev` 维护 Web 和 Worker 的 `package.json` 及对应锁文件。将 [CHANGELOG](../../CHANGELOG.md) 中的实际变化归入唯一的版本章节，日期使用发布日，简体中文在前、英文在后。检查两种语言的内容和顺序。按 [工程指南](../../AGENTS.md#verify) 执行验证。

以下命令以 Bash 和 Python 3.12 为例。打包需要 Go 和 Node.js，运行发布包只需要可连接的 PostgreSQL。先在仓库根目录构建，再为每个目标平台打包。

```sh
tag=v0.0.1
npm --prefix web ci
npm --prefix web run build
python3 scripts/release.py "$tag"
python3 scripts/package.py "$tag" linux
python3 scripts/package.py "$tag" windows
python3 scripts/release.py "$tag" --assets dist
(cd dist && sha256sum -c SHA256SUMS)
```

分别在 Linux 和 Windows 上将 `DATABASE_URL` 指向独立空库，运行 `python scripts/smoke.py <对应压缩包路径>`。脚本解压后从包内目录启动，执行迁移，检查就绪接口、建书、静态资源、正文和图的深链以及 MCP 初始化。检查包中只有对应程序、Web 构建产物、配置示例、说明和许可证。核对发布正文预览中的版本、语言、文件名和下载路径。

## 合并和发布

### 复核 PR

复核拟公开的历史和文件，推送 `dev`，从 `dev` 向 `main` 提交 PR。核对 PR 头提交与 [CI](../../.github/workflows/ci.yml) 运行记录，确认文档、集成测试及两个平台的打包检查均成功。按仓库规则合并，保留 `dev`。
### 标记合并结果

执行 `git fetch origin --tags`，核对合并 SHA 与 `origin/main`，确认这个 SHA 的 main push CI 全部成功。检查 `git ls-remote origin refs/tags/v0.0.1`、`gh release list` 和 Actions 的已有运行。版本尚未使用时，由维护者在已认证终端执行 `git tag v0.0.1 <合并SHA>` 和 `git push origin refs/tags/v0.0.1`。
### 核对发布工作流

[发布工作流](../../.github/workflows/release.yml) 从精确 Tag 验证版本和 CI，复用[候选打包任务](../../.github/workflows/packages.yml)。发布作业生成校验文件和双语正文，上传草稿并重新下载，逐文件比对成功后发布正式版。只有发布作业需要写入权限。
### 验收正式下载

匿名访问仓库和 Release 页面，确认标题、正文、正式状态、Tag 指向和三个资产。将两个压缩包与 SHA256SUMS 下载到新目录，执行 `sha256sum -c SHA256SUMS` 或使用 PowerShell `Get-FileHash` 逐项比对。分别在两个平台重复解压烟测。两个程序均未签名，哈希只用于检查完整性。

## 失败与恢复

检查 PR、远端 Tag、运行记录和草稿。CI 失败时在 `dev` 修复，在新的候选提交上重新验证。发布期间出现临时故障时对原运行执行 `gh run rerun <运行ID> --failed`，复用成功构建的资产。草稿恢复只补缺失的文件，发现同名文件不同则停止核查。

Tag 指向冲突、正式资产错误或权限不足时停止发布，保留现有 Tag 和文件。已发布版本的问题通过新版本修正。用户可取回上一份已验证的程序和前端，切换前先确认数据库结构兼容，必要时从备份恢复到独立库并验证。

GitHub 发布不更新托管实例。Worker、Go 服务和数据库的部署、备份与恢复见[部署手册](DEPLOYMENT.zh-CN.md)。
