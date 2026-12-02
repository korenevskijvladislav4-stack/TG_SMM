import { Icon } from "../icons";
import { useEffect, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { api, qs } from "../api";
import { useAuth } from "../auth";
import type { Page, Report } from "../types";
import { Badge, ChannelSelect, Empty, ErrorBox, Loading, Pager, Spinner, fmtDate, fromLocalInput, useAction, useChannels, useFetch } from "../ui";

const PRESETS: [string, string, number][] = [
  ["24h", "24 часа", 1],
  ["3d", "3 дня", 3],
  ["7d", "7 дней", 7],
  ["30d", "30 дней", 30],
  ["custom", "Свой период", 0],
];

export const REPORT_STATUS: Record<string, { label: string; color: string }> = {
  pending: { label: "В очереди", color: "gray" },
  running: { label: "Формируется", color: "orange" },
  done: { label: "Готов", color: "green" },
  failed: { label: "Ошибка", color: "red" },
};

export default function Reports({ fixedChannel }: { fixedChannel?: number } = {}) {
  const [sp, setSp] = useSearchParams();
  const nav = useNavigate();
  const { can } = useAuth();
  const { data: channels } = useChannels();
  const channelId = fixedChannel || (sp.get("channel_id") ? Number(sp.get("channel_id")) : "");
  const postId = sp.get("post_id") ? Number(sp.get("post_id")) : null;
  const [newChannel, setNewChannel] = useState<number | "">(channelId);
  const [preset, setPreset] = useState(postId ? "all" : "7d");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [offset, setOffset] = useState(0);
  const { data, error, loading, reload } = useFetch<Page<Report>>("/reports" + qs({ channel_id: channelId, limit: 20, offset }));
  const { busy, run } = useAction();

  useEffect(() => setNewChannel(channelId), [channelId]);
  useEffect(() => {
    if (newChannel === "" && channels?.length) {
      const c = channels.find((x) => can(x.id, "reports.create"));
      if (c) setNewChannel(c.id);
    }
  }, [channels, newChannel, can]);

  // автообновление, пока есть незавершённые отчёты
  useEffect(() => {
    if (!data?.items.some((r) => r.status === "pending" || r.status === "running")) return;
    const t = setInterval(reload, 4000);
    return () => clearInterval(t);
  }, [data, reload]);

  const create = () => {
    let period_from: string | null = null;
    let period_to: string | null = null;
    const p = PRESETS.find((x) => x[0] === preset);
    if (preset === "custom") {
      period_from = fromLocalInput(from);
      period_to = fromLocalInput(to);
    } else if (p && p[2]) {
      period_from = new Date(Date.now() - p[2] * 86400000).toISOString();
    }
    run(async () => {
      const r = await api.post<Report>("/reports", { channel_id: newChannel, post_id: postId, period_from, period_to });
      nav(`/reports/${r.id}`);
    }, "Отчёт формируется");
  };

  return (
    <div className="stack">
      {!fixedChannel && (
        <div className="page-head">
          <div className="ph-title"><span className="ph-icon"><Icon name="sparkles" size={20} /></span><h1>ИИ-отчёты</h1></div>
        </div>
      )}

      <div className="card form">
        <h3>Новая сводка</h3>
        <p className="muted small">
          ИИ проанализирует комментарии и выделит основные темы, жалобы, вопросы без ответа, предложения, риски и даст рекомендации. Неразмеченные комментарии будут
          предварительно классифицированы.
        </p>
        <div className="row gap wrap">
          {!fixedChannel && <ChannelSelect channels={channels} value={newChannel} onChange={setNewChannel} allLabel={null} filter={(c) => can(c.id, "reports.create")} />}
          {postId ? (
            <span className="chip active">
              Только пост #{postId}
              <button className="btn-icon" onClick={() => { const n = new URLSearchParams(sp); n.delete("post_id"); setSp(n); setPreset("7d"); }}><Icon name="x" size={12} /></button>
            </span>
          ) : (
            <div className="tabs">
              {PRESETS.map(([k, l]) => (
                <button key={k} className={"tab" + (preset === k ? " active" : "")} onClick={() => setPreset(k)}>
                  {l}
                </button>
              ))}
            </div>
          )}
          {preset === "custom" && (
            <>
              <input type="datetime-local" value={from} onChange={(e) => setFrom(e.target.value)} />
              <span>—</span>
              <input type="datetime-local" value={to} onChange={(e) => setTo(e.target.value)} />
            </>
          )}
          <button className="btn btn-primary" disabled={busy || newChannel === "" || (preset === "custom" && (!from || !to))} onClick={create}>
            <Icon name="sparkles" size={14} /> {busy ? "Запуск…" : "Сформировать"}
          </button>
        </div>
      </div>

      {!fixedChannel && (
        <div className="toolbar">
          <ChannelSelect channels={channels} value={channelId} onChange={(v) => { const n = new URLSearchParams(sp); v ? n.set("channel_id", String(v)) : n.delete("channel_id"); setSp(n); }} />
        </div>
      )}

      {loading && !data && <Loading />}
      <ErrorBox error={error} />
      {data && data.items.length === 0 && <Empty>Отчётов пока нет</Empty>}
      {data?.items.map((r) => {
        const st = REPORT_STATUS[r.status];
        return (
          <Link to={`/reports/${r.id}`} key={r.id} className="card report-row">
            <div className="row gap-sm wrap">
              <Badge color={st.color}>{(r.status === "running" || r.status === "pending") && <Spinner small />} {st.label}</Badge>
              {!fixedChannel && <b>{r.channel_title}</b>}
              {r.post_id && <span className="muted">пост #{r.post_id}</span>}
              <span className="muted small">
                {fmtDate(r.period_from)} — {fmtDate(r.period_to)}
              </span>
              <span className="spacer" />
              <span className="muted small">
                {r.comments_count} комм. · {r.created_by} · {fmtDate(r.created_at)}
              </span>
            </div>
            {r.summary && <div className="clamp-2 mt-sm">{r.summary}</div>}
            {r.error && <div className="text-red small">{r.error}</div>}
          </Link>
        );
      })}
      {data && <Pager total={data.total} limit={20} offset={offset} onChange={setOffset} />}
    </div>
  );
}
