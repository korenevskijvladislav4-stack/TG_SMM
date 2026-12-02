import { Icon } from "../icons";
import { useState } from "react";
import { qs } from "../api";
import type { Page } from "../types";
import { ErrorBox, Loading, Pager, fmtDate, useFetch } from "../ui";

interface Row {
  id: number;
  username: string | null;
  action: string;
  entity: string | null;
  entity_id: number | null;
  details: Record<string, unknown>;
  ip: string | null;
  created_at: string;
}

const ACTIONS: Record<string, string> = {
  "auth.login": "Вход",
  "auth.login_failed": "Неудачный вход",
  "auth.password_changed": "Смена пароля",
  "user.created": "Создан пользователь",
  "user.updated": "Изменён пользователь",
  "user.access_changed": "Изменён доступ",
  "user.password_reset": "Сброс пароля",
  "user.deleted": "Удалён пользователь",
  "channel.added": "Подключён канал",
  "channel.updated": "Изменены настройки канала",
  "channel.deleted": "Удалён канал",
  "channel.access_changed": "Изменён доступ к каналу",
  "post.draft": "Сохранён черновик",
  "post.schedule": "Запланирован пост",
  "post.publish": "Опубликован пост",
  "post.published_scheduled": "Опубликован по расписанию",
  "post.edited": "Отредактирован пост",
  "post.deleted": "Удалён пост",
  "post.draft_deleted": "Удалён черновик",
  "comment.replied": "Ответ на комментарий",
  "comment.deleted": "Удалён комментарий",
  "comment.author_banned": "Заблокирован автор",
  "report.created": "Запущен ИИ-отчёт",
  "settings.updated": "Изменены настройки",
};

export default function Audit() {
  const [action, setAction] = useState("");
  const [offset, setOffset] = useState(0);
  const { data, error, loading } = useFetch<Page<Row>>("/audit" + qs({ action, limit: 100, offset }));
  return (
    <div className="stack">
      <div className="page-head">
        <div className="ph-title"><span className="ph-icon"><Icon name="history" size={20} /></span><h1>Журнал действий</h1></div>
        <select value={action} onChange={(e) => { setAction(e.target.value); setOffset(0); }}>
          <option value="">Все действия</option>
          <option value="auth">Авторизация</option>
          <option value="user">Пользователи</option>
          <option value="channel">Каналы</option>
          <option value="post">Посты</option>
          <option value="comment">Комментарии</option>
          <option value="report">Отчёты</option>
          <option value="settings">Настройки</option>
        </select>
      </div>
      {loading && !data && <Loading />}
      <ErrorBox error={error} />
      {data && (
        <div className="card">
          <table className="table">
            <thead>
              <tr>
                <th>Время</th>
                <th>Пользователь</th>
                <th>Действие</th>
                <th>Детали</th>
                <th>IP</th>
              </tr>
            </thead>
            <tbody>
              {data.items.map((r) => (
                <tr key={r.id}>
                  <td className="nowrap small">{fmtDate(r.created_at)}</td>
                  <td>{r.username}</td>
                  <td>
                    {ACTIONS[r.action] || r.action}
                    {r.entity_id ? <span className="muted small"> #{r.entity_id}</span> : null}
                  </td>
                  <td className="small details">
                    {Object.entries(r.details).map(([k, v]) => (
                      <div key={k}>
                        <span className="muted">{k}:</span> {typeof v === "object" ? JSON.stringify(v) : String(v)}
                      </div>
                    ))}
                  </td>
                  <td className="small muted">{r.ip}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <Pager total={data.total} limit={100} offset={offset} onChange={setOffset} />
        </div>
      )}
    </div>
  );
}
