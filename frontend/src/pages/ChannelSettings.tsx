import { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { api } from "../api";
import { ROLE_HINTS, ROLE_LABELS, useAuth } from "../auth";
import type { BotInfo, Channel } from "../types";
import { Loading, fmtDate, useAction, useChannels, useFetch } from "../ui";
import { BotSteps, Readiness } from "./Channels";

interface Member {
  user_id: number;
  username: string;
  display_name: string | null;
  is_active: boolean;
  global_role: "admin" | "user";
  role: string | null;
}

function Members({ channelId }: { channelId: number }) {
  const { data, reload } = useFetch<Member[]>(`/channels/${channelId}/members`);
  const { busy, run } = useAction();
  if (!data) return <Loading />;
  return (
    <div className="card">
      <h3>Доступ пользователей к каналу</h3>
      <p className="muted small">Администраторы видят все каналы. Остальным пользователям выдайте роль в этом канале.</p>
      <table className="table">
        <thead>
          <tr>
            <th>Пользователь</th>
            <th>Роль в канале</th>
          </tr>
        </thead>
        <tbody>
          {data.map((m) => (
            <tr key={m.user_id} className={m.is_active ? "" : "muted"}>
              <td>
                <b>{m.display_name || m.username}</b> <span className="muted">{m.username}</span>
                {!m.is_active && " (отключён)"}
              </td>
              <td>
                {m.global_role === "admin" ? (
                  <span className="muted">Администратор (полный доступ)</span>
                ) : (
                  <select
                    value={m.role || ""}
                    disabled={busy}
                    onChange={(e) =>
                      run(async () => {
                        await api.put(`/channels/${channelId}/members/${m.user_id}`, { role: e.target.value || null });
                        reload();
                      }, "Доступ обновлён")
                    }
                  >
                    <option value="">— нет доступа —</option>
                    {(["editor", "moderator", "viewer"] as const).map((r) => (
                      <option key={r} value={r} title={ROLE_HINTS[r]}>
                        {ROLE_LABELS[r]}
                      </option>
                    ))}
                  </select>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <div className="muted small mt">
        {(["editor", "moderator", "viewer"] as const).map((r) => (
          <div key={r}>
            <b>{ROLE_LABELS[r]}:</b> {ROLE_HINTS[r]}
          </div>
        ))}
      </div>
    </div>
  );
}

export default function ChannelSettings({ ch, setData }: { ch: Channel; setData: (c: Channel) => void }) {
  const id = ch.id;
  const nav = useNavigate();
  const { isAdmin, refresh } = useAuth();
  const channels = useChannels();
  const { data: bot } = useFetch<BotInfo>("/bot");
  const { busy, run } = useAction();
  const [ctx, setCtx] = useState("");
  const [auto, setAuto] = useState(false);

  useEffect(() => {
    if (ch) {
      setCtx(ch.ai_context);
      setAuto(ch.auto_report_daily);
    }
  }, [ch]);

  const recheck = () =>
    run(async () => {
      setData(await api.post<Channel>(`/channels/${id}/check`));
      channels.reload();
    }, "Проверка выполнена");
  const save = () => run(async () => setData(await api.patch<Channel>(`/channels/${id}`, { ai_context: ctx, auto_report_daily: auto })), "Сохранено");
  const remove = (leave: boolean) => {
    if (!window.confirm(`Удалить канал «${ch.title}» из приложения? Посты, комментарии и отчёты в приложении будут удалены (в Telegram ничего не удаляется).`)) return;
    run(async () => {
      await api.del(`/channels/${id}?leave=${leave}`);
      await refresh();
      channels.reload();
      nav("/");
    }, "Канал удалён");
  };

  return (
    <div className="stack page-narrow">
      {ch.last_error && <div className="alert alert-warn">{ch.last_error}</div>}

      <div className="grid-2">
        <div className="card">
          <div className="card-head">
            <h3>Подключение и права бота</h3>
            <button className="btn btn-sm" disabled={busy} onClick={recheck}>
              {busy ? "…" : "Проверить"}
            </button>
          </div>
          <Readiness ch={ch} />
          <div className="muted small">Последняя проверка: {fmtDate(ch.last_checked_at)}</div>
          {ch.readiness.some((r) => !r.ok) && (
            <details className="mt">
              <summary>Как настроить</summary>
              <BotSteps bot={bot} />
            </details>
          )}
        </div>

        {isAdmin && (
          <div className="card form">
            <h3>Настройки ИИ для канала</h3>
            <label>
              Контекст канала для ИИ
              <textarea
                rows={5}
                value={ctx}
                onChange={(e) => setCtx(e.target.value)}
                placeholder="Например: канал интернет-провайдера «Сеть+». Аудитория — абоненты. Типичные темы: скорость, оплата, подключение. Важно выявлять массовые аварии."
              />
              <small className="muted">Помогает модели точнее классифицировать комментарии и делать полезные выводы.</small>
            </label>
            <label className="checkbox">
              <input type="checkbox" checked={auto} onChange={(e) => setAuto(e.target.checked)} />
              Ежедневный авто-отчёт по комментариям за сутки
            </label>
            <div>
              <button className="btn btn-primary" disabled={busy} onClick={save}>
                Сохранить
              </button>
            </div>
          </div>
        )}
      </div>

      {isAdmin && <Members channelId={id} />}

      {isAdmin && (
        <div className="card danger-zone">
          <h3>Опасная зона</h3>
          <div className="row gap">
            <button className="btn btn-danger" disabled={busy} onClick={() => remove(false)}>
              Удалить из приложения
            </button>
            <button className="btn btn-danger-ghost" disabled={busy} onClick={() => remove(true)}>
              Удалить и вывести бота из канала и группы
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
