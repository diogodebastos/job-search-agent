#!/usr/bin/env node
/* Agent mode: watch a list of companies, drop the roles that break the user's rules, keep one record per role,
 * and decide which prepared applications are ready to go. Claude runs these from the chat; nothing runs by itself.
 *
 *   node scripts/agent.mjs setup [--refresh]     create my/agent/ and my/watchlist.json; --refresh rebuilds the filters from the preferences
 *   node scripts/agent.mjs run                   scan + filter + gate + status
 *   node scripts/agent.mjs scan [--company <name or board>]      read the watched job boards (Greenhouse, Ashby, Lever), then filter
 *   node scripts/agent.mjs filter                apply the rules again (after the preferences or the watchlist changed)
 *   node scripts/agent.mjs todo [--max 20]       the roles waiting to be scored, with where each posting is saved
 *   node scripts/agent.mjs score <role> --want 82 --fit 71 [--want-note "…"] [--fit-note "…"] [--blocker "…"]
 *   node scripts/agent.mjs prepared <role> <application folder> [--checks-failed] [--question "…"]…
 *   node scripts/agent.mjs gate                  decide every prepared application: auto, needs_you or skip
 *   node scripts/agent.mjs decide <role> approve|skip            the user's own decision (also recorded for shadow mode)
 *   node scripts/agent.mjs sent <role> [--auto]  it went out (--auto: without asking, which counts against the limits)
 *   node scripts/agent.mjs shadow                shadow mode's report
 *   node scripts/agent.mjs why <role>            everything known about one role
 *   node scripts/agent.mjs status | pause | resume
 * <role> is a role's id, the start of it, or words from "company title" that match exactly one role.
 *
 * Files, all private:  my/watchlist.json            the companies watched
 *                      my/agent/policy.json         the rules (filters, bar, limits, shadow mode, pause)
 *                      my/agent/queue.json          one record per role: stage, scores, decision, reason
 *                      my/agent/rubric.md           how want and fit are scored
 *                      my/agent/postings/<id>.md    the posting texts
 *                      my/agent/shadow.json         the user's decisions beside the rules' own
 * Stages: new → dropped | held | applied | candidate → scored → prepared → needs_you | approved | skipped → sent */
import fs from "fs";
import path from "path";
import { ROOT, MY, readJson, writeJson, today, listOpenings, payBand } from "./lib.mjs";
import { buildPolicy, whereOf, judge, settle, decide, wouldDecide, shadowReport, rx } from "./agent-rules.mjs";

const AGENT = path.join(MY, "agent"), POLICY = path.join(AGENT, "policy.json"), QUEUE = path.join(AGENT, "queue.json");
const SHADOW = path.join(AGENT, "shadow.json"), POSTINGS = path.join(AGENT, "postings"), WATCH = path.join(MY, "watchlist.json");
const args = process.argv.slice(2), cmd = args[0];
const flag = (name) => args.includes(name);
const opt = (name) => (args.includes(name) ? args[args.indexOf(name) + 1] : null);
const opts = (name) => args.flatMap((a, i) => (a === name && args[i + 1] != null ? [args[i + 1]] : []));
const stop = (msg, code = 2) => { console.log(msg); process.exit(code); };
const plural = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;

const prefs = () => readJson(path.join(MY, "profile", "preferences.json"));
const policy = () => readJson(POLICY) ?? stop("Agent mode is not set up yet: run `node scripts/agent.mjs setup` first.");
const queue = () => readJson(QUEUE, { updated: null, roles: {} });
const saveQueue = (Q) => { Q.updated = new Date().toISOString(); writeJson(QUEUE, Q); };
const watched = () => { const w = readJson(WATCH, {}); return (Array.isArray(w) ? w : w.companies ?? []).filter((c) => c.company && c.ats && c.board); };
const applications = () => { const dir = path.join(MY, "applications"); return (fs.existsSync(dir) ? fs.readdirSync(dir) : []).map((d) => readJson(path.join(dir, d, "meta.json"))).filter((a) => a?.company); };
const label = (r) => `${r.company} · ${r.title}`;
const scores = (r) => (r.want ? ` (want ${r.want.score}, fit ${r.fit.score})` : "");
const total = (r) => (r.want?.score ?? 0) + (r.fit?.score ?? 0);

function find(Q, words) {
  if (!words) stop("Which role? Give its id, or a few words from its company and title.");
  const all = Object.values(Q.roles), w = words.toLowerCase();
  const hits = Q.roles[words] ? [Q.roles[words]] : all.filter((r) => String(r.id).startsWith(words) || w.split(/\s+/).every((x) => label(r).toLowerCase().includes(x)));
  if (hits.length === 1) return hits[0];
  stop(hits.length ? `"${words}" matches ${hits.length} roles:\n${hits.slice(0, 12).map((r) => `  ${r.id}  ${label(r)} [${r.stage}]`).join("\n")}` : `No role matches "${words}".`);
}

/* ── setup ── */
function setup() {
  const P0 = readJson(POLICY), p = prefs();
  if (!p) stop("my/profile/preferences.json is missing: run /start first.");
  if (P0 && !flag("--refresh")) console.log("The rules already exist (my/agent/policy.json): left as they are. Use --refresh to rebuild the filters from the preferences.");
  else {
    const { policy: P, notes } = buildPolicy(p, P0, today());
    writeJson(POLICY, P);
    console.log(`${P0 ? "Filters rebuilt from the preferences" : "Rules written"}: my/agent/policy.json${P0 ? "" : ` (shadow mode until ${P.shadow_until}, sending without asking is off)`}.`);
    for (const n of notes) console.log(`  note: ${n}`);
  }
  for (const [from, to] of [["rubric.md", path.join(AGENT, "rubric.md")], ["watchlist.json", WATCH]]) {
    if (fs.existsSync(to)) continue;
    fs.mkdirSync(path.dirname(to), { recursive: true });
    fs.copyFileSync(path.join(ROOT, "templates", "agent", from), to);
    console.log(`Started my/${path.relative(MY, to)} from the template: it still holds the example text. Fill it in with the user before the first scan.`);
  }
}

/* ── scan: the watched boards → the queue ── */
async function scan() {
  const P = policy(), Q = queue(), only = opt("--company")?.toLowerCase() ?? null;
  const list = watched().filter((w) => !w.off && (!only || w.company.toLowerCase() === only || String(w.board).toLowerCase() === only));
  if (!list.length) stop(only ? `No watched company matches "${only}".` : "Nothing to scan: my/watchlist.json has no companies yet.");
  const currency = P.filters.pay_floor?.currency ?? prefs()?.pay_floor?.currency ?? "EUR";
  const t = { read: 0, failed: [], open: 0, fresh: 0, closed: 0 };
  let next = 0;
  /* A few boards at a time: polite to the job boards, quick enough for a daily look. */
  await Promise.all(Array.from({ length: 4 }, async () => {
    while (next < list.length) {
      const w = list[next++], source = w.places ?? P.filters.places, place = source ? rx(source) : null;
      let jobs;
      try { jobs = await listOpenings(w.ats, w.board); } catch (e) { t.failed.push(`${w.company} (${w.ats} board "${w.board}": ${e.message})`); continue; }
      t.read++;
      const local = jobs.filter((j) => !place || j.places.some((p) => place.test(p)));
      for (const j of local) {
        const prev = Q.roles[j.id];
        if (!prev) t.fresh++;
        Q.roles[j.id] = { ...prev, id: j.id, company: w.company, title: j.role, url: j.url, ats: w.ats, board: w.board, team: j.team, places: j.places, contract: j.contract,
          where: whereOf(j.places, j.text, place), pay: j.pay, band: payBand(`${j.pay ?? ""}\n${j.text}`, currency, place), updated: j.updated,
          first_seen: prev?.first_seen ?? today(), last_seen: today(), closed: null, stage: prev?.stage ?? "new" };
        fs.mkdirSync(POSTINGS, { recursive: true });
        fs.writeFileSync(path.join(POSTINGS, `${j.id}.md`), `# ${j.role}\n\n${w.company} · ${j.places.join(" | ")}${j.pay ? ` · ${j.pay}` : ""}${j.contract ? ` · ${j.contract}` : ""}\n${j.url}\n\n${j.text}\n`);
      }
      /* Only roles of the board just read can be marked closed. */
      const open = new Set(local.map((j) => j.id));
      for (const r of Object.values(Q.roles)) if (r.ats === w.ats && r.board === w.board && !open.has(r.id) && !r.closed) { r.closed = today(); t.closed++; }
      t.open += local.length;
      console.log(`  ${w.company}: ${jobs.length} open, ${local.length} in your places`);
    }
  }));
  saveQueue(Q);
  console.log(`Scan: read ${plural(t.read, "board")}: ${plural(t.open, "role")} in your places, ${t.fresh} new, ${t.closed} closed.${t.failed.length ? `\n  Could not read: ${t.failed.join("; ")}. Check the board names in my/watchlist.json.` : ""}`);
}

/* ── filter: the rules → a stage and a reason for every role ── */
function filter() {
  const P = policy(), Q = queue(), apps = applications();
  const rejections = {};
  for (const a of apps) for (const e of a.events ?? []) if (e.type === "rejected" && e.date && !(rejections[a.company] > e.date)) rejections[a.company] = e.date;
  const ctx = { today: today(), applied: new Set(apps.filter((a) => a.applied || (a.status && a.status !== "drafting")).map((a) => a.url)), rejections,
    companies: Object.fromEntries(watched().map((c) => [c.company, { industry: c.industry ?? null, exclude: c.exclude ?? null, review: c.review ?? null }])) };
  const count = {}, why = {};
  for (const r of Object.values(Q.roles)) {
    Object.assign(r, settle(r, judge(r, P, ctx)));
    count[r.stage] = (count[r.stage] ?? 0) + 1;
    if (r.stage === "dropped") { const k = r.reason.replace(/[\d.]+k/g, "…"); why[k] = (why[k] ?? 0) + 1; }
  }
  saveQueue(Q);
  console.log(`Filter: ${Object.entries(count).map(([k, n]) => `${n} ${k}`).join(", ") || "no roles yet"}.`);
  for (const [k, n] of Object.entries(why).sort((a, b) => b[1] - a[1]).slice(0, 10)) console.log(`  dropped ${String(n).padStart(3)}: ${k}`);
  const held = Object.values(Q.roles).filter((x) => x.stage === "held");
  for (const r of held.slice(0, 10)) console.log(`  held: ${label(r)}: ${r.reason}`);
  if (held.length > 10) console.log(`  … and ${held.length - 10} more held.`);
}

/* ── scoring: Claude reads the postings and the rubric in the chat, and records each score here ── */
function todo() {
  const P = policy(), max = Number(opt("--max") ?? P.limits.score_per_run);
  const list = Object.values(queue().roles).filter((r) => r.stage === "candidate").sort((a, b) => (b.first_seen ?? "").localeCompare(a.first_seen ?? ""));
  console.log(`To score: ${plural(list.length, "role")}${list.length > max ? `, the newest ${max} shown` : ""}. Rubric: my/agent/rubric.md`);
  for (const r of list.slice(0, max)) console.log(`  ${r.id}  ${label(r)}\n      my/agent/postings/${r.id}.md${r.flags?.length ? `\n      note: ${r.flags.join("; ")}` : ""}`);
}
function score() {
  const Q = queue(), r = find(Q, args[1]), want = Number(opt("--want")), fit = Number(opt("--fit"));
  const ok = (n) => opt("--want") != null && opt("--fit") != null && Number.isFinite(n) && n >= 0 && n <= 100;
  if (!ok(want) || !ok(fit)) stop("Both scores are needed, each from 0 to 100: --want <n> --fit <n>.");
  if (!["candidate", "scored"].includes(r.stage)) stop(`${label(r)} is "${r.stage}"${r.reason ? ` (${r.reason})` : ""}: only roles that passed the rules are scored.`);
  r.want = { score: Math.round(want), note: opt("--want-note") ?? "", date: today() };
  r.fit = { score: Math.round(fit), note: opt("--fit-note") ?? "", date: today() };
  const blocker = opt("--blocker");
  Object.assign(r, blocker ? { stage: "dropped", blocker, reason: `found in the posting: ${blocker}` } : { stage: "scored", blocker: null, reason: null });
  saveQueue(Q);
  console.log(`${label(r)}: want ${r.want.score}, fit ${r.fit.score}${blocker ? `, dropped: ${blocker}` : ""}`);
}
function prepared() {
  const Q = queue(), r = find(Q, args[1]), dir = args[2] && path.resolve(args[2]);
  if (!dir || !fs.existsSync(path.join(dir, "meta.json"))) stop("Give the application folder (the one holding meta.json): prepared <role> my/applications/<folder>");
  if (!["scored", "prepared", "needs_you", "skipped"].includes(r.stage)) stop(`${label(r)} is "${r.stage}": score it first.`);
  r.package = { dir: path.relative(MY, dir), checks_ok: !flag("--checks-failed"), questions: opts("--question").map((q) => ({ question: q, blocks: true })), prepared: today() };
  r.stage = "prepared"; r.decision = null;
  saveQueue(Q);
  console.log(`${label(r)}: prepared (${r.package.dir})${r.package.questions.length ? `, ${plural(r.package.questions.length, "question")} for the user` : ""}. Run the gate next.`);
}

/* ── the gate ── */
function gateContext(Q) {
  const auto = Object.values(Q.roles).filter((r) => r.sent?.by === "auto"), last = {};
  for (const r of auto) if (!(last[r.company] > r.sent.date)) last[r.company] = r.sent.date;
  return { today: today(), autoToday: auto.filter((r) => r.sent.date === today()).length, lastAutoByCompany: last };
}
function gate() {
  const P = policy(), Q = queue(), ctx = gateContext(Q), n = { auto: 0, needs_you: 0, skip: 0 };
  /* Best first, so the limits go to the strongest applications. */
  for (const r of Object.values(Q.roles).filter((x) => x.stage === "prepared" || x.stage === "needs_you").sort((a, b) => total(b) - total(a))) {
    const d = decide(r, P, ctx);
    r.decision = { ...d, would: wouldDecide(r, P, ctx), at: new Date().toISOString() };
    if (d.decision === "auto") { r.stage = "approved"; r.approved_by = "rules"; ctx.autoToday++; ctx.lastAutoByCompany[r.company] = ctx.today; }
    else r.stage = d.decision === "needs_you" ? "needs_you" : "skipped";
    n[d.decision]++;
  }
  saveQueue(Q);
  console.log(`Gate: ${n.auto} may go out without asking, ${n.needs_you} waiting for the user, ${n.skip} skipped.`);
}
function userDecides() {
  const Q = queue(), r = find(Q, args[1]), yours = args[2];
  if (!["approve", "skip"].includes(yours)) stop("decide <role> approve|skip");
  if (!["needs_you", "prepared", "approved", "skipped"].includes(r.stage) || !r.package?.dir) stop(`${label(r)} is "${r.stage}": only a prepared application can be approved or skipped.`);
  if (!r.decision) stop("Run the gate first, so the rules' own answer is on record beside the user's.");
  const S = readJson(SHADOW, { decisions: [] });
  S.decisions = [...S.decisions.filter((d) => d.id !== String(r.id)), { id: String(r.id), company: r.company, title: r.title, want: r.want?.score ?? null, fit: r.fit?.score ?? null,
    would: r.decision.would ?? null, yours, why: (r.decision.why ?? []).filter((w) => !/shadow mode|switched off/.test(w)), at: new Date().toISOString() }];
  writeJson(SHADOW, S);
  Object.assign(r, { stage: yours === "approve" ? "approved" : "skipped", approved_by: yours === "approve" ? "you" : null, decided: today() });
  saveQueue(Q);
  console.log(`${label(r)}: ${yours === "approve" ? "approved by the user. Fill the form, read it back, and leave Submit to them unless they asked otherwise" : "skipped by the user"}.`);
}
function sent() {
  const Q = queue(), r = find(Q, args[1]), P = policy();
  if (r.stage !== "approved") stop(`${label(r)} is "${r.stage}": only an approved application is recorded as sent.`);
  if (flag("--auto") && (r.approved_by !== "rules" || !P.auto_submit || P.paused)) stop("Not recorded as sent without asking: the rules did not approve this one by themselves, or the switch is off.");
  Object.assign(r, { stage: "sent", sent: { date: today(), by: flag("--auto") ? "auto" : "you" } });
  saveQueue(Q);
  console.log(`${label(r)}: recorded as sent. Update the application's meta.json too (status "applied").`);
}

/* ── reports ── */
function shadow() {
  const P = policy(), r = shadowReport(readJson(SHADOW, { decisions: [] }).decisions, P, today());
  console.log(`Shadow mode ${P.shadow_until ? (r.daysLeft >= 0 ? `until ${P.shadow_until} (${plural(r.daysLeft, "day")} left)` : `ended ${P.shadow_until}`) : "is off"}; sending without asking is ${P.auto_submit ? "ON" : "off"}. ${plural(r.total, "decision")} on record.`);
  for (const [title, list] of [["Agreed to send", r.agreedSend], ["Agreed to hold", r.agreedHold], ["The user was keener than the rules", r.keener], ["WOULD HAVE GONE OUT, and the user skipped it", r.wouldHaveSent]])
    if (list.length) { console.log(`\n${title} (${list.length}):`); for (const d of list) console.log(`- ${d.company} · ${d.title} (want ${d.want}, fit ${d.fit})${d.why?.length ? `: ${d.why.join("; ")}` : ""}`); }
  console.log(`\n${r.verdict}`);
}
function status() {
  const P = policy(), roles = Object.values(queue().roles), n = (s) => roles.filter((r) => r.stage === s).length;
  const above = (r) => r.want.score >= P.bar.want_min && r.fit.score >= (P.bar.fit_min_by_company?.[r.company] ?? P.bar.fit_min);
  const worth = roles.filter((r) => r.stage === "scored" && r.want.score >= P.bar.prepare_from.want && r.fit.score >= P.bar.prepare_from.fit).sort((a, b) => total(b) - total(a));
  console.log(`Agent mode: ${P.paused ? "PAUSED" : "running"} · ${P.shadow_until && today() <= P.shadow_until ? `shadow mode until ${P.shadow_until}` : "shadow mode over"} · sending without asking is ${P.auto_submit ? "ON" : "off"}`);
  console.log(`Bar: want ${P.bar.want_min}, fit ${P.bar.fit_min} · at most ${P.limits.auto_per_day} a day and one per company every ${P.limits.auto_per_company_days} days without asking`);
  console.log(`Roles: ${roles.length} seen · ${n("dropped")} dropped by a rule · ${n("held")} held · ${n("candidate")} to score · ${n("scored")} scored · ${n("needs_you")} waiting for the user · ${n("approved")} approved · ${n("sent")} sent`);
  if (worth.length) { console.log("Worth preparing, best first:"); for (const r of worth.slice(0, 8)) console.log(`  ${above(r) ? "above the bar" : "near the bar "}  ${label(r)}${scores(r)}  ${r.url}`); }
  for (const r of roles.filter((x) => x.stage === "needs_you")) console.log(`Waiting for the user: ${label(r)}${scores(r)}\n  ${r.decision.would === "auto" ? "ready: only their yes is missing" : r.decision.why.filter((w) => !/shadow mode|switched off/.test(w)).join("; ")}`);
  for (const r of roles.filter((x) => x.stage === "approved")) console.log(`Approved (${r.approved_by === "rules" ? "by the rules" : "by the user"}), not sent yet: ${label(r)}`);
}
function why() {
  const r = find(queue(), args.slice(1).join(" "));
  console.log(`${label(r)}\n  ${r.url}\n  stage: ${r.stage}${r.reason ? `: ${r.reason}` : ""}\n  places: ${(r.places ?? []).join(" | ")} (${r.where}) · contract: ${r.contract ?? "not stated"} · pay: ${r.band ? `${r.band.min} to ${r.band.max}` : r.pay ?? "not stated"}\n  first seen ${r.first_seen}${r.closed ? `, closed ${r.closed}` : ""}`);
  if (r.flags?.length) console.log(`  notes: ${r.flags.join("; ")}`);
  if (r.want) console.log(`  want ${r.want.score}: ${r.want.note}\n  fit ${r.fit.score}: ${r.fit.note}`);
  if (r.package) console.log(`  prepared: ${r.package.dir}${r.package.questions?.length ? `\n  questions for the user: ${r.package.questions.map((q) => q.question).join(" | ")}` : ""}`);
  if (r.decision) console.log(`  gate: ${r.decision.decision}${r.decision.why.length ? `: ${r.decision.why.join("; ")}` : ""}\n  the rules alone would say: ${r.decision.would}`);
}
const pause = (on) => { const P = policy(); P.paused = on; writeJson(POLICY, P); console.log(on ? "Agent mode is paused: nothing goes out without asking. Scanning and scoring still work." : "Agent mode is running again."); };

const steps = { setup, scan: async () => { await scan(); filter(); }, filter, todo, score, prepared, gate, decide: userDecides, sent, shadow, status, why, pause: () => pause(true), resume: () => pause(false),
  run: async () => { await scan(); filter(); gate(); status(); } };
if (!steps[cmd]) stop("usage: agent.mjs setup | run | scan | filter | todo | score | prepared | gate | decide | sent | shadow | why | status | pause | resume   (see the top of scripts/agent.mjs)");
await steps[cmd]();
