import { Hono } from "hono";
import { parseCertFingerprints } from "./config";
import type { AppEnv } from "./env";
import { QR_SCRIPT } from "./qr";
import { base64UrlEncode, randomBytes } from "./util";

// Registration links (docs/sync-protocol.md, "Registration links"):
//   https://<server>/pair#c=<CODE>    a pairing code: add a device to a user
//   https://<server>/pair#i=<INVITE>  an invite: register a new user
// The code is in the fragment, which a browser never sends, so this route
// never sees it: the page reads it client-side, and accepts exactly these two
// fragments. With the app installed and the link verified (App Links),
// Android opens the app directly and this page is not loaded at all. Opened
// elsewhere (e.g. on a PC), the page shows the link as a QR code for the app
// to scan.

/** The app's package, the target of the App Links statement. */
export const ANDROID_PACKAGE = "net.sksat.ashidori";

export const RELEASES_URL = "https://github.com/sksat/ashidori/releases";

/** The fragments the page accepts; the same grammar as the app's PairLink. */
export const PAIR_FRAGMENT_RE = "/^#c=([0-9ABCDEFGHJKMNPQRSTVWXYZ]{8})$/";
export const INVITE_FRAGMENT_RE = "/^#i=([0-9ABCDEFGHJKMNPQRSTVWXYZ]{16})$/";

export const pair = new Hono<AppEnv>();

/**
 * The page's colours: the viewer's tokens (server/web/src/ui/styles.css), so
 * that /pair looks like the rest of the site in both themes. The page reads
 * the viewer's theme choice (localStorage "theme") itself.
 */
const PAIR_CSS = `
:root{--bg:#f5f7f6;--surface:#fff;--surface2:#edf0ef;--line:#d3dad8;--line-strong:#8c9995;--fg:#161d1b;--muted:#4b5854;
--primary:#00695c;--on-primary:#fff;--primary-c:#b9ece3;--on-primary-c:#00201c;--bad:#b3261e;--bad-c:#fbe1de;--focus:#0b57d0;
--sans:"Noto Sans JP","Hiragino Sans","Yu Gothic UI",system-ui,sans-serif;--mono:"Roboto Mono",ui-monospace,"SFMono-Regular",Menlo,monospace;color-scheme:light}
@media (prefers-color-scheme:dark){:root:not([data-theme="light"]){--bg:#0f1413;--surface:#171d1c;--surface2:#1e2524;--line:#2f3937;--line-strong:#5f6d69;
--fg:#e1e8e6;--muted:#a8b5b1;--primary:#6fd8c6;--on-primary:#00382f;--primary-c:#0f4f46;--on-primary-c:#b9ece3;--bad:#ffa199;--bad-c:#4a1a19;--focus:#8ab4ff;color-scheme:dark}}
:root[data-theme="dark"]{--bg:#0f1413;--surface:#171d1c;--surface2:#1e2524;--line:#2f3937;--line-strong:#5f6d69;
--fg:#e1e8e6;--muted:#a8b5b1;--primary:#6fd8c6;--on-primary:#00382f;--primary-c:#0f4f46;--on-primary-c:#b9ece3;--bad:#ffa199;--bad-c:#4a1a19;--focus:#8ab4ff;color-scheme:dark}
*{box-sizing:border-box}
body{margin:0;background:var(--bg);color:var(--fg);font:14px/1.7 var(--sans);line-break:strict;overflow-wrap:break-word}
[hidden]{display:none!important}
:focus-visible{outline:2px solid var(--focus);outline-offset:2px}
a{color:var(--primary);text-underline-offset:3px}
.top{background:var(--surface);border-bottom:1px solid var(--line)}
.top div{max-width:1040px;margin:0 auto;padding:6px 16px;min-height:56px;display:flex;align-items:center;gap:8px;font-weight:500;overflow-wrap:anywhere}
.top svg{width:18px;height:18px;flex:none;fill:none;stroke:var(--primary);stroke-width:2;stroke-linecap:round;stroke-linejoin:round}
main{max-width:1040px;margin:0 auto;padding:24px 16px 48px;display:flex;flex-direction:column;gap:16px}
h1{margin:0;font-size:24px;line-height:1.4}
h2{margin:0;font-size:16px;line-height:1.4}
p{margin:0}
.card{background:var(--surface);border:1px solid var(--line);border-radius:16px;padding:20px;display:flex;flex-direction:column;gap:12px}
.kv{display:grid;grid-template-columns:auto minmax(0,1fr);gap:4px 16px;margin:0}
.kv dt{color:var(--muted)}
.kv dd{margin:0;min-width:0;overflow-wrap:anywhere}
.code{display:inline-block;white-space:nowrap;font:600 30px var(--mono);letter-spacing:.14em;font-variant-numeric:tabular-nums;padding:6px 14px;border-radius:12px;background:var(--surface2)}
#ok{display:flex;flex-direction:column;gap:16px}
.ways{display:grid;gap:16px;grid-template-columns:minmax(0,1fr);align-items:start}
@media (min-width:760px){.ways{grid-template-columns:minmax(0,1fr) minmax(0,1fr)}}
#qr svg{display:block;width:min(220px,100%);height:auto;aspect-ratio:1;border-radius:8px}
.btn{display:inline-flex;align-items:center;justify-content:center;min-height:44px;padding:8px 20px;border-radius:999px;font-weight:500;text-decoration:none;border:1px solid var(--line-strong);color:var(--primary);align-self:flex-start}
.muted{color:var(--muted)}
.bad{display:flex;gap:12px;align-items:flex-start;background:var(--bad-c);border-radius:14px;padding:16px}
@media (max-width:759px){
 /* At phone width this page is usually open on the phone that has the app: opening it comes first. */
 .open{order:-1}
 .open .btn{background:var(--primary);color:var(--on-primary);border-color:var(--primary)}
 #qr svg{width:min(180px,100%)}
 .code{font-size:24px;padding:4px 10px}
}
`;

const PIN_SVG = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 22s7-7.5 7-13a7 7 0 0 0-14 0c0 5.5 7 13 7 13zM12 11.5a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5z"/></svg>`;

pair.get("/", (c) => {
  const nonce = base64UrlEncode(randomBytes(16));
  c.header(
    "Content-Security-Policy",
    `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'nonce-${nonce}'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'`,
  );
  return c.html(`<!doctype html>
<html lang="ja"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="color-scheme" content="light dark">
<title>端末の登録</title>
<script nonce="${nonce}">try{const t=localStorage.getItem("theme");if(t==="light"||t==="dark")document.documentElement.setAttribute("data-theme",t)}catch{}</script>
<style nonce="${nonce}">${PAIR_CSS}</style></head><body>
<header class="top"><div>${PIN_SVG}<span id="host"></span></div></header>
<main>
<h1 id="title">端末の登録</h1>
<div id="ok" hidden>
<section class="card" aria-labelledby="title">
<dl class="kv"><dt>登録先のサーバ</dt><dd id="server"></dd>
<dt id="code-dt" hidden>ペアリングコード</dt><dd id="code-dd" hidden><span id="code" class="code"></span></dd>
<dt>有効期間</dt><dd id="valid"></dd></dl>
<p id="note" class="muted"></p>
</section>
<div class="ways">
<section class="card qr-way" aria-labelledby="qr-h">
<h2 id="qr-h">スマートフォンのアプリで読み取る</h2>
<p>アプリの「設定」›「サーバ同期」›「QR コードを読み取る」で読み取ります。</p>
<div id="qr"></div>
</section>
<section class="card open" aria-labelledby="open-h">
<h2 id="open-h">この端末でアプリを開く</h2>
<a id="open" class="btn" href="#">アプリで開く</a>
</section>
</div>
</div>
<div id="bad" class="bad" role="alert" hidden><p>このリンクは正しくありません。発行元で登録リンクを発行し直してください。</p></div>
<section class="card" aria-labelledby="noapp-h">
<h2 id="noapp-h">アプリがない場合</h2>
<p><a href="${RELEASES_URL}">GitHub のリリースページ</a>から APK を入手してインストールし、このページを再度開きます。<span id="manual">アプリの「設定」›「サーバ同期」で、サーバの URL とペアリングコードを入力しても登録できます。</span></p>
</section>
</main>
<script nonce="${nonce}">${QR_SCRIPT}</script>
<script nonce="${nonce}">
const $ = (id) => document.getElementById(id);
$("host").textContent = location.hostname;
const c = ${PAIR_FRAGMENT_RE}.exec(location.hash);
const i = ${INVITE_FRAGMENT_RE}.exec(location.hash);
if (c || i) {
  const code = (c || i)[1];
  const key = c ? "c" : "i";
  $("server").textContent = location.origin;
  if (c) {
    $("title").textContent = "この端末を追加";
    document.title = "この端末を追加";
    $("code").textContent = code.slice(0, 4) + "-" + code.slice(4);
    $("code-dt").hidden = false;
    $("code-dd").hidden = false;
    $("valid").textContent = "発行から 10 分、1 回限り";
    $("note").textContent = "登録の後、アプリで復旧コードを入力します。";
  } else {
    $("title").textContent = "新しく登録";
    document.title = "新しく登録（招待）";
    $("valid").textContent = "招待の期限まで、1 回限り";
    $("manual").hidden = true;
    $("note").textContent = "アプリで登録先を確認してから、ユーザー名を決めて登録します。";
  }
  $("open").href = "ashidori://pair?server=" + encodeURIComponent(location.origin) + "&" + key + "=" + code;
  showQr($("qr"), location.origin + "/pair#" + key + "=" + code);
  $("ok").hidden = false;
} else {
  $("bad").hidden = false;
}
</script></body></html>`);
});

/**
 * Digital Asset Links for App Links: lets the app open https://<host>/pair.
 * The fingerprints come from ANDROID_CERT_SHA256; empty (or invalid, which
 * the deploy workflow refuses) serves `[]`, and the links then open this
 * server's /pair page in the browser.
 */
export function assetLinks(env: { ANDROID_CERT_SHA256?: string }): unknown[] {
  const fingerprints = parseCertFingerprints(env.ANDROID_CERT_SHA256);
  if (fingerprints === null) {
    console.error("ANDROID_CERT_SHA256 is invalid; serving no asset links");
    return [];
  }
  if (fingerprints.length === 0) return [];
  return [
    {
      relation: ["delegate_permission/common.handle_all_urls"],
      target: { namespace: "android_app", package_name: ANDROID_PACKAGE, sha256_cert_fingerprints: fingerprints },
    },
  ];
}
