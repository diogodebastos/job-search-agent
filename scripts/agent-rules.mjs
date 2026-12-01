/* The rules of agent mode, as plain functions with no files and no network, so they can be tested
 * (scripts/agent.test.mjs) and so the same answer comes out every time. scripts/agent.mjs does the reading and writing.
 *
 *   buildPolicy   what the user said they want (preferences.json)  →  the rules (policy.json)
 *   whereOf       how local a role really is
 *   judge         may this role go on to scoring?  dropped / held / candidate, each with its reason
 *   decide        may this prepared application go out?  auto / needs_you / skip, each with its reasons
 *   shadowReport  the user's own decisions beside what the rules would have done alone */

const esc = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const gap = (s) => s.replace(/[\s-]+/g, "[\\s-]+"); /* "part time" also finds "part-time" */
export const rx = (source) => new RegExp(source, "iu");
const days = (a, b) => Math.round((new Date(b) - new Date(a)) / 864e5);
const plus = (day, n) => new Date(new Date(day).getTime() + n * 864e5).toISOString().slice(0, 10);

/* Plain words → one pattern that finds any of them as whole words, in any case.
 *   ["sales", "account executive"]   "Sales Manager" yes · "Wholesale Lead" no
 *   ["intern"]                       "Marketing Intern" yes · "Internal Tools" no
 *   ["market*"]                      a star at the end means "and any ending": marketing, marketer */
export function wordsToPattern(words) {
  const parts = (words ?? []).map((w) => String(w).trim()).filter(Boolean).map((w) => (w.endsWith("*") ? `${gap(esc(w.slice(0, -1)))}[\\p{L}\\p{N}]*` : gap(esc(w))));
  return parts.length ? `(?<![\\p{L}\\p{N}])(?:${parts.join("|")})(?![\\p{L}\\p{N}])` : null;
}

/* Neutral starting numbers. They are the user's to change (in chat; Claude edits policy.json). */
export const DEFAULTS = {
  bar: { want_min: 70, fit_min: 70, fit_min_by_company: {}, prepare_from: { want: 60, fit: 60 } },
  limits: { auto_per_day: 2, auto_per_company_days: 30, score_per_run: 20 },
  shadow_days: 14,
};
const NOT_PLACES = /^(remote|hybrid|office|onsite|on-site|anywhere|from|the|and|or|in|within|only)$/i;

/* preferences.json → policy.json. The filters are rebuilt from the preferences every time; the switches, the bar and
 * the limits are kept from `previous` once they exist, because the user may have changed them.
 * Returns { policy, notes }: the notes say, in plain words, which rules are switched off and why. */
export function buildPolicy(prefs, previous = null, day = new Date().toISOString().slice(0, 10)) {
  const a = prefs?.agent ?? {}, notes = [];
  const places = (a.places?.length ? a.places : (prefs?.locations ?? []).flatMap((l) => String(l).split(/[^\p{L}]+/u)).filter((w) => w.length > 2 && !NOT_PLACES.test(w)));
  if (!places.length) notes.push("No places given: roles anywhere are kept.");
  const must = wordsToPattern(a.role_words);
  if (!must) notes.push("No role words given: every kind of role goes on to scoring, which is slow. Add a few words a wanted job title would contain.");
  const floor = prefs?.pay_floor ?? {};
  const yearly = typeof floor.amount === "number" && floor.amount > 0 && /^\s*(per\s+)?(year|annual)/i.test(floor.period ?? "year");
  if (!(typeof floor.amount === "number" && floor.amount > 0)) notes.push("No pay floor set: no role is dropped for its pay.");
  else if (!yearly) notes.push("The pay floor is not per year, and postings give yearly bands: no role is dropped for its pay. Give a yearly amount to switch this rule on.");
  const policy = {
    _note: "The rules of agent mode. The filters are generated from my/profile/preferences.json by `node scripts/agent.mjs setup --refresh`; change the preferences, not the patterns. The switches, the bar and the limits are yours: tell Claude what to change.",
    paused: previous?.paused ?? false,
    auto_submit: previous?.auto_submit ?? false,
    shadow_until: previous ? previous.shadow_until ?? null : plus(day, DEFAULTS.shadow_days),
    filters: {
      places: places.length ? [...new Set(places.map((p) => esc(String(p).trim().toLowerCase())))].join("|") : null,
      role_must_match: must,
      role_excluded: Object.fromEntries(Object.entries(a.roles_to_skip ?? {}).map(([why, words]) => [why, wordsToPattern(words)]).filter(([, p]) => p)),
      contract_excluded: wordsToPattern(a.contracts_to_skip),
      excluded_industries: (a.industries_to_skip ?? []).map((x) => String(x).trim().toLowerCase()).filter(Boolean),
      pay_floor: yearly ? { amount: floor.amount, currency: String(floor.currency ?? "EUR").toUpperCase() } : null,
      where_ok: ["single-office", "multi-office"],
      rejected_cooldown_days: typeof a.wait_after_rejection_days === "number" ? a.wait_after_rejection_days : 90,
    },
    bar: previous?.bar ?? structuredClone(DEFAULTS.bar),
    limits: previous?.limits ?? structuredClone(DEFAULTS.limits),
    auto_submit_boards: previous?.auto_submit_boards ?? ["greenhouse", "ashby"],
  };
  return { policy, notes };
}

/* How local a role really is. `places` is every place the posting lists, `place` the pattern of the user's places.
 *   single-office   the user's place is the only one listed
 *   multi-office    several places, and the posting's text names the user's place
 *   not-in-body     several places, but the text never mentions the user's: the team probably sits elsewhere */
export const whereOf = (places, text, place) => (!place || places.length <= 1 ? "single-office" : place.test(text ?? "") ? "multi-office" : "not-in-body");

const money = (n, currency) => `${Math.round(n / 100) / 10}k ${currency}`;

/* May this role go on to scoring? Rules only: no model reads a role that a rule excludes.
 * role = { id, url, company, title, contract, where, band, closed }
 * ctx  = { applied: Set of posting links already applied to,
 *          rejections: { company: "YYYY-MM-DD" of the latest rejection },
 *          companies: { company: { industry?, exclude?, review? } } from the watchlist,
 *          today }
 * → { stage: "dropped" | "applied" | "held" | "candidate", reason, flags } */
export function judge(role, P, ctx) {
  const F = P.filters, title = role.title ?? "", co = ctx.companies?.[role.company] ?? {};
  if (role.closed) return { stage: "dropped", reason: "the posting has closed" };
  if (ctx.applied?.has(role.url)) return { stage: "applied", reason: "already applied" };
  if (co.exclude) return { stage: "dropped", reason: `company excluded: ${co.exclude}` };
  const industry = (F.excluded_industries ?? []).find((x) => String(co.industry ?? "").toLowerCase().includes(x));
  if (industry) return { stage: "dropped", reason: `excluded industry: ${industry}` };
  if (F.contract_excluded) {
    const hit = `${role.contract ?? ""} · ${title}`.replace(/([a-z])([A-Z])/g, "$1 $2").match(rx(F.contract_excluded));
    if (hit) return { stage: "dropped", reason: `contract: ${hit[0].toLowerCase()}` };
  }
  for (const [why, re] of Object.entries(F.role_excluded ?? {})) if (rx(re).test(title)) return { stage: "dropped", reason: `role type: ${why}` };
  if (F.role_must_match && !rx(F.role_must_match).test(title)) return { stage: "dropped", reason: "not one of the roles you are looking for" };
  if (F.pay_floor && role.band && role.band.max < F.pay_floor.amount) return { stage: "dropped", reason: `pay band tops out at ${money(role.band.max, F.pay_floor.currency)}, under your floor of ${money(F.pay_floor.amount, F.pay_floor.currency)}` };
  const flags = [], rejected = ctx.rejections?.[role.company];
  if (rejected && days(rejected, ctx.today) < F.rejected_cooldown_days) flags.push(`${role.company} rejected an application ${days(rejected, ctx.today)} days ago`);
  if (co.review) return { stage: "held", reason: `company to look at first: ${co.review}`, flags };
  if (!F.where_ok.includes(role.where)) return { stage: "held", reason: "the posting lists your place but its text never mentions it: the team may sit elsewhere", flags };
  return { stage: "candidate", reason: null, flags };
}

/* A role's stage after the rules were applied again (every scan, and whenever the preferences change).
 * A rule always wins: a role that now breaks one leaves the queue, however far it had got. Otherwise the work already
 * done is kept: its scores, its prepared application, the user's decision, and a blocker found when reading the posting. */
const DONE = new Set(["scored", "prepared", "needs_you", "approved", "skipped"]);
export function settle(role, verdict) {
  const flags = verdict.flags ?? [];
  if (role.stage === "sent") return { flags };
  if (verdict.stage === "candidate" && DONE.has(role.stage)) return { flags };
  if (verdict.stage === "candidate" && role.blocker) return { stage: "dropped", reason: `found in the posting: ${role.blocker}`, flags };
  return { stage: verdict.stage, reason: verdict.reason, flags };
}

/* May this prepared application go out without asking the user?
 *   auto        yes: every rule passes and the user has switched sending-without-asking on
 *   needs_you   only with the user's yes; `why` lists every reason
 *   skip        no: not scored, scores far under the bar, or nothing prepared
 * Checked at the last moment, whatever earlier steps concluded.
 * role = { company, ats, where, flags, want: { score }, fit: { score }, package: { dir, checks_ok, questions: [{ question, blocks }] } }
 * ctx  = { today, autoToday: n, lastAutoByCompany: { company: "YYYY-MM-DD" } } */
export function decide(role, P, ctx) {
  const why = [], B = P.bar, fitMin = B.fit_min_by_company?.[role.company] ?? B.fit_min;
  const want = role.want?.score, fit = role.fit?.score;
  if (typeof want !== "number" || typeof fit !== "number") return { decision: "skip", why: ["not scored yet"] };
  if (want < B.prepare_from.want) return { decision: "skip", why: [`want score ${want} is under ${B.prepare_from.want}`] };
  if (fit < B.prepare_from.fit) return { decision: "skip", why: [`fit score ${fit} is under ${B.prepare_from.fit}`] };
  /* Hard stops: never automatic, whatever the scores. */
  const pk = role.package ?? {};
  if (!pk.dir) return { decision: "skip", why: ["no application prepared yet"] };
  if (!pk.checks_ok) why.push("the CV or the letter failed a check");
  /* Only questions the application cannot go out without hold it back; the rest are asked alongside. */
  const open = (pk.questions ?? []).filter((q) => q.blocks !== false);
  if (open.length) why.push(`${open.length} question${open.length === 1 ? "" : "s"} only you can answer before it goes out`);
  if (!P.filters.where_ok.includes(role.where)) why.push("the location is unclear");
  if (!P.auto_submit_boards.includes(role.ats)) why.push(`${role.ats ?? "this kind of"} forms are never sent for you`);
  for (const f of role.flags ?? []) why.push(f);
  /* The bar. */
  if (want < B.want_min) why.push(`want score ${want} is under the bar of ${B.want_min}`);
  if (fit < fitMin) why.push(`fit score ${fit} is under the bar of ${fitMin}`);
  /* Limits. */
  if (ctx.autoToday >= P.limits.auto_per_day) why.push(`the daily limit of ${P.limits.auto_per_day} applications sent without asking is used up`);
  const last = ctx.lastAutoByCompany?.[role.company];
  if (last && days(last, ctx.today) < P.limits.auto_per_company_days) why.push(`one application already went to ${role.company} without asking in the last ${P.limits.auto_per_company_days} days`);
  /* Switches. */
  if (P.paused) why.push("agent mode is paused");
  if (P.shadow_until && ctx.today <= P.shadow_until) why.push(`shadow mode until ${P.shadow_until}: every application needs your yes`);
  if (!P.auto_submit) why.push("sending without asking is switched off");
  return { decision: why.length ? "needs_you" : "auto", why };
}
/* What the rules alone would say, with shadow mode over and sending-without-asking on. Kept beside every decision. */
export const wouldDecide = (role, P, ctx) => decide(role, { ...P, shadow_until: null, auto_submit: true }, ctx).decision;

/* Shadow mode's report. decisions = [{ company, title, want, fit, would: "auto" | "needs_you", yours: "approve" | "skip" }]
 *   agreed to send    the rules would have sent it, and the user approved
 *   agreed to hold    the rules would have asked, and the user skipped
 *   keener            the rules would have asked, and the user approved      → the bar may be too high
 *   wouldHaveSent     the rules would have sent it, and the user skipped     → the one that matters
 * Ready means: enough decisions, and none of the last kind. Nothing here changes the policy. */
export const MIN_DECISIONS = 5;
export function shadowReport(decisions, P, day = new Date().toISOString().slice(0, 10)) {
  const known = (decisions ?? []).filter((d) => d.would && d.would !== "skip");
  const pick = (auto, yours) => known.filter((d) => (d.would === "auto") === auto && d.yours === yours);
  const r = { total: known.length, agreedSend: pick(true, "approve"), agreedHold: pick(false, "skip"), keener: pick(false, "approve"), wouldHaveSent: pick(true, "skip") };
  r.daysLeft = P.shadow_until ? days(day, P.shadow_until) : null;
  r.ready = r.total >= MIN_DECISIONS && r.wouldHaveSent.length === 0;
  r.verdict = r.wouldHaveSent.length ? `Not ready: ${r.wouldHaveSent.length} application${r.wouldHaveSent.length > 1 ? "s" : ""} you skipped would have gone out without asking (${r.wouldHaveSent.map((d) => d.company).join(", ")}). Raise the bar or stay in shadow mode.`
    : r.total < MIN_DECISIONS ? `Too early to say: ${r.total} of ${MIN_DECISIONS} decisions so far, none against you.`
    : `Ready: ${r.total} decisions, and nothing you skipped would have gone out without asking.`;
  return r;
}
