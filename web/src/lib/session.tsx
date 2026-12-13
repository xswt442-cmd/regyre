import {
  createContext,
  type FormEvent,
  type ReactNode,
  useCallback,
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
  ready: boolean;
}

interface SessionContextValue extends SessionState {
  canWrite: boolean;
  openLogin: () => void;
  logout: () => Promise<void>;
  refreshSession: () => Promise<void>;
}

const SessionContext = createContext<SessionContextValue>({
  mode: "local",
  authenticated: true,
  ready: true,
  canWrite: true,
  openLogin: () => {},
  logout: async () => {},
  refreshSession: async () => {},
});

export function useSession(): SessionContextValue {
  return useContext(SessionContext);
}

async function probeSession(signal?: AbortSignal): Promise<SessionState> {
  const response = await fetch("/api/session", {
    method: "GET",
    credentials: "same-origin",
    headers: { Accept: "application/json" },
    signal,
  });

  if (response.status === 200) {
    return { mode: "local", authenticated: true, ready: true };
  }
  if (response.status === 204) {
    return { mode: "hosted", authenticated: true, ready: true };
  }
  if (response.status === 401) {
    return { mode: "hosted", authenticated: false, ready: true };
  }
  return { mode: "local", authenticated: true, ready: true };
}

export function SessionProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<SessionState>({
    mode: "local",
    authenticated: true,
    ready: false,
  });
  const [loginOpen, setLoginOpen] = useState(false);

  const refreshSession = useCallback(async () => {
    try {
      const next = await probeSession();
      setState(next);
    } catch {
      setState((current) => ({ ...current, ready: true }));
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    probeSession(controller.signal)
      .then((next) => setState(next))
      .catch((error: unknown) => {
        if (error instanceof DOMException && error.name === "AbortError") {
          return;
        }
        setState({ mode: "local", authenticated: true, ready: true });
      });
    return () => controller.abort();
  }, []);

  const logout = useCallback(async () => {
    await fetch("/api/session", {
      method: "DELETE",
      credentials: "same-origin",
    });
    setState({ mode: "hosted", authenticated: false, ready: true });
  }, []);

  const canWrite = state.mode === "local" || state.authenticated;

  return (
    <SessionContext.Provider
      value={{
        ...state,
        canWrite,
        openLogin: () => setLoginOpen(true),
        logout,
        refreshSession,
      }}
    >
      {children}
      {loginOpen && (
        <OwnerLoginDialog
          onClose={() => setLoginOpen(false)}
          onLoggedIn={async () => {
            setLoginOpen(false);
            await refreshSession();
          }}
        />
      )}
    </SessionContext.Provider>
  );
}

interface OwnerLoginDialogProps {
  onClose: () => void;
  onLoggedIn: () => Promise<void>;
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
        await onLoggedIn();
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
