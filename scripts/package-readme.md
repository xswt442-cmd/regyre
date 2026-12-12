# regyre {{VERSION}}

This archive contains the regyre Go executable and the production web build. Node.js and Go are not required at runtime.

## 简体中文

### 运行条件

- 可连接的 PostgreSQL 数据库。请使用专用于 regyre 的空数据库，服务首次启动时会执行数据库迁移。
- 启动前设置 `DATABASE_URL`。可选设置 `REGYRE_ADDR`，默认值为 `127.0.0.1:8080`。
- 从解压目录根部启动，服务需要相对路径 `web/dist`。

### 启动

Windows PowerShell：

```powershell
$env:DATABASE_URL = 'postgres://<user>:<password>@<host>:5432/<database>?sslmode=disable'
$env:REGYRE_ADDR = '127.0.0.1:8080'
.\regyre.exe
```

Linux：

```sh
export DATABASE_URL='postgres://<user>:<password>@<host>:5432/<database>?sslmode=disable'
export REGYRE_ADDR='127.0.0.1:8080'
./regyre
```

`.env.example` 仅列出配置项。服务从进程环境读取配置，不会自动加载该文件。

服务就绪后打开 `http://127.0.0.1:8080/`。就绪检查为 `GET /readyz`，MCP 地址为 `http://127.0.0.1:8080/mcp`。按 Ctrl+C 停止服务。

## English

### Requirements

- A reachable PostgreSQL database. Use a dedicated empty database for regyre. The service applies database migrations on first startup.
- Set `DATABASE_URL` before startup. `REGYRE_ADDR` is optional and defaults to `127.0.0.1:8080`.
- Start the executable from the extracted package root because the service loads `web/dist` by its relative path.

### Start

Windows PowerShell:

```powershell
$env:DATABASE_URL = 'postgres://<user>:<password>@<host>:5432/<database>?sslmode=disable'
$env:REGYRE_ADDR = '127.0.0.1:8080'
.\regyre.exe
```

Linux:

```sh
export DATABASE_URL='postgres://<user>:<password>@<host>:5432/<database>?sslmode=disable'
export REGYRE_ADDR='127.0.0.1:8080'
./regyre
```

`.env.example` lists the configuration variables. The service reads its process environment and does not load the file automatically.

After the service is ready, open `http://127.0.0.1:8080/`. The readiness check is `GET /readyz`, and the MCP endpoint is `http://127.0.0.1:8080/mcp`. Press Ctrl+C to stop the service.
