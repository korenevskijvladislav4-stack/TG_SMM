import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from "react";
import { api } from "./api";
import type { AnyRole, Me } from "./types";

export type Perm =
  | "posts.read"
  | "posts.write"
  | "comments.read"
  | "comments.moderate"
  | "reports.read"
  | "reports.create";

// Должно совпадать с backend/app/security.py
const PERMS: Record<string, Perm[]> = {
  editor: ["posts.read", "posts.write", "comments.read", "comments.moderate", "reports.read", "reports.create"],
  moderator: ["posts.read", "comments.read", "comments.moderate", "reports.read", "reports.create"],
  viewer: ["posts.read", "comments.read", "reports.read"],
};

export const ROLE_LABELS: Record<AnyRole, string> = {
  admin: "Администратор",
  editor: "Редактор",
  moderator: "Модератор",
  viewer: "Наблюдатель",
};

export const ROLE_HINTS: Record<string, string> = {
  editor: "Посты (создание, публикация, редактирование, удаление) + комментарии + ИИ-отчёты",
  moderator: "Комментарии (ответы, статусы, удаление, бан) + ИИ-отчёты. Без публикации постов",
  viewer: "Только просмотр постов, комментариев и отчётов",
};

interface AuthCtx {
  user: Me | null;
  loading: boolean;
  refresh: () => Promise<void>;
  setUser: (u: Me | null) => void;
  logout: () => Promise<void>;
  can: (channelId: number | null | undefined, perm: Perm) => boolean;
  canAny: (perm: Perm) => boolean;
  isAdmin: boolean;
}

const Ctx = createContext<AuthCtx>(null as unknown as AuthCtx);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<Me | null>(null);
  const [loading, setLoading] = useState(true);

  const refresh = useCallback(async () => {
    try {
      setUser(await api.get<Me>("/auth/me"));
    } catch {
      setUser(null);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    refresh();
    const onUnauth = () => setUser(null);
    window.addEventListener("tgsmm:unauthorized", onUnauth);
    return () => window.removeEventListener("tgsmm:unauthorized", onUnauth);
  }, [refresh]);

  const logout = async () => {
    await api.post("/auth/logout").catch(() => undefined);
    setUser(null);
  };

  const can = (channelId: number | null | undefined, perm: Perm) => {
    if (!user) return false;
    if (user.role === "admin") return true;
    if (!channelId) return false;
    const role = user.channel_roles[String(channelId)];
    return !!role && (PERMS[role] || []).includes(perm);
  };

  const canAny = (perm: Perm) => {
    if (!user) return false;
    if (user.role === "admin") return true;
    return Object.values(user.channel_roles).some((r) => (PERMS[r] || []).includes(perm));
  };

  return (
    <Ctx.Provider value={{ user, loading, refresh, setUser, logout, can, canAny, isAdmin: user?.role === "admin" }}>
      {children}
    </Ctx.Provider>
  );
}

export const useAuth = () => useContext(Ctx);
