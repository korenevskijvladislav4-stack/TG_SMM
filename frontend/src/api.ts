export class ApiError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

type Opts = { method?: string; body?: unknown; form?: FormData; signal?: AbortSignal };

async function request<T>(path: string, opts: Opts = {}): Promise<T> {
  const headers: Record<string, string> = { "X-Requested-With": "tgsmm" };
  let body: BodyInit | undefined;
  if (opts.form) body = opts.form;
  else if (opts.body !== undefined) {
    headers["Content-Type"] = "application/json";
    body = JSON.stringify(opts.body);
  }
  const resp = await fetch("/api" + path, {
    method: opts.method || (body ? "POST" : "GET"),
    headers,
    body,
    credentials: "same-origin",
    signal: opts.signal,
  });
  if (resp.status === 401 && !path.startsWith("/auth/")) {
    window.dispatchEvent(new Event("tgsmm:unauthorized"));
  }
  const text = await resp.text();
  let data: any = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = text;
  }
  if (!resp.ok) {
    let msg = `Ошибка ${resp.status}`;
    if (data?.detail) {
      msg = Array.isArray(data.detail)
        ? data.detail.map((d: any) => `${(d.loc || []).slice(1).join(".")}: ${d.msg}`).join("; ")
        : String(data.detail);
    }
    throw new ApiError(resp.status, msg);
  }
  return data as T;
}

export const api = {
  get: <T,>(p: string, signal?: AbortSignal) => request<T>(p, { signal }),
  post: <T,>(p: string, body?: unknown) => request<T>(p, { method: "POST", body: body ?? {} }),
  put: <T,>(p: string, body?: unknown) => request<T>(p, { method: "PUT", body }),
  patch: <T,>(p: string, body?: unknown) => request<T>(p, { method: "PATCH", body }),
  del: <T,>(p: string) => request<T>(p, { method: "DELETE" }),
  upload: <T,>(p: string, form: FormData) => request<T>(p, { method: "POST", form }),
};

/** Загрузка файла с прогрессом (fetch не умеет отдавать прогресс отправки). */
export function uploadWithProgress<T>(path: string, form: FormData, onProgress: (pct: number) => void): Promise<T> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("POST", "/api" + path);
    xhr.withCredentials = true;
    xhr.setRequestHeader("X-Requested-With", "tgsmm");
    xhr.upload.onprogress = (e) => e.lengthComputable && onProgress(Math.round((e.loaded / e.total) * 100));
    xhr.onerror = () => reject(new ApiError(0, "Сеть недоступна"));
    xhr.onload = () => {
      let data: any = null;
      try {
        data = JSON.parse(xhr.responseText);
      } catch {
        data = xhr.responseText;
      }
      if (xhr.status >= 200 && xhr.status < 300) resolve(data as T);
      else {
        if (xhr.status === 401) window.dispatchEvent(new Event("tgsmm:unauthorized"));
        reject(new ApiError(xhr.status, data?.detail ? String(data.detail) : `Ошибка ${xhr.status}`));
      }
    };
    xhr.send(form);
  });
}

export function qs(params: Record<string, unknown>): string {
  const u = new URLSearchParams();
  Object.entries(params).forEach(([k, v]) => {
    if (v === undefined || v === null || v === "" || v === false) return;
    u.set(k, String(v));
  });
  const s = u.toString();
  return s ? "?" + s : "";
}
