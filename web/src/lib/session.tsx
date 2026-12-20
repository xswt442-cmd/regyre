import {
  createContext,
  type FormEvent,
  type MouseEvent,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";
import { setUnauthorizedHandler } from "./books";
import { clearAllLastLocations } from "./routing";
import { useFocusTrap } from "./useFocusTrap";

export type AppMode = "local" | "hosted";

interface SessionState {
  mode: AppMode;
  authenticated: boolean;
}

interface SessionContextValue extends SessionState {
  canWrite: boolean;
  loggingOut: boolean;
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
  const [sessionExpired, setSessionExpired] = useState(false);
  const [loggingOut, setLoggingOut] = useState(false);
  const [error, setError] = useState("");
  const [attempt, setAttempt] = useState(0);
  const stateRef = useRef<SessionState | null>(state);
  stateRef.current = state;
  const sessionExpiredRef = useRef(sessionExpired);
  sessionExpiredRef.current = sessionExpired;

  useEffect(() => {
    void attempt;
    const controller = new AbortController();
    probeSession(controller.signal)
      .then((next) => {
        if (!controller.signal.aborted) {
          setSessionExpired(false);
          setState(next);
        }
      })
      .catch(() => {
        if (!controller.signal.aborted) setError("无法确认当前会话，请检查服务连接。");
      });
    return () => controller.abort();
  }, [attempt]);

  useEffect(() => {
    setUnauthorizedHandler(() => {
      const current = stateRef.current;
      if (!current || current.mode !== "hosted") {
        return;
      }
      if (current.authenticated || sessionExpiredRef.current) {
        setSessionExpired(true);
        setLoginOpen(true);
        setState({ ...current, authenticated: false });
      } else {
        setLoginOpen(true);
      }
    });
    return () => setUnauthorizedHandler(null);
  }, []);

  function refresh() {
    setState(null);
    setSessionExpired(false);
    setError("");
    setAttempt((n) => n + 1);
  }

  const openLogin = useCallback(() => setLoginOpen(true), []);

  const logout = useCallback(async () => {
    if (loggingOut) {
      return;
    }
    setLoggingOut(true);
    try {
      const response = await fetch("/api/session", {
        method: "DELETE",
        credentials: "same-origin",
      });
      if (response.status !== 204) {
        setError("退出失败，请重新检查会话。");
        return;
      }
      clearAllLastLocations();
      setSessionExpired(false);
      setState({ mode: "hosted", authenticated: false });
    } catch {
      setError("无法连接服务，尚未确认退出。");
    } finally {
      setLoggingOut(false);
    }
  }, [loggingOut]);

  const contextValue = useMemo<SessionContextValue | null>(
    () =>
      state
        ? {
            ...state,
            canWrite: state.authenticated || sessionExpired,
            loggingOut,
            openLogin,
            logout,
          }
        : null,
    [state, sessionExpired, loggingOut, openLogin, logout],
  );

  if (error) {
    return (
      <main className="page" id="main-content">
        <section className="state-panel state-panel--error" role="alert">
          <p>{error}</p>
          <div className="state-panel__actions">
            <button type="button" className="button button--primary" onClick={refresh}>重试</button>
          </div>
        </section>
      </main>
    );
  }
  if (!state || !contextValue) {
    return (
      <main className="page" id="main-content">
        <section className="state-panel" role="status">
          <p>正在确认会话…</p>
        </section>
      </main>
    );
  }
  return (
    <SessionContext.Provider value={contextValue}>
      {children}
      {loginOpen && (
        <OwnerLoginDialog
          notice={
            sessionExpired
              ? "维护者会话已失效，请重新登录后继续提交（草稿已保留）。"
              : undefined
          }
          onClose={() => {
            setSessionExpired(false);
            setLoginOpen(false);
          }}
          onLoggedIn={() => {
            setLoginOpen(false);
            if (sessionExpired) {
              setSessionExpired(false);
              setState({ mode: "hosted", authenticated: true });
            } else {
              refresh();
            }
          }}
        />
      )}
    </SessionContext.Provider>
  );
}

interface OwnerLoginDialogProps {
  notice?: string;
  onClose: () => void;
  onLoggedIn: () => void;
}

function OwnerLoginDialog({ notice, onClose, onLoggedIn }: OwnerLoginDialogProps) {
  const baseId = useId();
  const dialogRef = useRef<HTMLDivElement>(null);
  const emailRef = useRef<HTMLInputElement>(null);
  const passwordRef = useRef<HTMLInputElement>(null);
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [emailInvalid, setEmailInvalid] = useState(false);
  const [passwordInvalid, setPasswordInvalid] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  useFocusTrap({
    active: true,
    containerRef: dialogRef,
    initialFocusRef: emailRef,
    canClose: !submitting,
    onEscape: onClose,
  });

  function handleBackdropClick(event: MouseEvent<HTMLDivElement>) {
    if (event.target === event.currentTarget && !submitting) {
      onClose();
    }
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submitting) {
      return;
    }
    const trimmedEmail = email.trim();
    const missingEmail = trimmedEmail.length === 0;
    const missingPassword = password.length === 0;
    setEmailInvalid(missingEmail);
    setPasswordInvalid(missingPassword);
    if (missingEmail || missingPassword) {
      setErrorMessage("请输入维护者邮箱和密码。");
      if (missingEmail) {
        emailRef.current?.focus();
      } else {
        passwordRef.current?.focus();
      }
      return;
    }
    setSubmitting(true);
    setErrorMessage(null);
    try {
      const response = await fetch("/api/session", {
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: trimmedEmail, password }),
      });
      if (response.status === 204) {
        onLoggedIn();
        return;
      }
      if (response.status === 401) {
        setErrorMessage("邮箱或密码不正确。");
        return;
      }
      if (response.status === 429) {
        setErrorMessage("登录尝试过多，请稍后再试。");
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
    // biome-ignore lint/a11y/useKeyWithClickEvents: Escape key dismissal is handled by useFocusTrap
    <div
      className="login-backdrop"
      role="dialog"
      aria-modal="true"
      aria-labelledby={`${baseId}-title`}
      onClick={handleBackdropClick}
    >
      <div className="login-dialog" ref={dialogRef}>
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
          {notice && (
            <p className="field-hint" role="status">
              {notice}
            </p>
          )}
          <div className="field">
            <label htmlFor={`${baseId}-email`}>邮箱</label>
            <input
              ref={emailRef}
              className="input"
              id={`${baseId}-email`}
              type="email"
              autoComplete="username"
              value={email}
              aria-invalid={emailInvalid || undefined}
              onChange={(e) => {
                setEmail(e.target.value);
                if (emailInvalid && e.target.value.trim()) setEmailInvalid(false);
              }}
              disabled={submitting}
              required
            />
          </div>
          <div className="field">
            <label htmlFor={`${baseId}-password`}>密码</label>
            <input
              ref={passwordRef}
              className="input"
              id={`${baseId}-password`}
              type="password"
              autoComplete="current-password"
              value={password}
              aria-invalid={passwordInvalid || undefined}
              onChange={(e) => {
                setPassword(e.target.value);
                if (passwordInvalid && e.target.value) setPasswordInvalid(false);
              }}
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
