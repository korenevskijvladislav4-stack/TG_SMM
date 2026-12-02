import { Icon } from "../icons";
import { useEffect, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { api, qs } from "../api";
import { useAuth } from "../auth";
import CommentCard from "../components/CommentCard";
import type { Comment, Page } from "../types";
import {
  CATEGORY_LABELS,
  ChannelSelect,
  COMMENT_STATUS,
  Empty,
  ErrorBox,
  Loading,
  Pager,
  SENTIMENT_LABELS,
  useAction,
  useChannels,
  useFetch,
} from "../ui";

interface Stats {
  by_category: Record<string, number>;
  by_sentiment: Record<string, number>;
  by_status: Record<string, number>;
  total: number;
  needs_reply: number;
  unclassified: number;
}

const FILTER_KEYS = ["channel_id", "post_id", "category", "sentiment", "status", "needs_reply", "priority", "toxic", "q", "author_id"];

export default function Comments({ fixedChannel }: { fixedChannel?: number } = {}) {
  const [sp, setSp] = useSearchParams();
  const { can, canAny } = useAuth();
  const [offset, setOffset] = useState(0);
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [q, setQ] = useState(sp.get("q") || "");
  const limit = 30;
  const f = Object.fromEntries(FILTER_KEYS.map((k) => [k, sp.get(k) || ""]));
  if (fixedChannel) f.channel_id = String(fixedChannel);
  const channelId = f.channel_id ? Number(f.channel_id) : "";
  const { data: channels } = useChannels();
  const listPath = "/comments" + qs({ ...f, limit, offset });
  const { data, error, loading, reload, setData } = useFetch<Page<Comment>>(listPath);
  const stats = useFetch<Stats>("/comments/stats" + qs({ channel_id: f.channel_id, post_id: f.post_id }));
  const { busy, run } = useAction();
  const chTitle = (id: number) => channels?.find((c) => c.id === id)?.title;

  // автообновление каждые 30 секунд
  useEffect(() => {
    const t = setInterval(() => {
      reload();
      stats.reload();
    }, 30000);
    return () => clearInterval(t);
  }, [reload, stats.reload]);

  const set = (k: string, v: string) => {
    const n = new URLSearchParams(sp);
    v ? n.set(k, v) : n.delete(k);
    setSp(n);
    setOffset(0);
    setSelected(new Set());
  };

  const bulk = (status: string) =>
    run(async () => {
      await api.post("/comments/bulk-status", { ids: [...selected], status });
      setSelected(new Set());
      reload();
      stats.reload();
    }, "Статусы обновлены");

  const classify = () =>
    run(async () => {
      const r = await api.post<{ queued: number }>("/comments/classify", { channel_id: channelId || null });
      setTimeout(() => { reload(); stats.reload(); }, 8000);
      return r;
    }, "Разметка запущена — результаты появятся через несколько секунд");

  const chip = (k: string, v: string, label: string, n?: number) => (
    <button key={k + v} className={"chip" + (f[k] === v ? " active" : "")} onClick={() => set(k, f[k] === v ? "" : v)}>
      {label}
      {n !== undefined && <span className="chip-n">{n}</span>}
    </button>
  );

  const canMod = channelId ? can(channelId, "comments.moderate") : canAny("comments.moderate");

  return (
    <div className="stack">
      <div className="page-head">
        {fixedChannel ? <span /> : <div className="ph-title"><span className="ph-icon"><Icon name="inbox" size={20} /></span><h1>Входящие</h1></div>}
        <div className="row gap-sm">
          {stats.data && stats.data.unclassified > 0 && canAny("reports.create") && (
            <button className="btn" disabled={busy} onClick={classify}>
              <Icon name="wand" size={14} /> Разметить ИИ ({stats.data.unclassified})
            </button>
          )}
          {canMod && (
            <button className="btn" disabled={busy} onClick={() => run(async () => { await api.post("/comments/mark-all-read" + qs({ channel_id: channelId })); reload(); stats.reload(); }, "Отмечено")}>
              <Icon name="check" size={14} /> Прочитать все новые
            </button>
          )}
          {canAny("reports.create") && (
            <Link className="btn btn-primary" to={fixedChannel ? `/channels/${fixedChannel}/reports${qs({ post_id: f.post_id })}` : `/reports${qs({ channel_id: f.channel_id, post_id: f.post_id })}`}>
              <Icon name="sparkles" size={14} /> ИИ-сводка
            </Link>
          )}
        </div>
      </div>

      <div className="toolbar">
        {!fixedChannel && <ChannelSelect channels={channels} value={channelId} onChange={(v) => set("channel_id", v ? String(v) : "")} />}
        <select value={f.status} onChange={(e) => set("status", e.target.value)}>
          <option value="">Все статусы (кроме удалённых)</option>
          {Object.entries(COMMENT_STATUS).map(([k, v]) => (
            <option key={k} value={k}>{v}</option>
          ))}
        </select>
        <select value={f.sentiment} onChange={(e) => set("sentiment", e.target.value)}>
          <option value="">Любая тональность</option>
          {["positive", "neutral", "negative"].map((k) => (
            <option key={k} value={k}>{SENTIMENT_LABELS[k]}</option>
          ))}
        </select>
        <select value={f.priority} onChange={(e) => set("priority", e.target.value)}>
          <option value="">Любой приоритет</option>
          <option value="high">Срочно</option>
          <option value="medium">Средний</option>
          <option value="low">Низкий</option>
        </select>
        <form onSubmit={(e) => { e.preventDefault(); set("q", q); }}>
          <input placeholder="Поиск: текст, автор…" value={q} onChange={(e) => setQ(e.target.value)} />
        </form>
        {(f.post_id || f.author_id) && (
          <button className="btn btn-sm" onClick={() => { const n = new URLSearchParams(sp); n.delete("post_id"); n.delete("author_id"); setSp(n); }}>
            {f.post_id ? `Пост #${f.post_id}` : `Автор ${f.author_id}`} <Icon name="x" size={12} />
          </button>
        )}
      </div>

      <div className="chips">
        {chip("needs_reply", "1", "Ждут ответа", stats.data?.needs_reply)}
        {chip("toxic", "1", "Токсичные")}
        {Object.keys(CATEGORY_LABELS).map((k) => (stats.data?.by_category[k] ? chip("category", k, CATEGORY_LABELS[k], stats.data.by_category[k]) : null))}
      </div>

      {selected.size > 0 && (
        <div className="bulk-bar">
          Выбрано: {selected.size}
          <button className="btn btn-sm" disabled={busy} onClick={() => bulk("read")}>Прочитано</button>
          <button className="btn btn-sm" disabled={busy} onClick={() => bulk("answered")}>Отвечено</button>
          <button className="btn btn-sm" disabled={busy} onClick={() => bulk("ignored")}>Игнор</button>
          <button className="btn btn-sm btn-ghost" onClick={() => setSelected(new Set())}>Снять выделение</button>
        </div>
      )}

      {loading && !data && <Loading />}
      <ErrorBox error={error} />
      {data && data.items.length === 0 && (
        <Empty>
          Комментариев нет. Они появляются, когда бот находится в группе обсуждения канала (администратором).
        </Empty>
      )}
      {data && data.items.length > 0 && canMod && (
        <label className="checkbox small">
          <input
            type="checkbox"
            checked={data.items.every((c) => selected.has(c.id))}
            onChange={(e) => setSelected(e.target.checked ? new Set(data.items.map((c) => c.id)) : new Set())}
          />
          Выбрать все на странице
        </label>
      )}
      {data?.items.map((c) => (
        <CommentCard
          key={c.id}
          c={c}
          channelTitle={channelId ? undefined : chTitle(c.channel_id)}
          selected={selected.has(c.id)}
          onSelect={can(c.channel_id, "comments.moderate") ? (v) => { const n = new Set(selected); v ? n.add(c.id) : n.delete(c.id); setSelected(n); } : undefined}
          onChange={(n) => {
            setData({ ...data, items: n ? data.items.map((x) => (x.id === c.id ? n : x)) : data.items.filter((x) => x.id !== c.id) });
            stats.reload();
          }}
        />
      ))}
      {data && <Pager total={data.total} limit={limit} offset={offset} onChange={setOffset} />}
    </div>
  );
}
