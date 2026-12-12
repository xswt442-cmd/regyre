const loginHtml = `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="robots" content="noindex, nofollow">
  <title>登录 · Regyre</title>
  <style>
    :root {
      color-scheme: light;
      --ink: #102b27;
      --ink-soft: #31534c;
      --paper: #f4f5ee;
      --surface: #fffef9;
      --leaf: #b9e4cd;
      --amber: #edc982;
      --line: #cfd8ce;
      --danger: #9f342b;
    }

    * {
      box-sizing: border-box;
    }

    html {
      min-width: 320px;
      background: var(--paper);
    }

    body {
      margin: 0;
      min-height: 100svh;
      color: var(--ink);
      background: var(--paper);
      font-family: "PingFang SC", "Microsoft YaHei", "Noto Sans CJK SC", sans-serif;
    }

    .shell {
      display: grid;
      grid-template-columns: minmax(0, 1.08fr) minmax(22rem, 0.92fr);
      min-height: 100svh;
    }

    .story {
      position: relative;
      display: flex;
      min-height: 100%;
      overflow: hidden;
      padding: clamp(2rem, 5vw, 5.5rem);
      color: var(--paper);
      background: var(--ink);
    }

    .story-copy {
      position: relative;
      z-index: 1;
      display: flex;
      width: min(100%, 43rem);
      flex-direction: column;
      justify-content: space-between;
      gap: 5rem;
    }

    .brand {
      display: inline-flex;
      align-items: center;
      gap: 0.75rem;
      font-family: "Iowan Old Style", "Songti SC", "STSong", serif;
      font-size: 1.2rem;
      letter-spacing: 0.02em;
    }

    .brand::before {
      width: 0.65rem;
      height: 0.65rem;
      border-radius: 999px;
      background: var(--amber);
      box-shadow: 0 0 0 0.35rem rgb(237 201 130 / 16%);
      content: "";
    }

    h1 {
      max-width: 9em;
      margin: 0;
      font-family: "Iowan Old Style", "Songti SC", "STSong", serif;
      font-size: clamp(3.4rem, 7.4vw, 7.5rem);
      font-weight: 500;
      line-height: 0.98;
      letter-spacing: -0.055em;
    }

    .story-copy > div > p {
      max-width: 25rem;
      margin: 1.75rem 0 0;
      color: #d5e6dd;
      font-size: clamp(1rem, 1.5vw, 1.2rem);
      line-height: 1.8;
    }

    .story-footer {
      margin: 0;
      color: #9ebbb2;
      font-size: 0.86rem;
      line-height: 1.6;
    }

    .branch {
      position: absolute;
      right: -8%;
      bottom: -4%;
      width: min(54vw, 48rem);
      height: auto;
      color: var(--leaf);
      opacity: 0.34;
      pointer-events: none;
    }

    .entry {
      display: grid;
      place-items: center;
      padding: clamp(2rem, 6vw, 6rem);
      background:
        linear-gradient(var(--line) 1px, transparent 1px) 0 0 / 100% 4rem,
        var(--paper);
    }

    .form-wrap {
      width: min(100%, 23rem);
      padding: 2rem 0;
    }

    .form-title {
      margin: 0;
      font-family: "Iowan Old Style", "Songti SC", "STSong", serif;
      font-size: clamp(2rem, 3.4vw, 3rem);
      font-weight: 500;
      line-height: 1.15;
      letter-spacing: -0.035em;
    }

    .form-intro {
      margin: 0.9rem 0 2.25rem;
      color: var(--ink-soft);
      line-height: 1.7;
    }

    form {
      display: grid;
      gap: 1.2rem;
    }

    .field {
      display: grid;
      gap: 0.5rem;
    }

    label {
      font-size: 0.9rem;
      font-weight: 650;
    }

    input {
      width: 100%;
      min-height: 3.25rem;
      padding: 0.75rem 0;
      border: 0;
      border-bottom: 1px solid #91a39b;
      border-radius: 0;
      outline: 0;
      color: var(--ink);
      background: transparent;
      font: inherit;
      font-size: 1rem;
    }

    input:focus {
      border-bottom-color: var(--ink);
      box-shadow: 0 2px 0 var(--ink);
    }

    button {
      min-height: 3.25rem;
      margin-top: 0.55rem;
      border: 1px solid var(--ink);
      border-radius: 999px;
      color: var(--surface);
      background: var(--ink);
      font: inherit;
      font-weight: 650;
      cursor: pointer;
    }

    button:hover {
      background: #1c443c;
    }

    button:focus-visible {
      outline: 3px solid var(--amber);
      outline-offset: 3px;
    }

    button:disabled {
      cursor: wait;
      opacity: 0.72;
    }

    .message {
      min-height: 1.5rem;
      margin: 0.1rem 0 0;
      color: var(--danger);
      font-size: 0.9rem;
      line-height: 1.5;
    }

    .note {
      margin: 1.35rem 0 0;
      color: #667b73;
      font-size: 0.82rem;
      line-height: 1.6;
    }

    @media (max-width: 760px) {
      .shell {
        grid-template-columns: 1fr;
      }

      .story {
        min-height: 18rem;
        padding: 2rem 1.5rem;
      }

      .story-copy {
        gap: 2.5rem;
      }

      h1 {
        max-width: 7em;
        font-size: clamp(2.8rem, 14vw, 4.8rem);
      }

      .story-copy > div > p,
      .story-footer {
        display: none;
      }

      .branch {
        right: -18%;
        bottom: -38%;
        width: 28rem;
      }

      .entry {
        place-items: start center;
        padding: 2.5rem 1.5rem 4rem;
      }
    }

    @media (prefers-reduced-motion: reduce) {
      *,
      *::before,
      *::after {
        scroll-behavior: auto !important;
      }
    }
  </style>
</head>
<body>
  <main class="shell">
    <section class="story" aria-labelledby="story-title">
      <div class="story-copy">
        <span class="brand">Regyre</span>
        <div>
          <h1 id="story-title">回到你的<br>历史。</h1>
          <p>登录后继续阅读、分叉与书写。每一条分支，都从你上次停下的地方生长。</p>
        </div>
        <p class="story-footer">私人书库 · 仅限维护者</p>
      </div>
      <svg class="branch" viewBox="0 0 680 520" fill="none" aria-hidden="true">
        <path d="M24 506C116 432 146 326 226 288C308 249 350 314 424 250C504 180 480 96 632 28" stroke="currentColor" stroke-width="2"/>
        <path d="M226 288C286 260 342 154 442 120" stroke="currentColor" stroke-width="2"/>
        <path d="M424 250C476 286 540 332 656 314" stroke="currentColor" stroke-width="2"/>
        <circle cx="226" cy="288" r="9" fill="#edc982"/>
        <circle cx="424" cy="250" r="7" fill="#b9e4cd"/>
        <circle cx="442" cy="120" r="5" fill="#b9e4cd"/>
        <circle cx="656" cy="314" r="5" fill="#b9e4cd"/>
        <circle cx="632" cy="28" r="5" fill="#b9e4cd"/>
      </svg>
    </section>

    <section class="entry" aria-labelledby="form-title">
      <div class="form-wrap">
        <h2 class="form-title" id="form-title">登录书库</h2>
        <p class="form-intro">输入维护者邮箱与密码。</p>
        <form id="login-form" method="post" action="/api/session">
          <div class="field">
            <label for="email">邮箱</label>
            <input id="email" name="email" type="email" autocomplete="username" spellcheck="false" autofocus required>
          </div>
          <div class="field">
            <label for="password">密码</label>
            <input id="password" name="password" type="password" autocomplete="current-password" required>
          </div>
          <button id="submit" type="submit">进入书库</button>
          <p class="message" id="message" role="status" aria-live="polite"></p>
        </form>
        <noscript><p class="message">需要启用 JavaScript 才能登录。</p></noscript>
        <p class="note">登录状态仅保存在此站点的安全 Cookie 中。</p>
      </div>
    </section>
  </main>
  <script>
    const form = document.querySelector("#login-form");
    const submit = document.querySelector("#submit");
    const message = document.querySelector("#message");

    form.addEventListener("submit", async (event) => {
      event.preventDefault();
      message.textContent = "";
      submit.disabled = true;
      submit.textContent = "正在验证";

      try {
        const response = await fetch("/api/session", {
          method: "POST",
          credentials: "same-origin",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            email: form.elements.email.value.trim(),
            password: form.elements.password.value
          })
        });

        if (response.status === 204) {
          window.location.reload();
          return;
        }
        message.textContent = response.status === 401
          ? "邮箱或密码不正确。"
          : "暂时无法登录，请稍后重试。";
      } catch {
        message.textContent = "网络连接失败，请稍后重试。";
      } finally {
        submit.disabled = false;
        submit.textContent = "进入书库";
      }
    });
  </script>
</body>
</html>`;

export function loginResponse(method: string, version: string): Response {
  const headers = new Headers({
    "Cache-Control": "no-store",
    "Content-Security-Policy":
      "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; connect-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'",
    "Content-Type": "text/html; charset=utf-8",
    "Permissions-Policy": "camera=(), geolocation=(), microphone=()",
    "Pragma": "no-cache",
    "Referrer-Policy": "no-referrer",
    "X-Content-Type-Options": "nosniff",
    "X-Frame-Options": "DENY",
    "X-Regyre-Worker-Version": version,
  });
  return new Response(method === "HEAD" ? null : loginHtml, {
    status: 401,
    headers,
  });
}
