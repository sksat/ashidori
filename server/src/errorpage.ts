// Error responses: JSON for API clients, as always, and an HTML page with a
// way forward for a browser that navigates to the URL (an unknown path, the
// admin page without a sign-in). The app, the viewer and the admin page
// fetch with no Accept header (or */*), so they keep getting the JSON.

import type { Context } from "hono";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import { base64UrlEncode, jsonError, randomBytes } from "./util";

/** The q-value of `type` ("text/html") in an Accept header: the most specific matching entry wins. */
function quality(accept: string, type: string): number {
  const [major] = type.split("/");
  let best = -1;
  let q = 0;
  for (const part of accept.split(",")) {
    const [range, ...params] = part.trim().toLowerCase().split(";");
    const r = range!.trim();
    const spec = r === type ? 3 : r === `${major}/*` ? 2 : r === "*/*" ? 1 : 0;
    if (spec === 0 || spec < best) continue;
    let value = 1;
    for (const p of params) {
      const m = /^\s*q\s*=\s*([0-9.]+)\s*$/.exec(p);
      if (m) value = Math.min(1, Math.max(0, Number(m[1]) || 0));
    }
    if (spec > best) {
      best = spec;
      q = value;
    } else q = Math.max(q, value);
  }
  return q;
}

/**
 * Whether the request is a browser navigation that wants a page: a GET or
 * HEAD whose Accept names text/html itself and ranks it above JSON. A
 * missing Accept, `*\/*` or `application/json` keeps the JSON.
 */
export function prefersHtml(req: Request): boolean {
  if (req.method !== "GET" && req.method !== "HEAD") return false;
  const accept = req.headers.get("Accept") ?? "";
  if (!/(^|,)\s*text\/html\s*(;|,|$)/i.test(accept)) return false;
  const html = quality(accept, "text/html");
  return html > 0 && html > quality(accept, "application/json");
}

interface Page {
  title: string;
  text: string;
  actions: Array<{ label: string; href: string }>;
  detail?: string;
}

const TIMELINE = { label: "タイムラインを開く", href: "/" };

function pageFor(status: number, error: string, path: string): Page {
  const again = { label: "もう一度開く", href: path };
  if (status === 404) return { title: "ページが見つかりません", text: "URL を確かめてください。", actions: [TIMELINE] };
  if (status === 401)
    return {
      title: "管理の画面にはサインインが必要です",
      text: "管理者としてサインインしてから開いてください。",
      actions: [{ label: "もう一度開く", href: "/admin/" }, TIMELINE],
    };
  if (status === 403 && error === "not an admin")
    return {
      title: "管理の権限がありません",
      text: "このアカウントは、このサーバの管理者に登録されていません。",
      actions: [{ label: "別のアカウントでサインイン", href: "/cdn-cgi/access/logout" }, TIMELINE],
    };
  if (status === 403)
    return {
      title: "サインインを確認できませんでした",
      text: "サーバの管理者に設定の確認を依頼してください。",
      actions: [{ label: "もう一度開く", href: "/admin/" }, TIMELINE],
      // The reason helps an operator fix the Access settings (auth.ts); it never holds request data.
      detail: error,
    };
  return { title: "サーバで問題が発生しました", text: "時間をおいて、もう一度開いてください。", actions: [again, TIMELINE] };
}

const esc = (s: string) =>
  s.replace(/[&<>"']/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[ch]!);

// The viewer's tokens (web/src/ui/styles.css), the few this page uses.
const LIGHT =
  "--bg:#f5f7f6;--surface:#ffffff;--line:#d3dad8;--line-strong:#8c9995;--fg:#161d1b;--muted:#4b5854;--primary:#00695c;--on-primary:#ffffff;--focus:#0b57d0;--bad:#b3261e;color-scheme:light";
const DARK =
  "--bg:#0f1413;--surface:#171d1c;--line:#2f3937;--line-strong:#5f6d69;--fg:#e1e8e6;--muted:#a8b5b1;--primary:#6fd8c6;--on-primary:#00382f;--focus:#8ab4ff;--bad:#ffa199;color-scheme:dark";

const STYLE = `:root{${LIGHT}}
@media (prefers-color-scheme:dark){:root:not([data-theme="light"]){${DARK}}}
:root[data-theme="dark"]{${DARK}}
*{box-sizing:border-box}
body{margin:0;min-height:100vh;display:grid;place-items:center;padding:24px 16px;background:var(--bg);color:var(--fg);font:14px/1.7 "Noto Sans JP","Hiragino Sans","Yu Gothic UI",system-ui,sans-serif;line-break:strict}
main{width:min(480px,100%);background:var(--surface);border:1px solid var(--line);border-radius:16px;padding:24px}
.code{margin:0;color:var(--muted);font-size:13px;font-variant-numeric:tabular-nums}
h1{margin:4px 0 8px;font-size:20px;line-height:1.4;text-wrap:balance}
p{margin:0}
.acts{display:flex;flex-wrap:wrap;gap:8px;margin-top:20px}
a{display:inline-flex;align-items:center;justify-content:center;min-height:44px;padding:8px 18px;border-radius:999px;border:1px solid var(--line-strong);color:var(--primary);font-weight:500;text-decoration:none}
a.primary{background:var(--primary);border-color:var(--primary);color:var(--on-primary)}
a:focus-visible{outline:2px solid var(--focus);outline-offset:2px}
small{display:block;margin-top:12px;color:var(--muted);font-family:"Roboto Mono",ui-monospace,monospace;overflow-wrap:anywhere}`;

// The viewer's explicit theme choice (localStorage "theme"), if any.
const THEME_JS = `try{var t=localStorage.getItem("theme");if(t==="light"||t==="dark")document.documentElement.setAttribute("data-theme",t)}catch(e){}`;

function html(c: Context, status: ContentfulStatusCode, error: string): Response {
  const p = pageFor(status, error, new URL(c.req.url).pathname);
  const nonce = base64UrlEncode(randomBytes(16));
  const actions = p.actions
    .map((a, i) => `<a${i === 0 ? ' class="primary"' : ""} href="${esc(a.href)}">${esc(a.label)}</a>`)
    .join("");
  c.header(
    "Content-Security-Policy",
    `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'nonce-${nonce}'; img-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'`,
  );
  c.header("Vary", "Accept");
  return c.html(
    `<!doctype html>
<html lang="ja"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="referrer" content="no-referrer"><meta name="color-scheme" content="light dark">
<title>${esc(p.title)}</title><link rel="icon" href="/favicon.svg" type="image/svg+xml">
<script nonce="${nonce}">${THEME_JS}</script><style nonce="${nonce}">${STYLE}</style></head>
<body><main><p class="code">HTTP ${status}</p><h1>${esc(p.title)}</h1><p>${esc(p.text)}</p>
<div class="acts">${actions}</div>${p.detail ? `<small>${esc(p.detail)}</small>` : ""}</main></body></html>`,
    status,
  );
}

/** The API (/v1, /basemap): always JSON, whatever the Accept. */
function isApiPath(path: string): boolean {
  return /^\/(v1|basemap)(\/|$)/.test(path);
}

/**
 * An error response: `{error}` with the status, as jsonError, or for a
 * browser navigation (prefersHtml) outside the API a page with the same status.
 */
export function errorResponse(c: Context, status: ContentfulStatusCode, error: string): Response {
  return prefersHtml(c.req.raw) && !isApiPath(new URL(c.req.url).pathname) ? html(c, status, error) : jsonError(c, status, error);
}
