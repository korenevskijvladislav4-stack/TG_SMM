export type ChannelRole = "editor" | "moderator" | "viewer";
export type AnyRole = ChannelRole | "admin";

export interface Me {
  id: number;
  username: string;
  display_name: string | null;
  role: "admin" | "user";
  must_change_password: boolean;
  channel_roles: Record<string, AnyRole>;
}

export interface ReadinessItem {
  key: string;
  ok: boolean;
  required: boolean;
  title: string;
  hint: string;
}

export interface ChannelStats {
  posts: number;
  scheduled: number;
  comments_24h: number;
  new_comments: number;
  needs_reply: number;
  negative_24h: number;
}

export interface Channel {
  id: number;
  tg_chat_id: number;
  title: string;
  username: string | null;
  status: "active" | "pending" | "disconnected";
  my_role: AnyRole | null;
  bot_is_admin: boolean;
  can_post: boolean;
  can_edit: boolean;
  can_delete: boolean;
  discussion_chat_id: number | null;
  discussion_title: string | null;
  bot_in_discussion: boolean;
  bot_admin_in_discussion: boolean;
  can_delete_comments: boolean;
  can_ban_users: boolean;
  ai_context: string;
  auto_report_daily: boolean;
  last_checked_at: string | null;
  last_error: string | null;
  created_at: string;
  readiness: ReadinessItem[];
  stats: ChannelStats | null;
}

export interface BotInfo {
  configured: boolean;
  ok?: boolean;
  error?: string;
  id?: number;
  username?: string;
  name?: string;
  can_read_all_group_messages?: boolean;
  mode: string;
  running?: boolean;
  last_error?: string | null;
  last_update_at?: string | null;
  add_to_channel_url?: string;
  add_to_group_url?: string;
}

export interface MediaItem {
  media_id: number;
  kind: "photo" | "video" | "animation" | "document" | "audio";
  filename: string;
  size: number;
  mime: string;
  url: string;
}

export interface PostButton {
  text: string;
  url: string;
}

export type PostStatus = "draft" | "scheduled" | "publishing" | "published" | "failed" | "deleted";

export interface Post {
  id: number;
  channel_id: number;
  status: PostStatus;
  source: "app" | "telegram";
  text: string;
  media: MediaItem[];
  buttons: PostButton[][];
  disable_notification: boolean;
  protect_content: boolean;
  disable_link_preview: boolean;
  scheduled_at: string | null;
  published_at: string | null;
  tg_message_id: number | null;
  tg_media_note: string | null;
  reactions: Record<string, number>;
  error: string | null;
  comments_count: number;
  has_discussion: boolean;
  created_by: string | null;
  created_at: string;
  updated_at: string;
}

export interface CommentAI {
  category: string | null;
  sentiment: "positive" | "neutral" | "negative" | null;
  toxic: boolean | null;
  needs_reply: boolean | null;
  priority: "low" | "medium" | "high" | null;
  summary: string | null;
}

export type CommentStatus = "new" | "read" | "answered" | "ignored" | "deleted";

export interface Comment {
  id: number;
  channel_id: number;
  post_id: number | null;
  post_snippet: string | null;
  message_id: number;
  chat_id: number;
  thread_id: number | null;
  reply_to_message_id: number | null;
  author_id: number | null;
  author_name: string;
  author_username: string | null;
  is_ours: boolean;
  text: string;
  media_type: string | null;
  date: string;
  edited_at: string | null;
  status: CommentStatus;
  answered_by: string | null;
  ai: CommentAI | null;
  link: string | null;
}

export interface Page<T> {
  total: number;
  items: T[];
}

export interface ReportItemBase {
  count: number;
  comment_ids: number[];
}

export interface ReportResult {
  stats: {
    total: number;
    unique_authors: number;
    by_category: Record<string, number>;
    by_sentiment: Record<string, number>;
    needs_reply: number;
    high_priority: number;
    toxic: number;
    answered: number;
    top_posts: { post_id: number; comments: number; title: string }[];
  };
  ai: {
    summary: string;
    mood: string;
    topics: (ReportItemBase & { title: string; description?: string; sentiment?: string })[];
    complaints: (ReportItemBase & { title: string; description?: string; severity?: string; suggested_action?: string })[];
    questions: (ReportItemBase & { question: string; suggested_answer?: string })[];
    suggestions: (ReportItemBase & { title: string; description?: string })[];
    praise: (ReportItemBase & { title: string })[];
    risks: string[];
    recommendations: string[];
  };
  chunks?: number;
}

export interface Report {
  id: number;
  channel_id: number;
  channel_title: string;
  post_id: number | null;
  post_title: string | null;
  period_from: string;
  period_to: string;
  status: "pending" | "running" | "done" | "failed";
  is_auto: boolean;
  model: string;
  comments_count: number;
  error: string | null;
  prompt_tokens: number;
  completion_tokens: number;
  cost_usd: number;
  created_by: string | null;
  created_at: string;
  finished_at: string | null;
  summary: string;
  result?: ReportResult;
  categories?: Record<string, string>;
}

export interface UserRow {
  id: number;
  username: string;
  display_name: string | null;
  role: "admin" | "user";
  is_active: boolean;
  must_change_password: boolean;
  created_at: string;
  last_login_at: string | null;
  access: { channel_id: number; role: ChannelRole }[];
  temp_password?: string | null;
}
