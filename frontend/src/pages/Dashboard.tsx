import { Link } from "react-router-dom";
import { useAuth } from "../auth";
import { Icon } from "../icons";
import CommentCard from "../components/CommentCard";
import type { Comment, Post, Report } from "../types";
import {
  BarList,
  CATEGORY_COLORS,
  CATEGORY_LABELS,
  Empty,
  ErrorBox,
  Loading,
  SENTIMENT_COLORS,
  SENTIMENT_LABELS,
  Stat,
  fmtDate,
  plain,
  useChannels,
  useFetch,
} from "../ui";

export interface Dash {
  comments_24h: number;
  needs_reply: number;
  urgent: Comment[];
  by_category_7d: Record<string, number>;
  by_sentiment_7d: Record<string, number>;
  daily: { date: string; total: number; negative: number }[];
  scheduled: Post[];
  reports: Report[];
  ai_configured: boolean;
}

export function DailyChart({ data }: { data: Dash["daily"] }) {
  if (!data.length) return <div className="muted">Нет данных</div>;
  const max = Math.max(1, ...data.map((d) => d.total));
  return (
    <div className="daily-chart">
      {data.map((d) => (
        <div className="daily-col" key={d.date} title={`${d.date}: всего ${d.total}, негатив ${d.negative}`}>
          <div className="daily-bar" style={{ height: `${(d.total / max) * 100}%` }}>
            <div className="daily-neg" style={{ height: `${d.total ? (d.negative / d.total) * 100 : 0}%` }} />
          </div>
          <div className="daily-label">{d.date.slice(8, 10)}</div>
        </div>
      ))}
    </div>
  );
}

export default function Dashboard({ fixedChannel }: { fixedChannel?: number } = {}) {
  const { isAdmin } = useAuth();
  const { data, error, loading, reload, setData } = useFetch<Dash>("/dashboard" + (fixedChannel ? `?channel_id=${fixedChannel}` : ""));
  const { data: channels } = useChannels();
  const chTitle = (id: number) => channels?.find((c) => c.id === id)?.title;

  if (loading && !data) return <Loading />;
  if (error) return <ErrorBox error={error} />;
  if (!data) return null;

  if (!fixedChannel && channels && channels.length === 0)
    return (
      <div className="card onboarding">
        <h2>Добро пожаловать в TG SMM 👋</h2>
        {isAdmin ? (
          <>
            <p>Начните с подключения первого Telegram-канала: добавьте бота администратором канала и его группы обсуждения.</p>
            <Link to="/channels" className="btn btn-primary">
              Подключить канал
            </Link>
          </>
        ) : (
          <p>У вас пока нет доступа ни к одному каналу. Обратитесь к администратору.</p>
        )}
      </div>
    );

  const totals = channels?.filter((c) => !fixedChannel || c.id === fixedChannel).reduce(
    (a, c) => ({ new: a.new + (c.stats?.new_comments || 0), neg: a.neg + (c.stats?.negative_24h || 0), sched: a.sched + (c.stats?.scheduled || 0) }),
    { new: 0, neg: 0, sched: 0 },
  );

  return (
    <div className="stack">
      <div className="page-head">
        {fixedChannel ? <span /> : <h1>Аналитика по всем каналам</h1>}
        <button className="btn btn-sm" onClick={reload}>
          <Icon name="refresh" size={14} /> Обновить
        </button>
      </div>
      {!data.ai_configured && (
        <div className="alert alert-warn">ИИ-аналитика выключена: задайте OPENROUTER_API_KEY в .env и перезапустите сервер.</div>
      )}
      <div className="stats-row">
        <Stat icon="message" label="Комментариев за 24 ч" value={data.comments_24h} tone="blue" />
        <Stat icon="inbox" label="Новые, не просмотрены" value={totals?.new ?? "—"} tone="blue" />
        <Stat icon="reply" label="Ждут ответа (по ИИ)" value={data.needs_reply} tone="violet" />
        <Stat icon="frown" label="Негатив за 24 ч" value={totals?.neg ?? "—"} tone={totals?.neg ? "red" : undefined} />
        <Stat icon="clock" label="Запланировано постов" value={totals?.sched ?? "—"} tone="green" />
      </div>

      <div className="grid-2">
        <div className="card">
          <h3>Комментарии за 14 дней</h3>
          <DailyChart data={data.daily} />
          <div className="legend">
            <span className="legend-dot" style={{ background: "var(--primary)" }} /> всего <span className="legend-dot fill-red" /> негатив
          </div>
        </div>
        <div className="card">
          <h3>Темы обращений за 7 дней</h3>
          <BarList data={data.by_category_7d} labels={CATEGORY_LABELS} colors={CATEGORY_COLORS} />
          <h3 className="mt">Тональность за 7 дней</h3>
          <BarList data={data.by_sentiment_7d} labels={SENTIMENT_LABELS} colors={SENTIMENT_COLORS} />
        </div>
      </div>

      <div className="grid-2">
        <div className="card">
          <div className="card-head">
            <h3>Требуют ответа</h3>
            <Link to={fixedChannel ? `/channels/${fixedChannel}/comments?needs_reply=1` : "/comments?needs_reply=1"}>Все →</Link>
          </div>
          {data.urgent.length === 0 ? (
            <Empty icon="checkCircle" title="Все ответы даны">Комментариев, ожидающих ответа, нет.</Empty>
          ) : (
            data.urgent.map((c) => (
              <CommentCard
                key={c.id}
                c={c}
                channelTitle={fixedChannel ? undefined : chTitle(c.channel_id)}
                onChange={(n) => setData({ ...data, urgent: data.urgent.filter((x) => x.id !== c.id || (n && n.status !== "answered")) })}
              />
            ))
          )}
        </div>
        <div className="stack">
          <div className="card">
            <div className="card-head">
              <h3>Последние ИИ-отчёты</h3>
              <Link to={fixedChannel ? `/channels/${fixedChannel}/reports` : "/reports"}>Все →</Link>
            </div>
            {data.reports.length === 0 && <Empty>Отчётов пока нет</Empty>}
            {data.reports.map((r) => (
              <Link to={`/reports/${r.id}`} key={r.id} className="list-item">
                <div>
                  {!fixedChannel && <b>{r.channel_title}</b>} <span className="muted small">{fmtDate(r.created_at)}</span>
                </div>
                <div className="muted small clamp-2">{r.summary}</div>
              </Link>
            ))}
          </div>
          <div className="card">
            <div className="card-head">
              <h3>Ближайшие публикации</h3>
              <Link to={fixedChannel ? `/channels/${fixedChannel}/feed?status=scheduled` : "/posts?status=scheduled"}>Все →</Link>
            </div>
            {data.scheduled.length === 0 && <Empty>Нет запланированных постов</Empty>}
            {data.scheduled.map((p) => (
              <Link to={`/posts/${p.id}`} key={p.id} className="list-item">
                <div>
                  <b>{fmtDate(p.scheduled_at)}</b> {!fixedChannel && <span className="muted small">{chTitle(p.channel_id)}</span>}
                </div>
                <div className="muted small clamp-2">{plain(p.text) || "[медиа]"}</div>
              </Link>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}
