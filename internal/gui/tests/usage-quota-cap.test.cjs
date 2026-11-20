// The Usage page's Up to the cap: each share taken up to its account's
// cap, the cap as 100%, and a window a longer one at its cap stops held as
// used up (capShares in the usage plugin). The cards are as
// /api/usage/quotas sends them, with no capped or capId; the real cap
// readers from app.js; no browser or network.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { test } = require("node:test");

const read = (f) => fs.readFileSync(path.resolve(__dirname, "../assets/" + f), "utf8").replace(/\r\n/g, "\n");
const app = read("app.js"), page = read("plugins/usage/page.js");
const a = app.indexOf("function accountCapOf("), b = app.indexOf("// capHeldOf:", a);
const c = page.indexOf("function capShares("), d = page.indexOf("\n}\n", page.indexOf("function capSpan(")) + 3;
assert(a >= 0 && b > a && c >= 0 && d > c, "the cap readers and capShares");

function context(under = true, ps) {
  const ctx = vm.createContext({
    quotaUnderCap: under,
    providers: { providers: ps || [{ id: "claude", accountCaps: { "a@example.com": 95 } }] },
    providersEarly: null,
  });
  vm.runInContext(app.slice(a, b) + "\n" + page.slice(c, d), ctx);
  return ctx;
}
const soon = (h) => new Date(Date.now() + h * 3600e3).toISOString();
const card = (five, week, more = {}) => ({
  provider: "claude", user: "a@example.com", ...more,
  windows: [
    { name: "5 hours", used: five, resetsAt: soon(4) },
    { name: "7 days", used: week, resetsAt: soon(72) },
  ],
});
const used = (ctx, q) => ctx.capShares([q])[0].windows.map((w) => +w.used.toFixed(2));

test("the whole allowance leaves the cards as they are", () => {
  const ctx = context(false), list = [card(50, 20)];
  assert.equal(ctx.capShares(list), list);
});

test("a share is counted up to the cap, the cap as 100%", () => {
  const ctx = context();
  assert.deepEqual(used(ctx, card(47.5, 19)), [50, 20]);
  assert.deepEqual(used(ctx, card(12, 94)), [12.63, 98.95]);
  assert.deepEqual(used(ctx, card(98, 39)), [100, 41.05], "past its cap is all used, and the week isn't held by five hours");
});

test("a longer window at its cap holds the shorter one as used up", () => {
  const ctx = context(), [five, week] = ctx.capShares([card(0, 95)])[0].windows;
  assert.equal(five.used, 100);
  assert.equal(five.heldBy, "7 days", "held as the gateway's own holds are, for the all-accounts strip");
  assert.equal(week.used, 100);
  assert.equal(week.heldBy, undefined);
});

test("a cap renewed since its reading, or a window of some models, holds nothing", () => {
  const ctx = context(), renewed = card(10, 95);
  renewed.windows[1].resetsAt = new Date(Date.now() - 60e3).toISOString();
  assert.deepEqual(used(ctx, renewed), [10.53, 100]);
  const some = card(10, 20);
  some.windows.push({ name: "7 days Opus", used: 99, resetsAt: soon(72) });
  assert.deepEqual(used(ctx, some), [10.53, 21.05, 100], "Opus at its cap stops Opus, not the account");
  const pool = card(10, 20);
  pool.windows.push({ name: "7 days", pool: "Gemini", used: 99, resetsAt: soon(72) });
  assert.deepEqual(used(ctx, pool), [10.53, 21.05, 100], "a pool's window stops its pool's models");
});

test("a pool's own window at its cap holds its own pool's windows, no other", () => {
  // Antigravity's pools as /api/usage/quotas sends them (window_held_test.go's
  // TestHeldWindowsInAPool): a pool's own windows name no family, its models' do
  const ctx = context(true, [{ id: "antigravity", accountCaps: { "a@example.com": 95 } }]);
  // the week and its model start again together (one reading), so the
  // week doesn't outlast, and doesn't hold, the model's own window
  const weekEnds = soon(80);
  const card = (week) => ({ provider: "antigravity", user: "a@example.com", windows: [
    { name: "Claude Opus 5.5 (Thinking)", family: "Claude", pool: "Claude & GPT", used: 40, resetsAt: weekEnds },
    { name: "Gemini 3.8 Flash", family: "Gemini", pool: "Gemini", used: 50, resetsAt: soon(2) },
    { name: "5 hours", pool: "Gemini", used: 50, resetsAt: soon(2) },
    { name: "7 days", pool: "Gemini", used: 24, resetsAt: soon(140) },
    { name: "5 hours", pool: "Claude & GPT", used: 0, resetsAt: soon(2) },
    { name: "7 days", pool: "Claude & GPT", used: week, resetsAt: weekEnds },
  ] });
  const held = (q) => ctx.capShares([q])[0].windows.filter((w) => w.heldBy).map((w) => `${w.pool} · ${w.name} by ${w.heldBy}`);
  assert.deepEqual(held(card(95)), ["Claude & GPT · 5 hours by 7 days"], "the week at its cap holds its pool's 5 hours, not Gemini's");
  assert.deepEqual(held(card(94)), [], "a week below its cap holds nothing");
  assert.deepEqual(used(ctx, card(95)), [42.11, 52.63, 52.63, 25.26, 100, 100]);
});

test("with no reset said, the longer window by its name outlasts", () => {
  const ctx = context(), q = card(30, 96);
  for (const w of q.windows) delete w.resetsAt;
  assert.deepEqual(used(ctx, q), [100, 100]);
  const weekly = { provider: "claude", user: "a@example.com", windows: [{ name: "5h", used: 10 }, { name: "Weekly", used: 95 }] };
  assert.deepEqual(used(ctx, weekly), [100, 100]);
});

test("with no reset said, a length is the period the card tells, else its name in windowSpan's words", () => {
  // since 35325438a windowSpan reads "Per day", "Month", "5 小时" and
  // "每周", so a card's period (Length) and window_held.go's outlasts do
  const ctx = context();
  const told = { provider: "claude", user: "a@example.com", windows: [
    { name: "Weekly", used: 96, period: 604800 },
    { name: "Per day", used: 10, period: 86400 },
    { name: "Plan · Month", used: 20, period: 2592000 },
  ] };
  assert.deepEqual(used(ctx, told), [100, 100, 21.05], "the week at its cap holds the day, not the month");
  const named = { provider: "claude", user: "a@example.com", windows: [{ name: "5 小时", used: 10 }, { name: "每周", used: 96 }] };
  assert.deepEqual(used(ctx, named), [100, 100], "a week named in Chinese stops the account as Weekly does");
});

test("what the cap doesn't count, or can't be read, stays as it was", () => {
  const ctx = context(), q = card(50, 20);
  q.windows.push({ name: "Overages", used: 100, text: true }, { name: "Usage credits", used: 40, extra: true });
  const [, , text, extra] = ctx.capShares([q])[0].windows;
  assert.equal(text, q.windows[2], "a text window");
  assert.equal(extra.used, 40, "money set aside past the plan");
  const remote = card(50, 95, { from: "office" });
  assert.equal(ctx.capShares([remote])[0], remote, "another magpie's card: its caps are its own");
  const none = context(true, [{ id: "claude" }]);
  assert.deepEqual(used(none, card(50, 95)), [50, 95], "no cap is the vendor's 100%");
  const unread = context(true, []);
  unread.providers = null;
  const list = [card(50, 95)];
  assert.equal(unread.capShares(list), list, "caps not read yet");
});

test("a window set aside counts only a cap of its own and stops no other window", () => {
  // aside, as /api/usage/quotas tells it since 348fa380: the account's cap
  // never counts it (WithCapped's OwnCap) and it stops nothing (stopsAll)
  const ctx = context();
  const q = card(50, 20);
  q.windows.push({ name: "Weekly", used: 97, aside: true, resetsAt: soon(120) });
  assert.deepEqual(used(ctx, q), [52.63, 21.05, 97], "the account's cap leaves it as the vendor says");
  assert.deepEqual(ctx.capShares([q])[0].windows.map((w) => w.heldBy || ""), ["", "", ""], "the shorter windows aren't held by it");
  const own = context(true, [{ id: "claude", accountCaps: { "a@example.com": 95 },
    accountWindowCaps: { "a@example.com": { weekly: 90 } } }]);
  const mine = card(50, 20);
  mine.windows.push({ name: "Weekly", used: 45, aside: true, resetsAt: soon(120) });
  assert.deepEqual(used(own, mine), [52.63, 21.05, 50], "a cap set on it counts it");
  mine.windows[2].used = 95;
  assert.deepEqual(used(own, mine), [52.63, 21.05, 100], "at its own cap it is all of it, holding nothing");
  const pool = { provider: "claude", user: "a@example.com", windows: [
    { name: "7 days", pool: "Claude & GPT", aside: true, used: 96, resetsAt: soon(72) },
    { name: "5 hours", pool: "Claude & GPT", used: 10, resetsAt: soon(4) },
  ] };
  assert.equal(ctx.capShares([pool])[0].windows[1].heldBy, "7 days", "a pool's window set aside still holds its pool");
});

test("a window of models the account doesn't serve stops no other window", () => {
  // modelsOff, as /api/usage/quotas tells it since e14751fa: only a window
  // of some models is marked (a model's own, a plugin's list, a pool's), and
  // stopsAll never lets one stop the account, however it is named
  const ctx = context();
  const q = card(50, 20);
  q.windows.push({ name: "Weekly", used: 96, modelsOff: true, resetsAt: soon(120) });
  assert.deepEqual(used(ctx, q), [52.63, 21.05, 100], "it is counted up to its cap, holding nothing");
  assert.deepEqual(ctx.capShares([q])[0].windows.map((w) => w.heldBy || ""), ["", "", ""], "the shorter windows aren't held by it");
  const pool = { provider: "claude", user: "a@example.com", windows: [
    { name: "7 days", pool: "Claude & GPT", modelsOff: true, used: 96, resetsAt: soon(72) },
    { name: "5 hours", pool: "Claude & GPT", used: 10, resetsAt: soon(4) },
  ] };
  assert.equal(ctx.capShares([pool])[0].windows[1].heldBy, "7 days", "a pool's own window still holds its pool (stopsPool)");
});

test("a window with no reset and no length is held by none", () => {
  // 810e9958's outlasts: credits kept till their batches expire (MiniMax
  // Code's Credits beside an M Plan, as window_held_test.go's
  // TestHeldWindowsLeaveCreditsThatDontStartAgain has them) are there once
  // the plan's 5 hours start again, so a 5 hours at its cap holds them not
  const ctx = context();
  const q = card(96, 20);
  const credits = { name: "Credits", used: 53.99, amount: 23970.6, limit: 44400, unit: "credits", aside: true };
  q.windows.push(credits);
  const ws = ctx.capShares([q])[0].windows;
  assert.equal(ws[2], credits, "the credits as the vendor says, not held by the 5 hours");
  assert.equal(ws[0].used, 100, "the 5 hours at its cap is all of it");
  const weekly = { provider: "claude", user: "a@example.com", windows: [
    { name: "Weekly", used: 96 },
    { name: "Credits", used: 40, amount: 40, limit: 100, unit: "credits" },
  ] };
  assert.equal(ctx.capShares([weekly])[0].windows[1].heldBy, undefined, "nor by a week at its cap that tells no reset either");
  // a family's window's period is its model's 5 hours (Length), not one of
  // its own (windowSpan): judged as before, held by the 5 hours at its cap
  q.windows.push({ name: "Claude Opus 5.5", family: "Claude", used: 10, period: 18000 });
  assert.equal(ctx.capShares([q])[0].windows[3].heldBy, "5 hours", "a family's window is held as before");
});

test("a point a plugin marks on the allowance is counted as the share is", () => {
  // marker (7ba80268, #9314): a share used the window's meter draws a line
  // at; up to the cap the meter is the cap's, so the line is too
  const ctx = context(), q = card(47.5, 19);
  q.windows[0].marker = 28.5;
  q.windows[1].marker = 97;
  const [five, week] = ctx.capShares([q])[0].windows;
  assert.equal(+five.marker.toFixed(2), 30, "28.5% of a 95% cap");
  assert.equal(week.marker, null, "past the cap, on no meter here");
  const held = card(0, 95);
  held.windows[0].marker = 19;
  assert.equal(ctx.capShares([held])[0].windows[0].marker, 20, "a held window's too");
  assert.equal("marker" in ctx.capShares([card(50, 20)])[0].windows[0], false, "none where none was sent");
  const whole = card(50, 20);
  whole.windows[0].marker = 28.5;
  assert.equal(context(false).capShares([whole])[0].windows[0].marker, 28.5, "the whole allowance leaves it");
});

test("a window's own cap, known by its name as WindowCapID makes it, wins over the account's", () => {
  const ctx = context(true, [{ id: "claude", accountCaps: { "a@example.com": 95 },
    accountWindowCaps: { "a@example.com": { "5 hours": 50, "gemini · 5 hours": 40 } } }]);
  assert.deepEqual(used(ctx, card(25, 19)), [50, 20]);
  const pool = { provider: "claude", user: "a@example.com", windows: [{ name: "5 hours", pool: "Gemini", used: 20 }] };
  assert.deepEqual(used(ctx, pool), [50], "a pool's window by its pool's name before its own");
});

test("the cards themselves are left as they were", () => {
  const ctx = context(), q = card(0, 95), before = JSON.stringify(q);
  ctx.capShares([q]);
  assert.equal(JSON.stringify(q), before);
});
