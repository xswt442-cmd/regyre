import {
  createContext,
  type FormEvent,
  type ReactNode,
  useContext,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";

export type AppMode = "local" | "hosted";

interface SessionState {
  mode: AppMode;
  authenticated: boolean;
}

interface SessionContextValue extends SessionState {
  canWrite: boolean;
  openLogin: () => void;
  logout: () => Promise<void>;
}

const SessionContext = createContext<SessionContextValue | null>(null);

export function useSession(): SessionContextValue {
  const session = useContext(SessionContext);
  if (!session) throw new Error("Missing SessionProvider");
  return session;
}

async function probeSession(signal: AbortSignal): Promise<SessionState> {
  const response = await fetch("/api/session", {
    credentials: "same-origin",
    cache: "no-store",
    signal,
  });
  if (response.status === 200) {
    const session = await response.json();
    if (session?.mode === "local" && session.authenticated === true) {
      return { mode: "local", authenticated: true };
    }
  }
  if (response.status === 204 || response.status === 401) {
    return { mode: "hosted", authenticated: response.status === 204 };
  }
  throw new Error("会话接口返回异常");
}

export function SessionProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<SessionState | null>(null);
  const [loginOpen, setLoginOpen] = useState(false);
  const [error, setError] = useState("");
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    probeSession(controller.signal)
      .then((next) => {
        if (!controller.signal.aborted) setState(next);
      })
      .catch(() => {
        if (!controller.signal.aborted) setError("无法确认当前会话，请检查服务连接。");
      });
    return () => controller.abort();
  }, [attempt]);

  function refresh() {
    setState(null);
    setError("");
    setAttempt((n) => n + 1);
  }

  async function logout() {
    setState(null);
    try {
      const response = await fetch("/api/session", {
        method: "DELETE",
        credentials: "same-origin",
      });
      if (response.status !== 204) {
        setError("退出失败，请重新检查会话。");
        return;
      }
      setState({ mode: "hosted", authenticated: false });
    } catch (cause) {
      if (!(cause instanceof TypeError)) throw cause;
      setError("无法连接服务，尚未确认退出。");
    }
  }

  if (error) {
    return (
      <main className="state-panel" role="alert">
        <p>{error}</p>
        <button type="button" className="button" onClick={refresh}>重试</button>
      </main>
    );
  }
  if (!state) return <main role="status">正在确认会话…</main>;
  return (
    <SessionContext.Provider
      value={{ ...state, canWrite: state.authenticated, openLogin: () => setLoginOpen(true), logout }}
    >
      {children}
      {loginOpen && (
        <OwnerLoginDialog
          onClose={() => setLoginOpen(false)}
          onLoggedIn={() => {
            setLoginOpen(false);
            refresh();
          }}
        />
      )}
    </SessionContext.Provider>
  );
}

interface OwnerLoginDialogProps {
  onClose: () => void;
  onLoggedIn: () => void;
}

function OwnerLoginDialog({ onClose, onLoggedIn }: OwnerLoginDialogProps) {
  const baseId = useId();
  const emailRef = useRef<HTMLInputElement>(null);
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  useEffect(() => {
    emailRef.current?.focus();
  }, []);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submitting) {
      return;
    }
    setSubmitting(true);
    setErrorMessage(null);
    try {
      const response = await fetch("/api/session", {
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: email.trim(), password }),
      });
      if (response.status === 204) {
        onLoggedIn();
        return;
      }
      if (response.status === 401) {
        setErrorMessage("邮箱或密码不正确。");
        return;
      }
      setErrorMessage(`登录失败（HTTP ${response.status}）。`);
    } catch {
      setErrorMessage("无法连接服务，请稍后重试。");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div
      className="login-backdrop"
      role="dialog"
      aria-modal="true"
      aria-labelledby={`${baseId}-title`}
    >
      <div className="login-dialog">
        <header className="login-dialog__header">
          <h2 id={`${baseId}-title`}>维护者登录</h2>
          <button
            className="text-button"
            type="button"
            onClick={onClose}
            disabled={submitting}
          >
            关闭
          </button>
        </header>
        <form className="maintenance-form" onSubmit={handleSubmit} noValidate>
          <div className="field">
            <label htmlFor={`${baseId}-email`}>邮箱</label>
            <input
              ref={emailRef}
              className="input"
              id={`${baseId}-email`}
              type="email"
              autoComplete="username"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              disabled={submitting}
              required
            />
          </div>
          <div className="field">
            <label htmlFor={`${baseId}-password`}>密码</label>
            <input
              className="input"
              id={`${baseId}-password`}
              type="password"
              autoComplete="current-password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              disabled={submitting}
              required
            />
          </div>
          {errorMessage && (
            <p className="field-error" role="alert">
              {errorMessage}
            </p>
          )}
          <div className="form-actions">
            <button
              className="button button--primary"
              type="submit"
              disabled={submitting}
            >
              {submitting ? "正在登录…" : "登录"}
            </button>
            <button
              className="button button--secondary"
              type="button"
              onClick={onClose}
              disabled={submitting}
            >
              取消
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
