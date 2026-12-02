import { Icon } from "../icons";
import { useState } from "react";
import { api } from "../api";
import { ROLE_HINTS, ROLE_LABELS, useAuth } from "../auth";
import type { Channel, ChannelRole, UserRow } from "../types";
import { Badge, ErrorBox, Loading, Modal, fmtDate, useAction, useChannels, useFetch } from "../ui";

type Access = Record<number, ChannelRole | "">;

function AccessMatrix({ channels, value, onChange }: { channels: Channel[]; value: Access; onChange: (a: Access) => void }) {
  const setAll = (role: ChannelRole | "") => onChange(Object.fromEntries(channels.map((c) => [c.id, role])));
  return (
    <div>
      <div className="row gap-sm wrap mb">
        <span className="muted small">Всем каналам:</span>
        {(["editor", "moderator", "viewer"] as const).map((r) => (
          <button type="button" key={r} className="btn btn-sm" onClick={() => setAll(r)}>
            {ROLE_LABELS[r]}
          </button>
        ))}
        <button type="button" className="btn btn-sm" onClick={() => setAll("")}>
          Убрать всё
        </button>
      </div>
      {channels.length === 0 && <div className="muted">Каналы ещё не подключены</div>}
      <table className="table">
        <tbody>
          {channels.map((c) => (
            <tr key={c.id}>
              <td>{c.title}</td>
              <td>
                <div className="seg">
                  {(["", "viewer", "moderator", "editor"] as const).map((r) => (
                    <button
                      type="button"
                      key={r}
                      title={r ? ROLE_HINTS[r] : "Нет доступа"}
                      className={"seg-btn" + ((value[c.id] || "") === r ? " active" : "")}
                      onClick={() => onChange({ ...value, [c.id]: r })}
                    >
                      {r ? ROLE_LABELS[r] : "Нет"}
                    </button>
                  ))}
                </div>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <div className="muted small">
        {(["editor", "moderator", "viewer"] as const).map((r) => (
          <div key={r}>
            <b>{ROLE_LABELS[r]}</b>: {ROLE_HINTS[r]}
          </div>
        ))}
      </div>
    </div>
  );
}

const toItems = (a: Access) =>
  Object.entries(a)
    .filter(([, r]) => r)
    .map(([id, role]) => ({ channel_id: Number(id), role }));

function TempPassword({ login, password, onClose }: { login: string; password: string; onClose: () => void }) {
  return (
    <Modal title="Временный пароль" onClose={onClose}>
      <p>Передайте пользователю данные для входа. Пароль показывается один раз; при первом входе его потребуется сменить.</p>
      <div className="code-box">
        Логин: <b>{login}</b>
        <br />
        Пароль: <b>{password}</b>
      </div>
      <div className="row gap-sm mt">
        <button className="btn" onClick={() => navigator.clipboard.writeText(`Логин: ${login}\nПароль: ${password}\nАдрес: ${location.origin}`)}>
          Копировать
        </button>
        <button className="btn btn-primary" onClick={onClose}>
          Готово
        </button>
      </div>
    </Modal>
  );
}

function UserForm({ user, channels, onClose, onSaved }: { user: UserRow | null; channels: Channel[]; onClose: () => void; onSaved: (u: UserRow) => void }) {
  const [username, setUsername] = useState(user?.username || "");
  const [name, setName] = useState(user?.display_name || "");
  const [role, setRole] = useState<"admin" | "user">(user?.role || "user");
  const [password, setPassword] = useState("");
  const [access, setAccess] = useState<Access>(Object.fromEntries((user?.access || []).map((a) => [a.channel_id, a.role])));
  const { busy, run } = useAction();

  const save = () =>
    run(async () => {
      let u: UserRow;
      if (!user) {
        u = await api.post<UserRow>("/users", { username, display_name: name || null, role, password: password || null, access: toItems(access) });
      } else {
        u = await api.patch<UserRow>(`/users/${user.id}`, { display_name: name, role });
        if (role === "user") u = await api.put<UserRow>(`/users/${user.id}/access`, toItems(access));
      }
      onSaved(u);
    }, "Сохранено");

  return (
    <Modal title={user ? `Пользователь ${user.username}` : "Новый пользователь"} onClose={onClose} wide>
      <div className="form">
        <div className="grid-2">
          <label>
            Логин
            <input value={username} disabled={!!user} onChange={(e) => setUsername(e.target.value)} placeholder="ivan.petrov" />
          </label>
          <label>
            Имя
            <input value={name} onChange={(e) => setName(e.target.value)} placeholder="Иван Петров" />
          </label>
        </div>
        {!user && (
          <label>
            Пароль (необязательно)
            <input type="text" value={password} onChange={(e) => setPassword(e.target.value)} placeholder="Оставьте пустым — будет сгенерирован временный" />
          </label>
        )}
        <label>
          Глобальная роль
          <select value={role} onChange={(e) => setRole(e.target.value as "admin" | "user")}>
            <option value="user">Пользователь — доступ только к выбранным каналам</option>
            <option value="admin">Администратор — все каналы, пользователи, настройки</option>
          </select>
        </label>
        {role === "user" ? (
          <>
            <h3>Доступ к каналам</h3>
            <AccessMatrix channels={channels} value={access} onChange={setAccess} />
          </>
        ) : (
          <div className="alert alert-info">Администратор имеет полный доступ ко всем каналам и разделам.</div>
        )}
        <div className="row gap">
          <button className="btn btn-primary" disabled={busy || username.length < 3} onClick={save}>
            Сохранить
          </button>
          <button className="btn" onClick={onClose}>
            Отмена
          </button>
        </div>
      </div>
    </Modal>
  );
}

export default function Users() {
  const { user: me } = useAuth();
  const { data, error, reload } = useFetch<UserRow[]>("/users");
  const { data: channels } = useChannels();
  const [edit, setEdit] = useState<UserRow | null | "new">(null);
  const [temp, setTemp] = useState<{ login: string; password: string } | null>(null);
  const { busy, run } = useAction();

  if (error) return <ErrorBox error={error} />;
  if (!data || !channels) return <Loading />;
  const chTitle = (id: number) => channels.find((c) => c.id === id)?.title || `#${id}`;

  return (
    <div className="stack">
      <div className="page-head">
        <div className="ph-title"><span className="ph-icon"><Icon name="users" size={20} /></span><h1>Пользователи и доступ</h1></div>
        <button className="btn btn-primary" onClick={() => setEdit("new")}>
          + Добавить пользователя
        </button>
      </div>
      <div className="card">
        <table className="table">
          <thead>
            <tr>
              <th>Пользователь</th>
              <th>Роль</th>
              <th>Доступ к каналам</th>
              <th>Последний вход</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {data.map((u) => (
              <tr key={u.id} className={u.is_active ? "" : "row-disabled"}>
                <td>
                  <b>{u.display_name || u.username}</b>
                  <div className="muted small">
                    {u.username}
                    {!u.is_active && " · отключён"}
                    {u.must_change_password && " · временный пароль"}
                  </div>
                </td>
                <td>{u.role === "admin" ? <Badge color="violet">Администратор</Badge> : <Badge>Пользователь</Badge>}</td>
                <td>
                  {u.role === "admin" ? (
                    <span className="muted">все каналы</span>
                  ) : u.access.length ? (
                    <div className="access-list">
                      {u.access.map((a) => (
                        <span key={a.channel_id} className="access-chip">
                          {chTitle(a.channel_id)}: <b>{ROLE_LABELS[a.role]}</b>
                        </span>
                      ))}
                    </div>
                  ) : (
                    <span className="text-red small">нет доступа</span>
                  )}
                </td>
                <td className="small">{fmtDate(u.last_login_at)}</td>
                <td>
                  <div className="row gap-sm wrap">
                    <button className="btn btn-sm" onClick={() => setEdit(u)}>
                      Права
                    </button>
                    <button
                      className="btn btn-sm"
                      disabled={busy}
                      onClick={() =>
                        window.confirm(`Сбросить пароль пользователя ${u.username}? Его сессии будут завершены.`) &&
                        run(async () => {
                          const r = await api.post<{ temp_password: string }>(`/users/${u.id}/reset-password`);
                          setTemp({ login: u.username, password: r.temp_password });
                          reload();
                        })
                      }
                    >
                      Сбросить пароль
                    </button>
                    {u.id !== me?.id && (
                      <>
                        <button className="btn btn-sm" disabled={busy} onClick={() => run(async () => { await api.patch(`/users/${u.id}`, { is_active: !u.is_active }); reload(); })}>
                          {u.is_active ? "Отключить" : "Включить"}
                        </button>
                        <button
                          className="btn btn-sm btn-danger-ghost"
                          disabled={busy}
                          onClick={() => window.confirm(`Удалить пользователя ${u.username}?`) && run(async () => { await api.del(`/users/${u.id}`); reload(); }, "Удалён")}
                        >
                          Удалить
                        </button>
                      </>
                    )}
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {edit && (
        <UserForm
          user={edit === "new" ? null : edit}
          channels={channels}
          onClose={() => setEdit(null)}
          onSaved={(u) => {
            setEdit(null);
            reload();
            if (u.temp_password) setTemp({ login: u.username, password: u.temp_password });
          }}
        />
      )}
      {temp && <TempPassword {...temp} onClose={() => setTemp(null)} />}
    </div>
  );
}
