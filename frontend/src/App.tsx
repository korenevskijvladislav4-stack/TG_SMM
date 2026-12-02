import { useEffect, useMemo, useState, type ReactNode } from "react";
import { Navigate, NavLink, Route, Routes, useLocation, useNavigate, useParams, useSearchParams } from "react-router-dom";
import { ROLE_LABELS, useAuth } from "./auth";
import CommandPalette from "./components/CommandPalette";
import { Icon, type IconName } from "./icons";
import { ChannelAvatar, ChannelsProvider, Loading, Menu, channelProblem, useChannels, useTheme } from "./ui";
import Login from "./pages/Login";
import ChangePassword from "./pages/ChangePassword";
import Dashboard from "./pages/Dashboard";
import Home from "./pages/Home";
import Channels from "./pages/Channels";
import ChannelView from "./pages/ChannelView";
import Posts from "./pages/Posts";
import PostEditor from "./pages/PostEditor";
import Comments from "./pages/Comments";
import Reports from "./pages/Reports";
import ReportView from "./pages/ReportView";
import Templates from "./pages/Templates";
import Users from "./pages/Users";
import Settings from "./pages/Settings";
import Audit from "./pages/Audit";

const isMac = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform);

function ChannelList({ onPick }: { onPick: () => void }) {
  const { data: channels } = useChannels();
  const { isAdmin } = useAuth();
  const [q, setQ] = useState("");
  const list = useMemo(
    () => (channels || []).filter((c) => !q || (c.title + " " + (c.username || "")).toLowerCase().includes(q.toLowerCase())),
    [channels, q],
  );
  if (!channels)
    return (
      <div className="side-empty stack-sm">
        {[0, 1, 2].map((i) => (
          <div key={i} className="row gap">
            <span className="skeleton" style={{ width: 36, height: 36, borderRadius: "50%" }} />
            <span className="skeleton grow" style={{ height: 12 }} />
          </div>
        ))}
      </div>
    );
  return (
    <>
      {channels.length > 6 && (
        <div className="side-search">
          <input placeholder="Фильтр каналов" value={q} onChange={(e) => setQ(e.target.value)} />
        </div>
      )}
      {channels.length === 0 && (
        <div className="side-empty">
          {isAdmin ? "Подключите первый канал, чтобы начать." : "У вас пока нет доступа к каналам — обратитесь к администратору."}
          {isAdmin && (
            <NavLink to="/channels?add=1" className="btn btn-primary btn-sm btn-block" onClick={onPick}>
              <Icon name="plus" size={14} /> Подключить канал
            </NavLink>
          )}
        </div>
      )}
      {list.map((c) => {
        const unread = c.stats?.new_comments || 0;
        return (
          <NavLink key={c.id} to={`/channels/${c.id}`} className={({ isActive }) => "side-channel" + (isActive ? " active" : "")} onClick={onPick}>
            <ChannelAvatar ch={c} size={36} />
            <span className="side-channel-body">
              <span className="side-channel-title">{c.title}</span>
              <span className="side-channel-sub">
                {channelProblem(c) ? (
                  <span className="side-warn">
                    <Icon name="alert" size={12} /> требует настройки
                  </span>
                ) : c.stats?.needs_reply ? (
                  `ждут ответа: ${c.stats.needs_reply}`
                ) : c.username ? (
                  `@${c.username}`
                ) : (
                  "приватный канал"
                )}
              </span>
            </span>
            {unread > 0 && <span className="side-count">{unread > 99 ? "99+" : unread}</span>}
          </NavLink>
        );
      })}
    </>
  );
}

function SideLink({ to, icon, label, badge, onClick, end = true }: { to: string; icon: IconName; label: string; badge?: number; onClick: () => void; end?: boolean }) {
  return (
    <NavLink to={to} end={end} className={({ isActive }) => "side-link" + (isActive ? " active" : "")} onClick={onClick}>
      <Icon name={icon} />
      {label}
      {!!badge && <span className="side-badge">{badge > 99 ? "99+" : badge}</span>}
    </NavLink>
  );
}

function Layout({ children }: { children: ReactNode }) {
  const { user, logout, isAdmin, canAny } = useAuth();
  const { data: channels } = useChannels();
  const { theme, setTheme } = useTheme();
  const [open, setOpen] = useState(false);
  const [palette, setPalette] = useState(false);
  const loc = useLocation();
  const nav = useNavigate();
  const close = () => setOpen(false);
  const flush = /^\/channels\/\d+/.test(loc.pathname);
  const totalNew = (channels || []).reduce((a, c) => a + (c.stats?.new_comments || 0), 0);
  const name = user?.display_name || user?.username || "";

  // горячие клавиши: Ctrl/⌘+K — палитра, N — новый пост
  useEffect(() => {
    const h = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setPalette((v) => !v);
        return;
      }
      const t = e.target as HTMLElement;
      const typing = t.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(t.tagName);
      if (!typing && !e.ctrlKey && !e.metaKey && !e.altKey && e.key.toLowerCase() === "n" && canAny("posts.write")) {
        const m = loc.pathname.match(/^\/channels\/(\d+)/);
        nav(`/posts/new${m ? `?channel_id=${m[1]}` : ""}`);
      }
    };
    window.addEventListener("keydown", h);
    return () => window.removeEventListener("keydown", h);
  }, [loc.pathname, nav, canAny]);

  return (
    <div className={"layout" + (open ? " nav-open" : "")}>
      <aside className="sidebar">
        <div className="side-top">
          <NavLink to="/" className="brand" onClick={close}>
            <span className="brand-logo">
              <Icon name="megaphone" size={15} strokeWidth={2.2} />
            </span>
            TG SMM
          </NavLink>
          {canAny("posts.write") && (
            <NavLink to="/posts/new" className="btn btn-primary btn-sm" onClick={close} title="Новый пост (N)">
              <Icon name="pencil" size={13} /> Пост
            </NavLink>
          )}
        </div>
        <button className="side-search-btn" onClick={() => setPalette(true)}>
          <Icon name="search" size={15} />
          Поиск и команды
          <span className="kbd">{isMac ? "⌘K" : "Ctrl K"}</span>
        </button>
        <nav className="side-links">
          <SideLink to="/" icon="home" label="Обзор" onClick={close} />
          {canAny("comments.read") && <SideLink to="/comments" icon="inbox" label="Входящие" badge={totalNew} onClick={close} />}
          {canAny("reports.read") && <SideLink to="/reports" icon="sparkles" label="ИИ-отчёты" onClick={close} />}
          {canAny("comments.moderate") && <SideLink to="/templates" icon="bookmark" label="Шаблоны ответов" onClick={close} />}
        </nav>
        <div className="side-section">
          <span>Каналы {channels && channels.length > 0 && <span className="muted">· {channels.length}</span>}</span>
          {isAdmin && (
            <NavLink to="/channels?add=1" className="side-add" title="Подключить канал" onClick={close}>
              <Icon name="plus" />
            </NavLink>
          )}
        </div>
        <div className="side-channels">
          <ChannelList onPick={close} />
          {channels && channels.length > 0 && (
            <NavLink to="/channels" end className={({ isActive }) => "side-manage" + (isActive ? " active" : "")} onClick={close}>
              <Icon name="grid" size={14} /> {isAdmin ? "Управление каналами" : "Все каналы"}
            </NavLink>
          )}
        </div>
        {isAdmin && (
          <nav className="side-links" style={{ borderTop: "1px solid var(--border)", paddingTop: 6 }}>
            <SideLink to="/users" icon="users" label="Пользователи и доступ" onClick={close} />
            <SideLink to="/settings" icon="sliders" label="Настройки" onClick={close} />
            <SideLink to="/audit" icon="history" label="Журнал действий" onClick={close} />
          </nav>
        )}
        <div className="sidebar-user">
          <Menu
            up
            align="left"
            trigger={(toggle) => (
              <button className="user-btn" onClick={toggle}>
                <span className="user-avatar">{name.slice(0, 1).toUpperCase()}</span>
                <span className="grow">
                  <div className="sidebar-user-name">{name}</div>
                  <div className="sidebar-user-role">{user?.role === "admin" ? ROLE_LABELS.admin : "Пользователь"}</div>
                </span>
                <Icon name="chevronDown" className="muted" />
              </button>
            )}
          >
            {(done) => (
              <>
                <div className="menu-label">Оформление</div>
                {(
                  [
                    ["light", "Светлая", "sun"],
                    ["dark", "Тёмная", "moon"],
                    ["system", "Как в системе", "sliders"],
                  ] as const
                ).map(([k, l, i]) => (
                  <button key={k} className="menu-item" onClick={() => setTheme(k)}>
                    <Icon name={i} /> <span className="grow">{l}</span> {theme === k && <Icon name="check" />}
                  </button>
                ))}
                <div className="menu-sep" />
                <button className="menu-item" onClick={() => { done(); close(); nav("/password"); }}>
                  <Icon name="key" /> Сменить пароль
                </button>
                <button className="menu-item" onClick={logout}>
                  <Icon name="logout" /> Выйти
                </button>
              </>
            )}
          </Menu>
        </div>
      </aside>
      <div className="main">
        <header className="topbar">
          <button className="btn-icon burger" onClick={() => setOpen(!open)} aria-label="Меню">
            <Icon name="menu" size={18} />
          </button>
          <b>TG SMM</b>
          <span className="spacer" />
          <button className="btn-icon" onClick={() => setPalette(true)} aria-label="Поиск">
            <Icon name="search" size={18} />
          </button>
        </header>
        <main className={"content" + (flush ? " content-flush" : "")} key={flush ? "channel" : loc.pathname}>
          {children}
        </main>
      </div>
      {open && <div className="nav-backdrop" onClick={close} />}
      {palette && <CommandPalette onClose={() => setPalette(false)} theme={theme} setTheme={setTheme} />}
    </div>
  );
}

function AdminOnly({ children }: { children: ReactNode }) {
  const { isAdmin } = useAuth();
  return isAdmin ? <>{children}</> : <Navigate to="/" replace />;
}

/** Старые ссылки вида /comments?channel_id=1 ведут во вкладку канала. */
function ToChannelTab({ tab, fallback }: { tab: string; fallback: ReactNode }) {
  const [sp] = useSearchParams();
  const ch = sp.get("channel_id");
  if (!ch) return <>{fallback}</>;
  const rest = new URLSearchParams(sp);
  rest.delete("channel_id");
  const s = rest.toString();
  return <Navigate to={`/channels/${ch}/${tab}${s ? "?" + s : ""}`} replace />;
}

function ChannelRedirect() {
  return <Navigate to={`/channels/${useParams().id}/feed`} replace />;
}

export default function App() {
  const { user, loading } = useAuth();
  useTheme();
  if (loading) return <Loading />;
  if (!user)
    return (
      <Routes>
        <Route path="*" element={<Login />} />
      </Routes>
    );
  if (user.must_change_password) return <ChangePassword forced />;
  return (
    <ChannelsProvider>
      <Layout>
        <Routes>
          <Route path="/" element={<Home />} />
          <Route path="/analytics" element={<Dashboard />} />
          <Route path="/channels" element={<Channels />} />
          <Route path="/channels/:id" element={<ChannelRedirect />} />
          <Route path="/channels/:id/:tab" element={<ChannelView />} />
          <Route path="/posts" element={<ToChannelTab tab="feed" fallback={<Posts />} />} />
          <Route path="/posts/new" element={<PostEditor />} />
          <Route path="/posts/:id" element={<PostEditor />} />
          <Route path="/comments" element={<ToChannelTab tab="comments" fallback={<Comments />} />} />
          <Route path="/reports" element={<ToChannelTab tab="reports" fallback={<Reports />} />} />
          <Route path="/reports/:id" element={<ReportView />} />
          <Route path="/templates" element={<Templates />} />
          <Route path="/password" element={<ChangePassword />} />
          <Route path="/users" element={<AdminOnly><Users /></AdminOnly>} />
          <Route path="/settings" element={<AdminOnly><Settings /></AdminOnly>} />
          <Route path="/audit" element={<AdminOnly><Audit /></AdminOnly>} />
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
      </Layout>
    </ChannelsProvider>
  );
}
