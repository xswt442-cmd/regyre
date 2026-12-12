# 私人托管的回源配置

[English](DEPLOYMENT.en.md)

Go 默认使用 `REGYRE_MODE=local`，在回环地址接收浏览器和 MCP 请求。托管时，可信网关提供 Web 构建产物并转发 API、MCP。Go 和 PostgreSQL 保持在私有网络内。

## Go 配置

| 环境变量 | 托管模式的取值 |
| --- | --- |
| `REGYRE_MODE` | `hosted` |
| `REGYRE_OWNER_EMAIL` | 唯一维护者的登录邮箱 |
| `REGYRE_OWNER_PASSWORD` | 至少 20 个字符的随机密码，仅保存在服务端受限配置中 |
| `REGYRE_ADDR` | 回环地址和端口，例如 `127.0.0.1:8080` |
| `REGYRE_PUBLIC_ORIGIN` | 浏览器所用的 HTTPS 来源，用于生成 MCP 深链 |
| `REGYRE_ORIGIN_HOST` | 网关转发时的 Host，使用独立于公开地址的 DNS 主机名 |
| `REGYRE_GATEWAY_SECRET` | 32 字节随机值的 64 字符小写十六进制表示 |
| `DATABASE_URL` | 私有 PostgreSQL 连接地址 |

将回源密钥分别存入网关的 secret 配置和 Go 服务的受限环境配置。轮换单个 Agent 时，只更换它在网关使用的机器凭据。轮换回源密钥时，需要协调更新网关和 Go 服务，两端取值重新一致后再验证连通。

## 网关契约

| 公开路径 | 网关校验的身份 | 转发到 Go 的客户端类型 |
| --- | --- | --- |
| 书架、正文、图和静态资源 | 维护者浏览器登录 | 网关直接提供 |
| `/api/*` | 维护者浏览器登录 | `owner` |
| `/mcp` | 每个 Agent 的独立机器凭据 | `agent` |
| `/readyz` | 内部健康检查 | `owner` |

浏览器访问站点时，Worker 向 Go 查询会话。首次访问时在原网址登录，Go 验证账密后签发安全 Cookie，浏览器重新打开原链接。仅为 `/mcp` 和独立源站配置 Cloudflare Access 服务认证。维护者密码保存在 Go 服务环境文件里，修改后重启服务可使旧会话失效。

网关删除客户请求中的 `X-Regyre-Gateway-Secret` 和 `X-Regyre-Client`，随后用网关配置的密钥和路由对应的客户端类型设置这两个头。Go 在处理业务 API 前验证浏览器会话。动态请求保留实际 Origin、MCP 协议头和响应状态，禁止缓存业务响应。

对于 Cloudflare Access 服务令牌，在支持自定义请求头的 Streamable HTTP 客户端中配置公开 `/mcp` 地址，从安全配置读入 `CF-Access-Client-Id` 和 `CF-Access-Client-Secret`。初始化及后续请求都必须发送这两个头。浏览器、Agent 和回源使用各自的凭据。
