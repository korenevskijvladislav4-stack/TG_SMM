import { Icon } from "../icons";
import { useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { api } from "../api";
import { ROLE_LABELS, useAuth } from "../auth";
import type { BotInfo, Channel } from "../types";
import { Badge, Empty, ErrorBox, Loading, Modal, useAction, useChannels, useFetch } from "../ui";

export function Readiness({ ch }: { ch: Channel }) {
  return (
    <ul className="checklist">
      {ch.readiness.map((r) => (
        <li key={r.key} className={r.ok ? "ok" : r.required ? "bad" : "warn"}>
          <span className="check-icon"><Icon name={r.ok ? "check" : r.required ? "x" : "alert"} size={12} strokeWidth={2.6} /></span>
          <div>
            <div>{r.title}</div>
            {!r.ok && <div className="muted small">{r.hint}</div>}
          </div>
        </li>
      ))}
    </ul>
  );
}

function readinessBadge(ch: Channel) {
  if (ch.status === "disconnected") return <Badge color="red">Отключён</Badge>;
  const req = ch.readiness.filter((r) => r.required && !r.ok).length;
  const opt = ch.readiness.filter((r) => !r.required && !r.ok).length;
  if (req) return <Badge color="red">Не настроен</Badge>;
  if (opt) return <Badge color="orange">Частично ({opt})</Badge>;
  return <Badge color="green">Всё настроено</Badge>;
}

export function BotSteps({ bot }: { bot: BotInfo | null }) {
  if (!bot) return null;
  if (!bot.configured) return <div className="alert alert-error">BOT_TOKEN не задан в .env — получите токен у @BotFather и перезапустите сервер.</div>;
  if (!bot.ok) return <div className="alert alert-error">Бот недоступен: {bot.error}</div>;
  return (
    <ol className="steps">
      <li>
        Добавьте бота <b>@{bot.username}</b> администратором канала с правами «Публикация», «Редактирование» и «Удаление сообщений».{" "}
        <a className="btn btn-sm" href={bot.add_to_channel_url} target="_blank" rel="noreferrer">
          <Icon name="external" size={13} /> Добавить в канал
        </a>
      </li>
      <li>
        Чтобы читать комментарии: в настройках канала включите <b>Обсуждение</b> (привязанную группу) и добавьте бота в эту группу администратором
        (права «Удаление сообщений» и «Блокировка пользователей» — для модерации).{" "}
        <a className="btn btn-sm" href={bot.add_to_group_url} target="_blank" rel="noreferrer">
          <Icon name="external" size={13} /> Добавить в группу
        </a>
      </li>
      <li>
        После добавления канал появится в разделе «Обнаруженные» ниже — подтвердите его. Либо укажите @username / ссылку / ID канала вручную.
      </li>
    </ol>
  );
}

function AddChannel({ onClose, onAdded }: { onClose: () => void; onAdded: (c: Channel) => void }) {
  const { data: bot } = useFetch<BotInfo>("/bot");
  const [ref, setRef] = useState("");
  const { busy, run } = useAction();
  return (
    <Modal title="Подключить канал" onClose={onClose} wide>
      <BotSteps bot={bot} />
      <form
        className="row gap"
        onSubmit={(e) => {
          e.preventDefault();
          run(async () => onAdded(await api.post<Channel>("/channels", { ref })), "Канал подключён");
        }}
      >
        <input className="grow" placeholder="@channel, https://t.me/channel или -1001234567890" value={ref} onChange={(e) => setRef(e.target.value)} required />
        <button className="btn btn-primary" disabled={busy}>
          {busy ? "Проверка…" : "Подключить"}
        </button>
      </form>
      <p className="muted small">Комментарии, оставленные до добавления бота в группу обсуждения, недоступны через Bot API — сбор идёт с момента подключения.</p>
    </Modal>
  );
}

export default function Channels() {
  const { isAdmin } = useAuth();
  const nav = useNavigate();
  const [sp, setSp] = useSearchParams();
  const { data, error, loading, reload } = useChannels();
  const discovered = useFetch<Channel[]>(isAdmin ? "/channels/discovered" : null);
  const adding = isAdmin && sp.get("add") === "1";
  const setAdding = (v: boolean) => setSp(v ? { add: "1" } : {}, { replace: true });
  const { busy, run } = useAction();

  return (
    <div className="stack">
      <div className="page-head">
        <div className="ph-title"><span className="ph-icon"><Icon name="megaphone" size={20} /></span><h1>Каналы</h1></div>
        {isAdmin && (
          <button className="btn btn-primary" onClick={() => setAdding(true)}>
            <Icon name="plus" size={14} /> Подключить канал
          </button>
        )}
      </div>

      {isAdmin && discovered.data && discovered.data.length > 0 && (
        <div className="card card-highlight">
          <h3>Обнаруженные каналы</h3>
          <p className="muted small">Бот добавлен в эти каналы администратором. Подтвердите, чтобы начать работу.</p>
          {discovered.data.map((c) => (
            <div key={c.id} className="row gap list-row">
              <b className="grow">
                {c.title} {c.username && <span className="muted">@{c.username}</span>}
              </b>
              <button
                className="btn btn-primary btn-sm"
                disabled={busy}
                onClick={() =>
                  run(async () => {
                    await api.post(`/channels/${c.id}/confirm`);
                    discovered.reload();
                    reload();
                  }, "Канал подключён")
                }
              >
                Подключить
              </button>
              <button
                className="btn btn-sm"
                disabled={busy}
                onClick={() =>
                  run(async () => {
                    await api.del(`/channels/${c.id}`);
                    discovered.reload();
                  })
                }
              >
                Скрыть
              </button>
            </div>
          ))}
        </div>
      )}

      {loading && !data && <Loading />}
      <ErrorBox error={error} />
      {data && data.length === 0 && <Empty>{isAdmin ? "Каналы не подключены" : "У вас нет доступа ни к одному каналу"}</Empty>}

      <div className="channel-grid">
        {data?.map((c) => (
          <Link to={`/channels/${c.id}`} key={c.id} className="card channel-card">
            <div className="row gap-sm">
              <div className="avatar">{c.title.slice(0, 1).toUpperCase()}</div>
              <div className="grow">
                <div className="channel-title">{c.title}</div>
                <div className="muted small">{c.username ? `@${c.username}` : `ID ${c.tg_chat_id}`}</div>
              </div>
              {readinessBadge(c)}
            </div>
            <div className="channel-stats">
              <span>
                <b>{c.stats?.comments_24h ?? 0}</b> комм. за 24ч
              </span>
              <span>
                <b>{c.stats?.new_comments ?? 0}</b> новых
              </span>
              <span className={c.stats?.needs_reply ? "text-violet" : ""}>
                <b>{c.stats?.needs_reply ?? 0}</b> ждут ответа
              </span>
              <span>
                <b>{c.stats?.scheduled ?? 0}</b> в плане
              </span>
            </div>
            <div className="muted small">
              Ваша роль: {c.my_role ? ROLE_LABELS[c.my_role] : "—"}
              {c.discussion_title ? ` · обсуждение: ${c.discussion_title}` : " · без обсуждения"}
            </div>
          </Link>
        ))}
      </div>

      {adding && (
        <AddChannel
          onClose={() => setAdding(false)}
          onAdded={(c) => {
            reload();
            nav(`/channels/${c.id}/settings`);
          }}
        />
      )}
    </div>
  );
}
