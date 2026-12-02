import { Icon } from "../icons";
import { useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { api, qs } from "../api";
import { useAuth } from "../auth";
import type { Page, Post } from "../types";
import { Badge, ChannelSelect, Empty, ErrorBox, Loading, POST_STATUS, Pager, fmtDate, plain, useAction, useChannels, useFetch } from "../ui";

const TABS: [string, string][] = [
  ["", "Все"],
  ["draft", "Черновики"],
  ["scheduled", "Запланированные"],
  ["published", "Опубликованные"],
  ["failed", "С ошибкой"],
];

export default function Posts() {
  const [sp, setSp] = useSearchParams();
  const nav = useNavigate();
  const { can, canAny } = useAuth();
  const channelId = sp.get("channel_id") ? Number(sp.get("channel_id")) : "";
  const status = sp.get("status") || "";
  const [q, setQ] = useState(sp.get("q") || "");
  const [offset, setOffset] = useState(0);
  const limit = 30;
  const { data: channels } = useChannels();
  const { data, error, loading, reload } = useFetch<Page<Post>>(
    "/posts" + qs({ channel_id: channelId, status, q: sp.get("q"), limit, offset }),
  );
  const { busy, run } = useAction();
  const chTitle = (id: number) => channels?.find((c) => c.id === id)?.title || `#${id}`;

  const set = (k: string, v: string) => {
    const n = new URLSearchParams(sp);
    v ? n.set(k, v) : n.delete(k);
    setSp(n);
    setOffset(0);
  };

  const act = (fn: () => Promise<unknown>, ok: string) => run(async () => { await fn(); reload(); }, ok);

  return (
    <div className="stack">
      <div className="page-head">
        <div className="ph-title"><span className="ph-icon"><Icon name="feed" size={20} /></span><h1>Все посты</h1></div>
        {canAny("posts.write") && (
          <Link className="btn btn-primary" to={`/posts/new${channelId ? `?channel_id=${channelId}` : ""}`}>
            + Новый пост
          </Link>
        )}
      </div>

      <div className="toolbar">
        <ChannelSelect channels={channels} value={channelId} onChange={(v) => set("channel_id", v ? String(v) : "")} />
        <div className="tabs">
          {TABS.map(([k, l]) => (
            <button key={k} className={"tab" + (status === k ? " active" : "")} onClick={() => set("status", k)}>
              {l}
            </button>
          ))}
        </div>
        <form onSubmit={(e) => { e.preventDefault(); set("q", q); }} className="row gap-sm">
          <input placeholder="Поиск по тексту" value={q} onChange={(e) => setQ(e.target.value)} />
        </form>
      </div>

      {loading && !data && <Loading />}
      <ErrorBox error={error} />
      {data && data.items.length === 0 && <Empty>Постов нет</Empty>}

      <div className="post-list">
        {data?.items.map((p) => {
          const st = POST_STATUS[p.status];
          const w = can(p.channel_id, "posts.write");
          return (
            <div className="card post-row" key={p.id}>
              <div className="post-row-main" onClick={() => nav(`/posts/${p.id}`)}>
                <div className="row gap-sm wrap">
                  <Badge color={st.color}>{st.label}</Badge>
                  {p.source === "telegram" && <Badge title="Опубликован напрямую в Telegram">из Telegram</Badge>}
                  <span className="muted small">{chTitle(p.channel_id)}</span>
                  <span className="muted small">
                    {p.status === "scheduled" ? `запланирован на ${fmtDate(p.scheduled_at)}` : p.published_at ? fmtDate(p.published_at) : `создан ${fmtDate(p.created_at)}`}
                  </span>
                  {p.created_by && <span className="muted small">· {p.created_by}</span>}
                </div>
                <div className="post-text clamp-3">{plain(p.text) || <i className="muted">[{p.tg_media_note || "медиа"} без текста]</i>}</div>
                {p.media.length > 0 && <div className="muted small"><Icon name="paperclip" size={12} /> {p.media.map((m) => m.filename).join(", ")}</div>}
                {p.error && <div className="text-red small"><Icon name="alert" size={12} /> {p.error}</div>}
              </div>
              <div className="post-row-side">
                {p.status === "published" && (
                  <>
                    <Link className="metric" to={`/comments?post_id=${p.id}&channel_id=${p.channel_id}`} title="Комментарии">
                      <Icon name="message" size={12} /> {p.comments_count}
                    </Link>
                    {Object.entries(p.reactions).slice(0, 4).map(([e, n]) => (
                      <span className="metric" key={e}>{e === "paid" ? "⭐" : e === "custom" ? "✨" : e} {n}</span>
                    ))}
                  </>
                )}
                <div className="row gap-sm wrap">
                  {w && p.status === "scheduled" && (
                    <button className="btn btn-sm" disabled={busy} onClick={() => act(() => api.post(`/posts/${p.id}/unschedule`), "Снято с публикации")}>
                      В черновики
                    </button>
                  )}
                  {w && ["draft", "scheduled", "failed"].includes(p.status) && (
                    <button
                      className="btn btn-sm btn-primary"
                      disabled={busy}
                      onClick={() => window.confirm("Опубликовать сейчас?") && act(() => api.post(`/posts/${p.id}/publish`), "Опубликовано")}
                    >
                      Опубликовать
                    </button>
                  )}
                  {w && (
                    <button className="btn btn-sm" disabled={busy} onClick={() => run(async () => { const n = await api.post<Post>(`/posts/${p.id}/duplicate`); nav(`/posts/${n.id}`); })}>
                      Копия
                    </button>
                  )}
                  {p.status === "published" && can(p.channel_id, "reports.create") && p.comments_count > 0 && (
                    <Link className="btn btn-sm" to={`/reports?channel_id=${p.channel_id}&post_id=${p.id}`}>
                      <Icon name="sparkles" size={13} /> Отчёт
                    </Link>
                  )}
                  {w && p.status !== "publishing" && (
                    <button
                      className="btn btn-sm btn-danger-ghost"
                      disabled={busy}
                      onClick={() => {
                        const msg = p.status === "published" ? "Удалить пост из канала в Telegram?" : "Удалить черновик?";
                        if (window.confirm(msg)) act(() => api.del(`/posts/${p.id}`), "Удалено");
                      }}
                    >
                      Удалить
                    </button>
                  )}
                </div>
              </div>
            </div>
          );
        })}
      </div>
      {data && <Pager total={data.total} limit={limit} offset={offset} onChange={setOffset} />}
    </div>
  );
}
