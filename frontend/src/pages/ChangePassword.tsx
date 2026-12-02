import { useState, type FormEvent } from "react";
import { api } from "../api";
import { useAuth } from "../auth";
import type { Me } from "../types";
import { useToast } from "../ui";

export default function ChangePassword({ forced }: { forced?: boolean }) {
  const { setUser, logout } = useAuth();
  const toast = useToast();
  const [oldP, setOld] = useState("");
  const [newP, setNew] = useState("");
  const [rep, setRep] = useState("");
  const [error, setError] = useState("");

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (newP !== rep) return setError("Пароли не совпадают");
    try {
      setUser(await api.post<Me>("/auth/change-password", { old_password: oldP, new_password: newP }));
      toast("Пароль изменён. Остальные сессии завершены.");
      setOld("");
      setNew("");
      setRep("");
      setError("");
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const form = (
    <form className={forced ? "auth-card" : "card form narrow"} onSubmit={submit}>
      <h2>{forced ? "Задайте новый пароль" : "Смена пароля"}</h2>
      {forced && <p className="muted">Вы вошли с временным паролем. Для продолжения задайте свой.</p>}
      {error && <div className="alert alert-error">{error}</div>}
      <label>
        Текущий пароль
        <input type="password" value={oldP} onChange={(e) => setOld(e.target.value)} autoComplete="current-password" required />
      </label>
      <label>
        Новый пароль
        <input type="password" value={newP} onChange={(e) => setNew(e.target.value)} autoComplete="new-password" required minLength={8} />
        <small className="muted">Не короче 8 символов, буквы и цифры/символы</small>
      </label>
      <label>
        Повторите новый пароль
        <input type="password" value={rep} onChange={(e) => setRep(e.target.value)} autoComplete="new-password" required />
      </label>
      <div className="row gap">
        <button className="btn btn-primary">Сохранить</button>
        {forced && (
          <button type="button" className="btn" onClick={logout}>
            Выйти
          </button>
        )}
      </div>
    </form>
  );
  return forced ? <div className="auth-page">{form}</div> : form;
}
