import { describe, expect, it } from "vitest";
import type { AdminDevice, AdminUser, Settings } from "../src/admin/api";
import {
  activeBrowsers,
  ago,
  attention,
  configProblems,
  devicesOf,
  displayCode,
  fmtBytes,
  hourly,
  howRegistered,
  inviteLink,
  legacyHint,
  matchUser,
  normalizeUsername,
  pairLink,
  percent,
  remaining,
  sortUsers, gibText, parseGib, quotaOf } from "../src/admin/model";

const H = 3_600_000;
const D = 24 * H;
const NOW = new Date(2026, 11, 7, 14, 30).getTime();

const user = (over: Partial<AdminUser>): AdminUser => ({
  id: "u1",
  username: "alice",
  legacyName: null,
  email: null,
  status: "active",
  createdAt: NOW - 10 * D,
  createdBy: "invite:x",
  disabledAt: null,
  deviceCount: 1,
  lastSeenAt: null,
  storageBytes: 0,
  quotaBytes: null,
  batchCount: 0,
  sharedCheckinCount: 0,
  ...over,
});

const dev = (over: Partial<AdminDevice>): AdminDevice => ({
  id: "d",
  name: "Pixel",
  createdAt: NOW - D,
  lastSeenAt: null,
  revoked: false,
  kind: "device",
  expiresAt: null,
  userId: "u1",
  username: "alice",
  ...over,
});

const settings = (over: Partial<Settings> = {}): Settings => ({
  admin: { email: "a@example.com", via: "access" },
  registration: { mode: "admin", valid: true },
  limits: [
    { name: "USER_QUOTA_BYTES", value: 1000, state: "set" },
    { name: "USER_MAX_BATCHES", value: 200000, state: "default" },
    { name: "USER_MAX_DEVICES", value: 50, state: "default" },
    { name: "USER_MAX_SHARED_CHECKINS", value: 5000, state: "default" },
    { name: "MAX_USERS", value: 2, state: "set" },
    { name: "MAX_TOTAL_BYTES", value: 10000, state: "set" },
  ],
  rateLimits: [],
  selfRegistrationReady: true,
  appLinks: { state: "unset", count: 0 },
  access: { configured: true },
  devAdmin: false,
  usage: { userCount: 1, totalBytes: 0 },
  ...over,
});

describe("admin page: formats", () => {
  it("shows sizes in binary units and percent rounded down", () => {
    expect(fmtBytes(0)).toBe("0 B");
    expect(fmtBytes(1536)).toBe("1.5 KiB");
    expect(fmtBytes(2 * 1024 ** 3)).toBe("2.0 GiB");
    expect(percent(799, 1000)).toBe(79);
    expect(percent(5, null)).toBeNull();
  });

  it("shows expiry as time left, and nothing once passed", () => {
    expect(remaining(NOW + 10 * 60_000, NOW)).toBe("10:00");
    expect(remaining(NOW + 598_001, NOW)).toBe("9:59");
    expect(remaining(NOW + 5 * H + 1, NOW)).toBe("5時間");
    expect(remaining(NOW + 6 * D + H, NOW)).toBe("6日");
    expect(remaining(NOW, NOW)).toBeNull();
    expect(remaining(NOW - 1, NOW)).toBeNull();
  });

  it("never shows an hour-rounded time finer than the hour", () => {
    const hour = NOW - (NOW % H);
    expect(hourly(hour, NOW)).toEqual({ rel: "1時間以内", abs: "2026-12-07 14時台" });
    expect(hourly(hour - 3 * H, NOW).rel).toBe("3時間前");
    expect(hourly(hour - 2 * D, NOW).rel).toBe("2日前");
    expect(hourly(hour - 9 * D, NOW).rel).toBe("2026-11-28");
    expect(ago(NOW - 15 * 60_000, NOW)).toBe("15分前");
  });

  it("builds registration links as the server does, and groups codes by four", () => {
    expect(pairLink("https://s.example", "ABCD2345")).toBe("https://s.example/pair#c=ABCD2345");
    expect(inviteLink("https://s.example", "ABCD2345EFGH6789")).toBe("https://s.example/pair#i=ABCD2345EFGH6789");
    expect(displayCode("ABCD2345")).toBe("ABCD-2345");
    expect(displayCode("ABCD2345EFGH6789")).toBe("ABCD-2345-EFGH-6789");
  });

  it("checks usernames with the server's rule", () => {
    expect(normalizeUsername(" Alice_1 ")).toBe("alice_1");
    expect(normalizeUsername("ab")).toBeNull();
    expect(normalizeUsername("a".repeat(21))).toBeNull();
    expect(normalizeUsername("bad name")).toBeNull();
  });
});

describe("admin page: users", () => {
  it("names legacy users by what identifies them", () => {
    expect(legacyHint(user({ username: null, legacyName: "Taro", email: "t@example.com" }))).toBe("Taro、t@example.com");
    expect(legacyHint(user({}))).toBeNull();
    expect(howRegistered("self")).toBe("招待なし");
    expect(howRegistered("invite:abc")).toBe("招待");
    expect(howRegistered("admin@example.com")).toBe("管理者");
  });

  it("groups a user's devices: apps, working browsers, and the rest hidden", () => {
    const all = [
      dev({ id: "a1" }),
      dev({ id: "a2", revoked: true }),
      dev({ id: "b1", kind: "viewer", expiresAt: NOW + D }),
      dev({ id: "b2", kind: "viewer", expiresAt: NOW + 20 * D }),
      dev({ id: "b3", kind: "viewer", expiresAt: NOW - 1 }),
      dev({ id: "b4", kind: "viewer", expiresAt: NOW + D, revoked: true }),
      dev({ id: "x", userId: "u2" }),
    ];
    const g = devicesOf(all, "u1", NOW);
    expect(g.apps.map((d) => d.id)).toEqual(["a1"]);
    expect(g.browsers.map((d) => d.id)).toEqual(["b2", "b1"]);
    expect(g.inactive.map((d) => [d.id, d.why]).sort()).toEqual([
      ["a2", "revoked"],
      ["b3", "expired"],
      ["b4", "revoked"],
    ]);
    expect(activeBrowsers(all, NOW).get("u1")).toBe(2);
  });

  it("lists only what needs action, else nothing", () => {
    expect(attention([user({})], settings())).toEqual([]);
    const items = attention(
      [user({ storageBytes: 850 }), user({ id: "u2", username: null, legacyName: "Taro" }), user({ id: "u3", storageBytes: 2000, status: "disabled" })],
      settings({ usage: { userCount: 3, totalBytes: 9000 }, registration: { mode: "open", valid: true } }),
    );
    expect(items.map((a) => a.text)).toEqual([
      "サーバ全体の保存量が上限の 90% です。",
      "ユーザー数が上限（2 人）に達したため、招待なしでは登録できません。",
      "alice の使用量が上限の 85% です。",
      "ユーザー名が未設定のユーザーがいます（Taro）。",
    ]);
    expect(items[2]!.to).toEqual({ user: "u1" });
  });

  it("judges each user by their own quota, else the default (1000 here)", () => {
    const us = [
      user({ id: "a", username: "raised", storageBytes: 850, quotaBytes: 2000 }),
      user({ id: "b", username: "lowered", storageBytes: 850, quotaBytes: 500 }),
      user({ id: "c", username: "near", storageBytes: 850 }),
    ];
    expect(attention(us, settings()).map((a) => [a.text, a.level])).toEqual([
      ["lowered の使用量が上限の 170% です。", "bad"],
      ["near の使用量が上限の 85% です。", "warn"],
    ]);
    expect(us.map((u) => quotaOf(u, settings()))).toEqual([2000, 500, 1000]);
  });

  it("reads the quota field in GiB", () => {
    expect(parseGib("2")).toBe(2 * 1024 ** 3);
    expect(parseGib(" 0.5 ")).toBe(512 * 1024 ** 2);
    expect(parseGib("１０")).toBe(10 * 1024 ** 3);
    for (const bad of ["", "0", "0.000", "-1", "1.2345", "1e3", "1,5", "abc", "9999999"]) expect(parseGib(bad), bad).toBeNull();
    for (const t of ["2", "0.5", "12.345"]) expect(gibText(parseGib(t)!)).toBe(t);
  });

  it("puts configuration problems first, and on every screen", () => {
    const s = settings({
      limits: [{ name: "USER_MAX_DEVICES", value: null, state: "invalid" }],
      registration: { mode: "open", valid: true },
      selfRegistrationReady: false,
    });
    expect(configProblems(s)).toEqual([
      "設定の値が不正なため、ユーザー・端末・データの新規作成を停止しています（USER_MAX_DEVICES）。",
      "回数制限の RL_ACCOUNT が未設定のため、招待なしでは登録できません。",
    ]);
    expect(attention([], s)[0]).toMatchObject({ to: "settings", level: "bad" });
  });

  it("searches and sorts", () => {
    const us = [user({ id: "1", username: "bob", storageBytes: 5 }), user({ id: "2", username: null, legacyName: "Carol", email: "c@x" }), user({ id: "3", username: "amy", lastSeenAt: NOW })];
    expect(us.filter((u) => matchUser(u, "CAR")).map((u) => u.id)).toEqual(["2"]);
    expect(sortUsers(us, "name").map((u) => u.id)).toEqual(["3", "1", "2"]);
    expect(sortUsers(us, "lastSeen")[0]!.id).toBe("3");
    expect(sortUsers(us, "usage")[0]!.id).toBe("1");
  });
});
