import { useEffect } from "react";
import { Link, NavLink, Navigate, useParams } from "react-router-dom";
import { ROLE_LABELS, useAuth } from "../auth";
import { Icon, type IconName } from "../icons";
import type { Channel } from "../types";
import { Badge, ChannelAvatar, ErrorBox, Loading, channelProblem, useChannels, useFetch } from "../ui";
import Calendar from "./Calendar";
import ChannelSettings from "./ChannelSettings";
import Comments from "./Comments";
import Dashboard from "./Dashboard";
import Feed from "./Feed";
import Reports from "./Reports";

const TABS: { key: string; label: string; icon: IconName; perm: "posts.read" | "comments.read" | "reports.read" | null }[] = [
  { key: "feed", label: "Лента", icon: "feed", perm: "posts.read" },
  { key: "calendar", label: "Календарь", icon: "calendar", perm: "posts.read" },
  { key: "comments", label: "Комментарии", icon: "message", perm: "comments.read" },
  { key: "analytics", label: "Аналитика", icon: "chart", perm: "comments.read" },
  { key: "reports", label: "ИИ-отчёты", icon: "sparkles", perm: "reports.read" },
  { key: "settings", label: "Настройки", icon: "sliders", perm: null },
];

export default function ChannelView() {
  const { id: rawId, tab = "feed" } = useParams();
  const id = Number(rawId);
  const { can } = useAuth();
  const channels = useChannels();
  const { data: ch, error, setData, reload } = useFetch<Channel>(`/channels/${id}`);

  // счётчики в шапке и сайдбаре держим одинаковыми
  const listed = channels.data?.find((c) => c.id === id);
  useEffect(() => {
    if (listed && ch && listed.stats?.new_comments !== ch.stats?.new_comments) reload();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [listed?.stats?.new_comments]);

  if (error)
    return (
      <div className="cv-pad">
        <ErrorBox error={error} />
      </div>
    );
  if (!ch) return <Loading />;

  const tabs = TABS.filter((t) => !t.perm || can(id, t.perm));
  if (!tabs.some((t) => t.key === tab)) return <Navigate to={`/channels/${id}/${tabs[0].key}`} replace />;

  const newCount = ch.stats?.new_comments || 0;
  const body = (() => {
    switch (tab) {
      case "feed":
        return <Feed ch={ch} />;
      case "calendar":
        return <Calendar ch={ch} />;
      case "comments":
        return <Comments fixedChannel={id} />;
      case "analytics":
        return <Dashboard fixedChannel={id} />;
      case "reports":
        return <Reports fixedChannel={id} />;
      default:
        return <ChannelSettings ch={ch} setData={setData} />;
    }
  })();

  return (
    <div className="cv">
      <header className="cv-head">
        <ChannelAvatar ch={ch} size={46} />
        <div className="grow" style={{ minWidth: 0 }}>
          <div className="cv-title">
            {ch.title}
            {ch.status === "disconnected" ? (
              <Badge color="red">
                <span className="dot" /> Бот без прав
              </Badge>
            ) : channelProblem(ch) ? (
              <Badge color="orange">
                <span className="dot" /> Требует настройки
              </Badge>
            ) : (
              <Badge color="green">
                <span className="dot" /> Подключён
              </Badge>
            )}
          </div>
          <div className="cv-meta">
            {ch.username ? (
              <a href={`https://t.me/${ch.username}`} target="_blank" rel="noreferrer" className="row gap-sm">
                @{ch.username} <Icon name="external" size={12} />
              </a>
            ) : (
              <span className="row gap-sm">
                <Icon name="lock" size={12} /> приватный канал
              </span>
            )}
            <span className="sep">•</span>
            {ch.discussion_title ? (
              <span className="row gap-sm">
                <Icon name="message" size={12} /> {ch.discussion_title}
              </span>
            ) : (
              <Link to={`/channels/${id}/settings`} className="text-orange row gap-sm">
                <Icon name="alert" size={12} /> нет группы обсуждения
              </Link>
            )}
            {ch.my_role && (
              <>
                <span className="sep">•</span>
                <span className="row gap-sm">
                  <Icon name="shield" size={12} /> {ROLE_LABELS[ch.my_role]}
                </span>
              </>
            )}
          </div>
        </div>
        {can(id, "posts.write") && (
          <Link className="btn btn-primary" to={`/posts/new?channel_id=${id}`} title="Новый пост (N)">
            <Icon name="pencil" size={14} /> <span className="hide-mobile">Новый пост</span>
          </Link>
        )}
      </header>
      <nav className="cv-tabs">
        {tabs.map((t) => (
          <NavLink key={t.key} to={`/channels/${id}/${t.key}`} className={({ isActive }) => "cv-tab" + (isActive ? " active" : "")}>
            <Icon name={t.icon} size={15} />
            {t.label}
            {t.key === "comments" && newCount > 0 && <span className="cv-tab-count">{newCount}</span>}
            {t.key === "settings" && channelProblem(ch) && <span className="cv-tab-dot" />}
          </NavLink>
        ))}
      </nav>
      <div className={"cv-body" + (tab === "feed" ? " cv-body-feed" : "")} key={tab}>
        {body}
      </div>
    </div>
  );
}
