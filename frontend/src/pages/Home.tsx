import { Link } from "react-router-dom";
import { useAuth } from "../auth";
import CommentCard from "../components/CommentCard";
import { Icon } from "../icons";
import type { UserRow } from "../types";
import {
  BarList,
  CATEGORY_COLORS,
  CATEGORY_LABELS,
  ChannelAvatar,
  Empty,
  ErrorBox,
  Loading,
  Stat,
  channelProblem,
  fmtDate,
  greeting,
  plain,
  useChannels,
  useFetch,
} from "../ui";
import { DailyChart, type Dash } from "./Dashboard";

function Setup({ dash }: { dash: Dash }) {
  const { isAdmin } = useAuth();
  const { data: channels } = useChannels();
  const { data: users } = useFetch<UserRow[]>(isAdmin ? "/users" : null);
  if (!isAdmin || !channels) return null;
  const first = channels[0];
  const steps = [
    { done: channels.length > 0, title: "Подключите канал", hint: "Добавьте бота администратором канала", to: "/channels?add=1" },
    {
      done: channels.some((c) => c.discussion_chat_id && c.bot_admin_in_discussion),
      title: "Включите сбор комментариев",
      hint: "Привяжите группу обсуждения и добавьте туда бота",
      to: first ? `/channels/${first.id}/settings` : "/channels",
    },
    { done: channels.some((c) => (c.stats?.posts || 0) > 0), title: "Опубликуйте первый пост", hint: "Редактор с предпросмотром и ИИ-помощником", to: first ? `/posts/new?channel_id=${first.id}` : "/posts/new" },
    { done: dash.ai_configured, title: "Подключите ИИ-аналитику", hint: "Ключ OpenRouter в .env", to: "/settings" },
    { done: (users?.length || 0) > 1, title: "Пригласите команду", hint: "Выдайте коллегам доступ к нужным каналам", to: "/users" },
  ];
  const done = steps.filter((s) => s.done).length;
  if (done === steps.length) return null;
  return (
    <div className="card">
      <div className="card-head">
        <h3>
          <Icon name="zap" className="text-violet" /> Первые шаги
        </h3>
        <span className="muted small">
          {done} из {steps.length}
        </span>
      </div>
      <div className="progress mb">
        <span style={{ width: `${(done / steps.length) * 100}%` }} />
      </div>
      <div className="setup">
        {steps.map((s) => (
          <Link key={s.title} to={s.to} className={"setup-item" + (s.done ? " done" : "")}>
            <span className="setup-check">
              <Icon name="check" size={13} strokeWidth={3} />
            </span>
            <span className="grow">
              <div className="setup-title">{s.title}</div>
              {!s.done && <div className="muted small">{s.hint}</div>}
            </span>
            {!s.done && <Icon name="chevronRight" className="muted" />}
          </Link>
        ))}
      </div>
    </div>
  );
}

export default function Home() {
  const { user, isAdmin, canAny } = useAuth();
  const { data, error, loading, setData } = useFetch<Dash>("/dashboard");
  const { data: channels } = useChannels();
  const chTitle = (id: number) => channels?.find((c) => c.id === id)?.title;

  if (loading && !data) return <Loading />;
  if (error) return <ErrorBox error={error} />;
  if (!data || !channels) return <Loading />;

  const t = channels.reduce(
    (a, c) => ({ new: a.new + (c.stats?.new_comments || 0), neg: a.neg + (c.stats?.negative_24h || 0), sched: a.sched + (c.stats?.scheduled || 0) }),
    { new: 0, neg: 0, sched: 0 },
  );
  const broken = channels.filter(channelProblem);
  const name = user?.display_name || user?.username;
  const summary =
    channels.length === 0
      ? "Давайте подключим первый канал."
      : t.new || data.needs_reply
        ? `${t.new ? `Новых комментариев: ${t.new}` : "Новых комментариев нет"}${data.needs_reply ? `, ждут ответа: ${data.needs_reply}` : ""}.`
        : "Всё спокойно — новых обращений нет.";

  return (
    <div className="stack" style={{ gap: 22 }}>
      <div className="hero">
        <div>
          <h1>
            {greeting()}, {name} 👋
          </h1>
          <div className="hero-sub">{summary}</div>
        </div>
        <div className="ph-actions">
          {canAny("reports.create") && channels.length > 0 && (
            <Link className="btn" to="/reports">
              <Icon name="sparkles" /> ИИ-сводка
            </Link>
          )}
          {canAny("posts.write") && (
            <Link className="btn btn-primary" to="/posts/new">
              <Icon name="pencil" /> Написать пост
            </Link>
          )}
        </div>
      </div>

      {!data.ai_configured && (
        <div className="alert alert-warn">
          <Icon name="sparkles" />
          <div>ИИ-аналитика выключена: задайте OPENROUTER_API_KEY в .env и перезапустите сервер.</div>
        </div>
      )}
      {broken.length > 0 && (
        <div className="alert alert-warn">
          <Icon name="alert" />
          <div className="grow">
            {broken.length === 1 ? (
              <>
                Канал <b>«{broken[0].title}»</b> требует настройки — без этого часть функций не работает.
              </>
            ) : (
              <>Каналов, требующих настройки: {broken.length}.</>
            )}
          </div>
          <Link to={`/channels/${broken[0].id}/settings`} className="btn btn-sm">
            Исправить
          </Link>
        </div>
      )}

      <div className="stats-row">
        <Stat icon="message" label="Комментариев за 24 ч" value={data.comments_24h} tone="blue" />
        <Stat icon="inbox" label="Новые, не просмотрены" value={t.new} tone="blue" to="/comments?status=new" />
        <Stat icon="reply" label="Ждут ответа (по ИИ)" value={data.needs_reply} tone="violet" to="/comments?needs_reply=1" />
        <Stat icon="frown" label="Негатив за 24 ч" value={t.neg} tone={t.neg ? "red" : undefined} to="/comments?sentiment=negative" />
        <Stat icon="clock" label="Запланировано постов" value={t.sched} tone="green" />
      </div>

      <div className="home-grid">
        <div className="stack">
          <div>
            <div className="card-head">
              <h3>
                <Icon name="megaphone" /> Каналы
              </h3>
              {channels.length > 0 && <Link to="/channels">Все каналы →</Link>}
            </div>
            <div className="channel-tiles">
              {channels.map((c) => (
                <Link key={c.id} to={`/channels/${c.id}`} className="ctile">
                  <div className="ctile-head">
                    <ChannelAvatar ch={c} size={38} />
                    <div className="grow" style={{ minWidth: 0 }}>
                      <div className="ctile-title">{c.title}</div>
                      <div className="muted small">
                        {channelProblem(c) ? <span className="text-orange">требует настройки</span> : c.username ? `@${c.username}` : "приватный"}
                      </div>
                    </div>
                    {(c.stats?.new_comments || 0) > 0 && <span className="side-count">{c.stats!.new_comments}</span>}
                  </div>
                  <div className="ctile-stats">
                    <div className="ctile-stat">
                      <b>{c.stats?.comments_24h ?? 0}</b>
                      <span>комм. 24ч</span>
                    </div>
                    <div className="ctile-stat">
                      <b className={c.stats?.needs_reply ? "text-violet" : ""}>{c.stats?.needs_reply ?? 0}</b>
                      <span>ждут ответа</span>
                    </div>
                    <div className="ctile-stat">
                      <b>{c.stats?.scheduled ?? 0}</b>
                      <span>в плане</span>
                    </div>
                  </div>
                </Link>
              ))}
              {isAdmin && (
                <Link to="/channels?add=1" className="ctile ctile-new">
                  <Icon name="plus" size={22} />
                  Подключить канал
                </Link>
              )}
              {!isAdmin && channels.length === 0 && <Empty icon="lock" title="Нет доступных каналов">Попросите администратора выдать доступ.</Empty>}
            </div>
          </div>

          {channels.length > 0 && (
            <div className="card">
              <div className="card-head">
                <h3>
                  <Icon name="chart" /> Комментарии за 14 дней
                </h3>
                <Link to="/analytics">Подробнее →</Link>
              </div>
              <DailyChart data={data.daily} />
              <div className="legend">
                <span className="legend-dot fill-violet" style={{ background: "var(--primary)" }} /> всего <span className="legend-dot fill-red" /> негатив
              </div>
            </div>
          )}

          {channels.length > 0 && (
            <div className="card">
              <div className="card-head">
                <h3>
                  <Icon name="reply" /> Требуют ответа
                </h3>
                <Link to="/comments?needs_reply=1">Все →</Link>
              </div>
              {data.urgent.length === 0 ? (
                <Empty icon="checkCircle" title="Все ответы даны">
                  Комментариев, ожидающих ответа, нет.
                </Empty>
              ) : (
                data.urgent.slice(0, 5).map((c) => (
                  <CommentCard
                    key={c.id}
                    c={c}
                    channelTitle={chTitle(c.channel_id)}
                    onChange={(n) => setData({ ...data, urgent: data.urgent.filter((x) => x.id !== c.id || (n && n.status !== "answered")) })}
                  />
                ))
              )}
            </div>
          )}
        </div>

        <div className="stack">
          <Setup dash={data} />
          <div className="card">
            <div className="card-head">
              <h3>
                <Icon name="calendar" /> Ближайшие публикации
              </h3>
            </div>
            {data.scheduled.length === 0 ? (
              <Empty icon="clock">Запланированных постов нет</Empty>
            ) : (
              data.scheduled.map((p) => (
                <Link to={`/posts/${p.id}`} key={p.id} className="list-item">
                  <div className="row gap-sm small">
                    <Icon name="clock" size={13} className="muted" />
                    <b>{fmtDate(p.scheduled_at)}</b>
                    <span className="muted clamp-1">{chTitle(p.channel_id)}</span>
                  </div>
                  <div className="clamp-2 mt-sm">{plain(p.text) || "[медиа]"}</div>
                </Link>
              ))
            )}
          </div>
          <div className="card">
            <div className="card-head">
              <h3>
                <Icon name="sparkles" /> ИИ-отчёты
              </h3>
              <Link to="/reports">Все →</Link>
            </div>
            {data.reports.length === 0 ? (
              <Empty icon="sparkles">
                Сводок пока нет.
                {canAny("reports.create") && channels.length > 0 && (
                  <div className="mt-sm">
                    <Link to="/reports">Сформировать первую →</Link>
                  </div>
                )}
              </Empty>
            ) : (
              data.reports.map((r) => (
                <Link to={`/reports/${r.id}`} key={r.id} className="list-item">
                  <div className="row gap-sm small">
                    <b>{r.channel_title}</b>
                    <span className="muted">{fmtDate(r.created_at)}</span>
                  </div>
                  <div className="muted small clamp-2 mt-sm">{r.summary}</div>
                </Link>
              ))
            )}
          </div>
          {Object.keys(data.by_category_7d).length > 0 && (
            <div className="card">
              <h3>Темы обращений за 7 дней</h3>
              <BarList data={data.by_category_7d} labels={CATEGORY_LABELS} colors={CATEGORY_COLORS} />
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
