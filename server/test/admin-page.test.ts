import { env } from "cloudflare:workers";
import { afterEach, describe, expect, it, vi } from "vitest";
import { adminCsp } from "../src/admin";
import { prefersHtml } from "../src/errorpage";
import { viewerCsp } from "../src/viewer";
import { accessCall, ADMIN_ASSETS, ADMIN_DEV_TOKEN, adminCall, BASE, call, makeAccessJwt, mockAccessCerts, newDevice } from "./helpers";

afterEach(() => {
  vi.restoreAllMocks();
});

/** The Static Assets binding of wrangler.jsonc (web/dist, built before the tests). */
const assets = (env as unknown as { ASSETS?: Fetcher }).ASSETS;

const NAV = "text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8";
const admin = { Authorization: `Bearer ${ADMIN_DEV_TOKEN}` };

describe("admin page at /admin/", () => {
  it("is served from the built files, behind the admin's sign-in, with its own CSP", async () => {
    const res = await call("/admin/", { headers: admin }, ADMIN_ASSETS);
    expect(res.status).toBe(200);
    expect(res.headers.get("Content-Type")).toMatch(/text\/html/);
    const csp = res.headers.get("Content-Security-Policy")!;
    expect(csp).toBe(adminCsp(BASE));
    expect(csp).toContain(`script-src ${BASE}/admin/assets/;`);
    expect(csp).toContain("connect-src 'self'");
    expect(csp).not.toContain("unsafe-inline");
    expect(res.headers.get("Cache-Control")).toBe("no-cache");
    // Without the trailing slash too.
    expect((await call("/admin", { headers: admin }, ADMIN_ASSETS)).status).toBe(200);
    // Its scripts, privately cached.
    const js = await call("/admin/assets/index-abc.js", { headers: admin }, ADMIN_ASSETS);
    expect(js.status).toBe(200);
    expect(js.headers.get("Cache-Control")).toBe("private, max-age=31536000, immutable");
    expect((await call("/admin/assets/nope.js", { headers: admin }, ADMIN_ASSETS)).status).toBe(404);
  });

  it("is not served without a sign-in, nor its scripts", async () => {
    for (const path of ["/admin/", "/admin/assets/index-abc.js", "/admin/settings"]) {
      expect((await call(path, {}, { ...ADMIN_ASSETS, ALLOW_DEV_ADMIN: "false" })).status, path).toBe(401);
    }
  });

  it("keeps the admin scripts out of the viewer's CSP, and the viewer's out of the admin's", () => {
    expect(viewerCsp(BASE)).not.toContain("/admin/");
    expect(adminCsp(BASE)).not.toMatch(new RegExp(`script-src[^;]*${BASE}/assets/`));
  });

  it("reports who is signed in, by Access or the dev token", async () => {
    await mockAccessCerts();
    const viaAccess = await accessCall(await makeAccessJwt(), "/admin/settings");
    expect(((await viaAccess.json()) as { admin: unknown }).admin).toEqual({ email: "admin@example.com", via: "access" });
    const viaDev = await adminCall("/admin/settings");
    expect(((await viaDev.json()) as { admin: unknown }).admin).toEqual({ email: "dev-admin@localhost", via: "dev" });
  });

  it.runIf(assets)("serves the built admin page (web/dist/admin)", async () => {
    const res = await adminCall("/admin/");
    expect(res.status, "web/dist/admin is missing: run `pnpm --dir web build` first").toBe(200);
    const html = await res.text();
    expect(html).toContain('<html lang="ja">');
    expect(html).toMatch(/<script type="module" crossorigin src="\/admin\/assets\/index-[\w-]+\.js"><\/script>/);
    expect(html.match(/<script(?![^>]*\bsrc=)[^>]*>/g)).toBeNull();
    const src = /src="(\/admin\/assets\/index-[\w-]+\.js)"/.exec(html)![1]!;
    expect((await adminCall(src)).status).toBe(200);
    // The viewer's paths do not serve it.
    expect((await call(src.replace("/admin", ""))).status).toBe(404);
  });
});

describe("error pages", () => {
  it("tells a browser navigation from an API request by Accept", () => {
    const req = (accept: string | null, method = "GET") => new Request(BASE + "/x", { method, headers: accept === null ? {} : { Accept: accept } });
    expect(prefersHtml(req(NAV))).toBe(true);
    expect(prefersHtml(req("text/html"))).toBe(true);
    expect(prefersHtml(req(NAV, "HEAD"))).toBe(true);
    for (const a of [null, "", "*/*", "application/json", "application/json, text/plain, */*", "text/html, application/json", "text/html;q=0", "text/*", "application/json;q=1, text/html;q=0.5"])
      expect(prefersHtml(req(a)), String(a)).toBe(false);
    expect(prefersHtml(req(NAV, "POST"))).toBe(false);
  });

  it("keeps JSON for API clients, exactly as before", async () => {
    const nf = await call("/nope");
    expect(nf.status).toBe(404);
    expect(nf.headers.get("Content-Type")).toMatch(/application\/json/);
    expect(await nf.json()).toEqual({ error: "not found" });
    const un = await call("/admin/users", { headers: { Accept: "application/json" } }, { ALLOW_DEV_ADMIN: "false" });
    expect(un.status).toBe(401);
    expect(await un.json()).toEqual({ error: "unauthorized" });
    // The app's and the viewer's /v1 errors are JSON whatever the Accept.
    const v1 = await call("/v1/devices", { headers: { Accept: NAV } });
    expect(v1.status).toBe(401);
    expect(await v1.json()).toEqual({ error: "unauthorized" });
    const a = await newDevice();
    const gone = await call("/v1/nope", { headers: { Accept: NAV, Authorization: `Bearer ${a.token}` } });
    expect(gone.status).toBe(404);
    expect(await gone.json()).toEqual({ error: "not found" });
    for (const path of ["/v1/nope", "/v1", "/basemap/nope"]) {
      const res = await call(path, { headers: { Accept: NAV } });
      expect(res.status, path).toBe(404);
      expect(res.headers.get("Content-Type"), path).toMatch(/application\/json/);
    }
  });

  it("shows a browser a page with a way forward, with the same status", async () => {
    const nf = await call("/nope", { headers: { Accept: NAV } });
    expect(nf.status).toBe(404);
    expect(nf.headers.get("Content-Type")).toMatch(/text\/html/);
    expect(nf.headers.get("Vary")).toBe("Accept");
    const html = await nf.text();
    expect(html).toContain("ページが見つかりません");
    expect(html).toContain('href="/"');
    const csp = nf.headers.get("Content-Security-Policy")!;
    const nonce = /'nonce-([A-Za-z0-9_-]+)'/.exec(csp)![1];
    expect(csp).toBe(
      `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'nonce-${nonce}'; img-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'`,
    );
    expect(html.match(/<script(?: nonce="[^"]+")?>/g)).toEqual([`<script nonce="${nonce}">`]);

    const un = await call("/admin/", { headers: { Accept: NAV } }, { ALLOW_DEV_ADMIN: "false" });
    expect(un.status).toBe(401);
    expect(await un.text()).toContain("管理の画面にはサインインが必要です");

    await mockAccessCerts();
    const outsider = await accessCall(await makeAccessJwt({ email: "someone@example.com" }), "/admin/", { headers: { Accept: NAV } });
    expect(outsider.status).toBe(403);
    const page = await outsider.text();
    expect(page).toContain("管理の権限がありません");
    expect(page).toContain('href="/cdn-cgi/access/logout"');
    expect(page).not.toContain("someone@example.com");
    // The same requests from the admin page's fetch stay JSON.
    const json = await accessCall(await makeAccessJwt({ email: "someone@example.com" }), "/admin/users");
    expect(await json.json()).toEqual({ error: "not an admin" });
  });

  it("escapes the path it links back to", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const res = await call('/nope/"><script>x</script>', { headers: { Accept: NAV } });
    const html = await res.text();
    expect(html).not.toContain("<script>x");
  });
});
