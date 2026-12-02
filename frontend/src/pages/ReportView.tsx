import { useEffect, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { api } from "../api";
import { useAuth } from "../auth";
import { Icon } from "../icons";
import CommentCard from "../components/CommentCard";
import type { Comment, Page, Report } from "../types";
import {
  Badge,
  BarList,
  CATEGORY_COLORS,
  CATEGORY_LABELS,
  ErrorBox,
  Loading,
  SENTIMENT_COLORS,
  SENTIMENT_LABELS,
  Spinner,
  Stat,
  fmtDate,
  useAction,
  useFetch,
} from "../ui";
import { REPORT_STATUS } from "./Reports";

const SEVERITY: Record<string, { label: string; color: string }> = {
  high: { label: "Высокая", color: "red" },
  medium: { label: "Средняя", color: "orange" },
  low: { label: "Низкая", color: "gray" },
};

function Examples({ ids }: { ids: number[] }) {
  const [open, setOpen] = useState(false);
  const [items, setItems] = useState<Comment[] | null>(null);
  if (!ids.length) return null;
  const toggle = async () => {
    if (!open && !items) {
      const r = await api.get<Page<Comment>>(`/comments?ids=${ids.join(",")}`);
      setItems(r.items);
    }
    setOpen(!open);
  };
  return (
    <div className="examples">
      <button className="btn btn-sm btn-ghost" onClick={toggle}>
        {open ? "Скрыть примеры" : `Примеры комментариев (${ids.length})`}
      </button>
      {open &&
        (items ? (
          items.map((c) => <CommentCard key={c.id} c={c} onChange={(n) => setItems(items.map((x) => (x.id === c.id && n ? n : x)))} />)
        ) : (
          <Spinner small />
        ))}
    </div>
  );
}

export default function ReportView() {
  const id = Number(useParams().id);
  const nav = useNavigate();
  const { can } = useAuth();
  const { data: r, error, reload } = useFetch<Report>(`/reports/${id}`);
  const { run } = useAction();

  useEffect(() => {
    if (r && (r.status === "pending" || r.status === "running")) {
      const t = setTimeout(reload, 3000);
      return () => clearTimeout(t);
    }
  }, [r, reload]);

  if (error) return <ErrorBox error={error} />;
  if (!r) return <Loading />;
  const st = REPORT_STATUS[r.status];
  const res = r.result;
  const ai = res?.ai;
  const s = res?.stats;

  return (
    <div className="stack report">
      <div className="page-head">
        <div>
          <h1>
            Сводка: {r.channel_title} {r.post_id && <span className="muted">· пост #{r.post_id}</span>}
          </h1>
          <div className="muted small">
            {fmtDate(r.period_from)} — {fmtDate(r.period_to)} · {r.comments_count} комментариев · {r.is_auto ? "авто-отчёт" : `создал ${r.created_by || "—"}`} ·{" "}
            {fmtDate(r.created_at)}
          </div>
          {r.post_title && <div className="muted small">Пост: {r.post_title}</div>}
        </div>
        <div className="row gap-sm no-print">
          <Badge color={st.color}>{st.label}</Badge>
          {r.status === "done" && (
            <button className="btn" onClick={() => window.print()}>
              Печать / PDF
            </button>
          )}
          {can(r.channel_id, "reports.create") && (
            <button
              className="btn btn-danger-ghost"
              onClick={() => window.confirm("Удалить отчёт?") && run(async () => { await api.del(`/reports/${id}`); nav("/reports"); }, "Удалено")}
            >
              Удалить
            </button>
          )}
        </div>
      </div>

      {(r.status === "pending" || r.status === "running") && (
        <div className="card center">
          <Spinner /> ИИ анализирует комментарии… Обычно это занимает до минуты.
        </div>
      )}
      {r.status === "failed" && <div className="alert alert-error">Ошибка: {r.error}</div>}

      {r.status === "done" && ai && s && (
        <>
          <div className="stats-row">
            <Stat label="Комментариев" value={s.total} />
            <Stat label="Уникальных авторов" value={s.unique_authors} />
            <Stat label="Ждут ответа" value={s.needs_reply} tone={s.needs_reply ? "violet" : undefined} />
            <Stat label="Срочных" value={s.high_priority} tone={s.high_priority ? "red" : undefined} />
            <Stat label="Токсичных" value={s.toxic} />
            <Stat label="Отвечено" value={s.answered} tone="green" />
          </div>

          <div className="card summary-card">
            <h2>Главное</h2>
            <p className="summary-text">{ai.summary}</p>
            {ai.mood && (
              <p>
                <b>Настрой аудитории:</b> {ai.mood}
              </p>
            )}
            {s.needs_reply > 0 && (
              <Link className="btn btn-sm no-print" to={`/comments?channel_id=${r.channel_id}&needs_reply=1${r.post_id ? `&post_id=${r.post_id}` : ""}`}>
                Перейти к {s.needs_reply} комментариям, ожидающим ответа →
              </Link>
            )}
          </div>

          <div className="grid-2">
            <div className="card">
              <h3>Категории обращений</h3>
              <BarList data={s.by_category} labels={CATEGORY_LABELS} colors={CATEGORY_COLORS} />
            </div>
            <div className="card">
              <h3>Тональность</h3>
              <BarList data={s.by_sentiment} labels={SENTIMENT_LABELS} colors={SENTIMENT_COLORS} />
              {s.top_posts.length > 0 && !r.post_id && (
                <>
                  <h3 className="mt">Самые обсуждаемые посты</h3>
                  {s.top_posts.map((p) => (
                    <Link key={p.post_id} to={`/comments?post_id=${p.post_id}&channel_id=${r.channel_id}`} className="list-item">
                      <b>{p.comments}</b> · <span className="clamp-1">{p.title || `#${p.post_id}`}</span>
                    </Link>
                  ))}
                </>
              )}
            </div>
          </div>

          {ai.complaints.length > 0 && (
            <div className="card">
              <h2>😠 Жалобы и проблемы</h2>
              {ai.complaints.map((c, i) => (
                <div className="report-item" key={i}>
                  <div className="row gap-sm wrap">
                    <b>{c.title}</b>
                    <Badge>{c.count} упом.</Badge>
                    {c.severity && SEVERITY[c.severity] && <Badge color={SEVERITY[c.severity].color}>важность: {SEVERITY[c.severity].label}</Badge>}
                  </div>
                  {c.description && <p>{c.description}</p>}
                  {c.suggested_action && <p className="suggest">💡 {c.suggested_action}</p>}
                  <Examples ids={c.comment_ids} />
                </div>
              ))}
            </div>
          )}

          {ai.questions.length > 0 && (
            <div className="card">
              <h2>❓ Вопросы пользователей</h2>
              {ai.questions.map((q, i) => (
                <div className="report-item" key={i}>
                  <div className="row gap-sm">
                    <b>{q.question}</b>
                    <Badge>{q.count}</Badge>
                  </div>
                  {q.suggested_answer && (
                    <div className="suggest">
                      Вариант ответа: {q.suggested_answer}{" "}
                      <button className="btn btn-sm btn-ghost no-print" onClick={() => navigator.clipboard.writeText(q.suggested_answer || "")}>
                        Копировать
                      </button>
                    </div>
                  )}
                  <Examples ids={q.comment_ids} />
                </div>
              ))}
            </div>
          )}

          {ai.topics.length > 0 && (
            <div className="card">
              <h2>🗂 Основные темы</h2>
              {ai.topics.map((t, i) => (
                <div className="report-item" key={i}>
                  <div className="row gap-sm">
                    <b>{t.title}</b>
                    <Badge>{t.count}</Badge>
                    {t.sentiment && <Badge color={SENTIMENT_COLORS[t.sentiment] || "gray"}>{SENTIMENT_LABELS[t.sentiment] || "смешанно"}</Badge>}
                  </div>
                  {t.description && <p>{t.description}</p>}
                  <Examples ids={t.comment_ids} />
                </div>
              ))}
            </div>
          )}

          <div className="grid-2">
            {ai.suggestions.length > 0 && (
              <div className="card">
                <h2>💡 Предложения</h2>
                {ai.suggestions.map((t, i) => (
                  <div className="report-item" key={i}>
                    <b>{t.title}</b> <Badge>{t.count}</Badge>
                    {t.description && <p>{t.description}</p>}
                    <Examples ids={t.comment_ids} />
                  </div>
                ))}
              </div>
            )}
            {ai.praise.length > 0 && (
              <div className="card">
                <h2>👍 Что нравится</h2>
                {ai.praise.map((t, i) => (
                  <div className="report-item" key={i}>
                    <b>{t.title}</b> <Badge>{t.count}</Badge>
                    <Examples ids={t.comment_ids} />
                  </div>
                ))}
              </div>
            )}
          </div>

          <div className="grid-2">
            {ai.risks.length > 0 && (
              <div className="card card-risk">
                <h2 className="row gap-sm"><Icon name="alert" className="text-orange" /> Риски</h2>
                <ul>{ai.risks.map((x, i) => <li key={i}>{x}</li>)}</ul>
              </div>
            )}
            {ai.recommendations.length > 0 && (
              <div className="card card-reco">
                <h2 className="row gap-sm"><Icon name="checkCircle" className="text-green" /> Рекомендации</h2>
                <ol>{ai.recommendations.map((x, i) => <li key={i}>{x}</li>)}</ol>
              </div>
            )}
          </div>

          <div className="muted small">
            Модель: {r.model} · токены: {r.prompt_tokens} + {r.completion_tokens}
            {r.cost_usd > 0 && ` · стоимость: $${r.cost_usd.toFixed(4)}`}
            {res?.chunks && res.chunks > 1 && ` · обработано частями: ${res.chunks}`} · авторы анонимизированы перед отправкой в ИИ (если включено в настройках)
          </div>
        </>
      )}
    </div>
  );
}
