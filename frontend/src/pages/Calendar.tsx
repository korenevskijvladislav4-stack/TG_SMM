import { useMemo, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { qs } from "../api";
import { useAuth } from "../auth";
import { Icon } from "../icons";
import type { Channel, Page, Post } from "../types";
import { ErrorBox, POST_STATUS, plain, useFetch } from "../ui";

const DOW = ["Пн", "Вт", "Ср", "Чт", "Пт", "Сб", "Вс"];
const MAX_PER_DAY = 4;
const ymd = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
const postDate = (p: Post) => p.published_at || p.scheduled_at || p.created_at;

export default function Calendar({ ch }: { ch: Channel }) {
  const nav = useNavigate();
  const { can } = useAuth();
  const write = can(ch.id, "posts.write");
  const [month, setMonth] = useState(() => {
    const d = new Date();
    return new Date(d.getFullYear(), d.getMonth(), 1);
  });
  const [drafts, setDrafts] = useState(false);

  // сетка: с понедельника недели, в которой 1-е число, 6 недель
  const start = useMemo(() => {
    const s = new Date(month);
    s.setDate(1 - ((s.getDay() + 6) % 7));
    return s;
  }, [month]);
  const end = useMemo(() => {
    const e = new Date(start);
    e.setDate(e.getDate() + 42);
    return e;
  }, [start]);

  const statuses = drafts ? "published,scheduled,failed,draft" : "published,scheduled,failed";
  const { data, error } = useFetch<Page<Post>>(
    "/posts" + qs({ channel_id: ch.id, status: statuses, date_from: start.toISOString(), date_to: end.toISOString(), limit: 500 }),
  );

  const byDay = useMemo(() => {
    const m = new Map<string, Post[]>();
    for (const p of data?.items || []) {
      const k = ymd(new Date(postDate(p)));
      m.set(k, [...(m.get(k) || []), p]);
    }
    for (const list of m.values()) list.sort((a, b) => postDate(a).localeCompare(postDate(b)));
    return m;
  }, [data]);

  const days = Array.from({ length: 42 }, (_, i) => {
    const d = new Date(start);
    d.setDate(d.getDate() + i);
    return d;
  });
  const today = ymd(new Date());
  const shift = (n: number) => setMonth(new Date(month.getFullYear(), month.getMonth() + n, 1));
  const counts = (data?.items || []).reduce<Record<string, number>>((a, p) => ({ ...a, [p.status]: (a[p.status] || 0) + 1 }), {});

  return (
    <div className="cal">
      <div className="cal-head">
        <div className="cal-month">{month.toLocaleDateString("ru-RU", { month: "long", year: "numeric" })}</div>
        <div className="row gap-sm">
          <button className="btn btn-sm" onClick={() => shift(-1)} aria-label="Предыдущий месяц">
            <Icon name="chevronLeft" size={14} />
          </button>
          <button className="btn btn-sm" onClick={() => setMonth(new Date(new Date().getFullYear(), new Date().getMonth(), 1))}>
            Сегодня
          </button>
          <button className="btn btn-sm" onClick={() => shift(1)} aria-label="Следующий месяц">
            <Icon name="chevronRight" size={14} />
          </button>
        </div>
        <span className="spacer" />
        <div className="chips">
          {(["published", "scheduled", "failed"] as const).map((s) => (
            <span key={s} className="badge" style={{ background: "transparent" }}>
              <span className={`legend-dot fill-${POST_STATUS[s].color}`} /> {POST_STATUS[s].label}: {counts[s] || 0}
            </span>
          ))}
        </div>
        <label className="checkbox small">
          <input type="checkbox" checked={drafts} onChange={(e) => setDrafts(e.target.checked)} /> Черновики
        </label>
        {write && (
          <Link className="btn btn-sm btn-primary" to={`/posts/new?channel_id=${ch.id}`}>
            <Icon name="plus" size={14} /> Запланировать
          </Link>
        )}
      </div>
      <ErrorBox error={error} />
      <div className="cal-grid">
        {DOW.map((d) => (
          <div key={d} className="cal-dow">
            {d}
          </div>
        ))}
        {days.map((d) => {
          const k = ymd(d);
          const list = byDay.get(k) || [];
          const other = d.getMonth() !== month.getMonth();
          const past = k < today;
          return (
            <div key={k} className={"cal-day" + (other ? " other" : "") + (k === today ? " today" : "")}>
              <div className="cal-day-top">
                <span className="cal-num">{d.getDate()}</span>
                {write && !past && (
                  <button className="cal-add" title="Запланировать пост на этот день" onClick={() => nav(`/posts/new?channel_id=${ch.id}&date=${k}`)}>
                    <Icon name="plus" size={13} />
                  </button>
                )}
              </div>
              {list.slice(0, MAX_PER_DAY).map((p) => (
                <Link key={p.id} to={`/posts/${p.id}`} className={`cal-post ${p.status}`} title={plain(p.text).slice(0, 300)}>
                  <time>{new Date(postDate(p)).toLocaleTimeString("ru-RU", { hour: "2-digit", minute: "2-digit" })}</time>
                  <span className="clamp-1">{plain(p.text) || p.tg_media_note || "медиа"}</span>
                </Link>
              ))}
              {list.length > MAX_PER_DAY && <span className="cal-more">ещё {list.length - MAX_PER_DAY}</span>}
            </div>
          );
        })}
      </div>
    </div>
  );
}
