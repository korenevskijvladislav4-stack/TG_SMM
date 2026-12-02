import { useState, type FormEvent } from "react";
import { api } from "../api";
import { useAuth } from "../auth";
import { Icon, type IconName } from "../icons";
import type { Me } from "../types";
import { Spinner } from "../ui";

const FEATURES: [IconName, string][] = [
  ["feed", "Лента, календарь и отложенный постинг во все каналы"],
  ["message", "Все комментарии в одном месте — с ответами от имени канала"],
  ["sparkles", "ИИ-сводки: жалобы, вопросы и настроение аудитории"],
  ["users", "Команда с ролями и доступом к отдельным каналам"],
];

export default function Login() {
  const { setUser } = useAuth();
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [show, setShow] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError("");
    try {
      setUser(await api.post<Me>("/auth/login", { username, password }));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="auth-page">
      <aside className="auth-aside">
        <div className="auth-brand">
          <span className="brand-logo">
            <Icon name="megaphone" size={15} />
          </span>
          TG SMM
        </div>
        <div className="auth-pitch">
          <h2>Telegram-каналы под контролем всей команды</h2>
          <p>Публикуйте, отвечайте подписчикам и понимайте, что их волнует — без переключения между чатами.</p>
          <div className="auth-features">
            {FEATURES.map(([i, t]) => (
              <div className="auth-feature" key={t}>
                <span className="auth-feature-icon">
                  <Icon name={i} />
                </span>
                {t}
              </div>
            ))}
          </div>
        </div>
        <div style={{ color: "rgba(255,255,255,.5)", fontSize: 12.5 }}>Работает через официальный Bot API Telegram</div>
      </aside>
      <main className="auth-main">
        <form className="auth-card" onSubmit={submit}>
          <span className="auth-logo">
            <Icon name="megaphone" size={22} />
          </span>
          <div>
            <h1>Вход в аккаунт</h1>
            <p className="muted">Введите логин и пароль, выданные администратором.</p>
          </div>
          {error && (
            <div className="alert alert-error">
              <Icon name="alert" />
              <div>{error}</div>
            </div>
          )}
          <label>
            Логин
            <input value={username} onChange={(e) => setUsername(e.target.value)} autoFocus autoComplete="username" required />
          </label>
          <label>
            Пароль
            <span className="input-icon" style={{ display: "flex" }}>
              <input
                style={{ flex: 1, paddingLeft: 10, paddingRight: 40 }}
                type={show ? "text" : "password"}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                autoComplete="current-password"
                required
              />
              <button type="button" className="btn-icon" style={{ position: "absolute", right: 4 }} onClick={() => setShow(!show)} aria-label={show ? "Скрыть пароль" : "Показать пароль"}>
                <Icon name={show ? "lock" : "eye"} />
              </button>
            </span>
          </label>
          <button className="btn btn-primary btn-block btn-lg" disabled={busy}>
            {busy ? <Spinner small /> : null} {busy ? "Входим…" : "Войти"}
          </button>
          <div className="auth-foot">Забыли пароль? Попросите администратора сбросить его.</div>
        </form>
      </main>
    </div>
  );
}
