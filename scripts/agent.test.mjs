/* The rules of agent mode, tested without the network or anything private:  node --test scripts/agent.test.mjs
 * Every person and company here is invented. */
import test from "node:test";
import assert from "node:assert/strict";
import fs from "fs";
import { ROOT, payBand, amount, parsePostingRef } from "./lib.mjs";
import { wordsToPattern, rx, buildPolicy, whereOf, judge, settle, decide, wouldDecide, shadowReport, DEFAULTS } from "./agent-rules.mjs";
import { planField, planForm, ashbyScripts } from "./form-fill-ashby.mjs";

const TODAY = "2030-03-20";
const template = JSON.parse(fs.readFileSync(`${ROOT}/templates/profile/preferences.json`, "utf8"));
const prefs = { ...template, pay_floor: { amount: 50000, currency: "EUR", period: "year, gross" }, agent: { ...template.agent, industries_to_skip: ["tobacco", "gambling"] } };
const built = buildPolicy(prefs, null, "2030-03-01");
/* The rules as they are once shadow mode is over and the user has switched sending-without-asking on. */
const P = { ...built.policy, shadow_until: null, auto_submit: true };

/* ---------- reading pay bands ---------- */
test("pay: a decimal before the k is thousands (€127.5K is 127,500)", () => {
  assert.equal(amount("127.5", "K"), 127500);
  assert.deepEqual(payBand("Salary: €127.5K - €150K", "EUR"), { min: 127500, max: 150000, on_place_line: false });
});
test("pay: dots and commas as thousands separators, with or without cents", () => {
  for (const t of ["€60.000 – €80.000", "€60,000 - €80,000", "EUR 60,000 to 80,000.00", "€60-80k", "€60k–€80k"]) assert.deepEqual([payBand(t, "EUR").min, payBand(t, "EUR").max], [60000, 80000], t);
});
test("pay: the line naming the user's place wins", () => assert.deepEqual(payBand("Berlin: €70k-€90k\nLisbon: €45k-€55k", "EUR", /lisbon/i), { min: 45000, max: 55000, on_place_line: true }));
test("pay: only the user's currency, and only yearly figures", () => {
  assert.equal(payBand("$120K – $150K • Offers Equity", "EUR"), null);
  assert.deepEqual(payBand("$120K – $150K • Offers Equity", "USD").max, 150000);
  assert.equal(payBand("CA$120,000 - CA$150,000", "USD"), null, "Canadian dollars are not US dollars");
  assert.equal(payBand("€25 - €30 per hour", "EUR"), null);
  assert.equal(payBand("3 - 5 years of experience", "EUR"), null);
  assert.equal(payBand("", "EUR"), null);
});

/* ---------- from preferences to rules ---------- */
test("words: whole words in any case, a star for any ending, a space also finds a hyphen", () => {
  const re = rx(wordsToPattern(["intern", "account executive", "market*", "part time"]));
  for (const t of ["Marketing Intern", "ACCOUNT  EXECUTIVE, Iberia", "Senior Marketer", "Designer (part-time)"]) assert.ok(re.test(t), t);
  for (const t of ["Internal Tools Lead", "International Brand Lead", "Accounts Lead", "Supermarket Buyer"]) assert.ok(!re.test(t), t);
  assert.equal(wordsToPattern([]), null);
  assert.ok(rx(wordsToPattern(["gestão"])).test("Gestão de Marca") && !rx(wordsToPattern(["gest"])).test("Gestão de Marca"), "accented letters count as letters");
});
test("policy: a new one starts careful (shadow mode on, nothing sent without asking)", () => {
  assert.equal(built.policy.auto_submit, false); assert.equal(built.policy.paused, false);
  assert.equal(built.policy.shadow_until, "2030-03-15");
  assert.deepEqual(built.policy.bar, DEFAULTS.bar);
  assert.deepEqual(built.policy.filters.pay_floor, { amount: 50000, currency: "EUR" });
});
test("policy: the template's preferences alone say which rules are off", () => {
  const { policy, notes } = buildPolicy(template, null, TODAY);
  assert.equal(policy.filters.pay_floor, null); assert.match(notes.join(" "), /No pay floor set/);
  assert.match(buildPolicy({ ...prefs, pay_floor: { amount: 2500, currency: "EUR", period: "month, net" } }).notes.join(" "), /not per year/);
  assert.match(buildPolicy({ locations: [] }).notes.join(" "), /No places given.*No role words given/);
});
test("policy: places come from the locations when none are listed, without 'remote'", () => assert.equal(buildPolicy({ locations: ["Lisbon", "Remote (Portugal)"] }).policy.filters.places, "lisbon|portugal"));
test("policy: a refresh rebuilds the filters and keeps the user's switches, bar and limits", () => {
  const mine = { ...built.policy, paused: true, auto_submit: true, shadow_until: null, bar: { ...DEFAULTS.bar, want_min: 85 }, limits: { ...DEFAULTS.limits, auto_per_day: 1 } };
  const { policy } = buildPolicy({ ...prefs, agent: { ...prefs.agent, role_words: ["finance"] } }, mine, TODAY);
  assert.ok(rx(policy.filters.role_must_match).test("Finance Lead"));
  assert.deepEqual([policy.paused, policy.auto_submit, policy.shadow_until, policy.bar.want_min, policy.limits.auto_per_day], [true, true, null, 85, 1]);
});

/* ---------- the filter ---------- */
const ctx = { today: TODAY, applied: new Set(["https://jobs.example.com/acme/111"]), rejections: { Globex: "2030-03-15", Initech: "2029-06-01" },
  companies: { "Smoke Co": { industry: "Tobacco products" }, "Lucky Spin": { exclude: "a friend's bad experience there" }, Umbrella: { review: "check which office the team is in" } } };
const role = (o) => ({ id: "1", url: "https://jobs.example.com/acme/1", company: "Acme", title: "Senior Brand Marketing Manager", where: "single-office", band: null, contract: null, ...o });

test("filter: a wanted role goes on to scoring", () => assert.deepEqual(judge(role({}), P, ctx), { stage: "candidate", reason: null, flags: [] }));
for (const t of ["Sales Manager, Iberia", "Account Executive", "Business Development Lead, Marketing"]) test(`filter: role type dropped with its reason: ${t}`, () => assert.deepEqual(judge(role({ title: t }), P, ctx), { stage: "dropped", reason: "role type: sales" }));
test("filter: too junior is dropped", () => assert.equal(judge(role({ title: "Junior Marketing Associate" }), P, ctx).reason, "role type: too junior"));
test("filter: a title with none of the wanted words is dropped", () => assert.equal(judge(role({ title: "Staff Accountant" }), P, ctx).reason, "not one of the roles you are looking for"));
test("filter: with no role words, every title passes that rule", () => assert.equal(judge(role({ title: "Staff Accountant" }), { ...P, filters: { ...P.filters, role_must_match: null } }, ctx).stage, "candidate"));
test("filter: an excluded industry is dropped whatever the title", () => assert.equal(judge(role({ company: "Smoke Co" }), P, ctx).reason, "excluded industry: tobacco"));
test("filter: an excluded company is dropped with the user's own reason", () => assert.match(judge(role({ company: "Lucky Spin" }), P, ctx).reason, /^company excluded: a friend/));
test("filter: a company to look at first is held for the user", () => assert.equal(judge(role({ company: "Umbrella" }), P, ctx).stage, "held"));
test("filter: a posting that lists the place but never mentions it is held, not scored", () => assert.match(judge(role({ where: "not-in-body" }), P, ctx).reason, /may sit elsewhere/));
test("filter: a band under the pay floor is dropped", () => assert.equal(judge(role({ band: { min: 30000, max: 42000 } }), P, ctx).reason, "pay band tops out at 42k EUR, under your floor of 50k EUR"));
test("filter: a band that reaches the floor stays, and so does a role with no band", () => { assert.equal(judge(role({ band: { min: 42000, max: 50000 } }), P, ctx).stage, "candidate"); assert.equal(judge(role({ band: null }), P, ctx).stage, "candidate"); });
test("filter: with no floor set, pay drops nothing", () => assert.equal(judge(role({ band: { min: 1, max: 20000 } }), { ...P, filters: { ...P.filters, pay_floor: null } }, ctx).stage, "candidate"));
test("filter: the contract the board states is checked, and so is the title", () => {
  assert.equal(judge(role({ contract: "Temporary" }), P, ctx).reason, "contract: temporary");
  assert.equal(judge(role({ title: "Brand Marketing Manager (Freelance)" }), P, ctx).reason, "contract: freelance");
  assert.equal(judge(role({ contract: "FullTime" }), P, ctx).stage, "candidate");
});
test("filter: a role already applied to is not a candidate", () => assert.equal(judge(role({ url: "https://jobs.example.com/acme/111" }), P, ctx).stage, "applied"));
test("filter: a closed posting is dropped", () => assert.equal(judge(role({ closed: "2030-03-18" }), P, ctx).reason, "the posting has closed"));
test("filter: a recent rejection is noted, not dropped; an old one is forgotten", () => {
  const v = judge(role({ company: "Globex" }), P, ctx);
  assert.equal(v.stage, "candidate"); assert.deepEqual(v.flags, ["Globex rejected an application 5 days ago"]);
  assert.deepEqual(judge(role({ company: "Initech" }), P, ctx).flags, []);
});
test("filter: applying the rules again keeps the work done, and a rule still wins", () => {
  const pass = { stage: "candidate", reason: null, flags: [] }, broke = { stage: "dropped", reason: "role type: sales" };
  assert.deepEqual(settle({ stage: "new" }, pass), { stage: "candidate", reason: null, flags: [] });
  for (const stage of ["scored", "prepared", "needs_you", "approved", "skipped", "sent"]) assert.deepEqual(settle({ stage }, pass), { flags: [] }, stage);
  assert.deepEqual(settle({ stage: "scored" }, broke), { stage: "dropped", reason: "role type: sales", flags: [] });
  assert.deepEqual(settle({ stage: "sent" }, { stage: "applied", reason: "already applied" }), { flags: [] }, "what went out stays on record as sent");
  assert.equal(settle({ stage: "dropped", blocker: "needs a move abroad" }, pass).stage, "dropped", "a blocker found in the posting is not forgotten, so the role is not scored twice");
  assert.equal(settle({ stage: "dropped", reason: "the posting has closed" }, pass).stage, "candidate", "a role dropped by a rule that no longer applies comes back");
});
test("where: one place, several places named in the text, several places not named", () => {
  assert.equal(whereOf(["Lisbon"], "", /lisbon/i), "single-office");
  assert.equal(whereOf(["Lisbon", "Madrid"], "Our Lisbon team…", /lisbon/i), "multi-office");
  assert.equal(whereOf(["Lisbon", "Madrid"], "Join us in Madrid.", /lisbon/i), "not-in-body");
});

/* ---------- the gate ---------- */
const g = { today: TODAY, autoToday: 0, lastAutoByCompany: {} };
const ready = (o) => ({ company: "Acme", ats: "greenhouse", where: "single-office", flags: [], want: { score: 85 }, fit: { score: 78 }, package: { dir: "applications/x", checks_ok: true, questions: [] }, ...o });
const says = (r, p = P, c = g) => decide(r, p, c).decision;
test("gate: above the bar, inside the limits, switch on: may go out without asking", () => assert.deepEqual(decide(ready({}), P, g), { decision: "auto", why: [] }));
test("gate: a brand-new policy never sends without asking", () => {
  const d = decide(ready({}), built.policy, { ...g, today: "2030-03-05" });
  assert.equal(d.decision, "needs_you"); assert.match(d.why.join("; "), /shadow mode until 2030-03-15.*switched off/);
  assert.equal(wouldDecide(ready({}), built.policy, { ...g, today: "2030-03-05" }), "auto", "what the rules alone would say is still known");
});
test("gate: shadow mode over, but the switch still off: needs the user", () => assert.deepEqual(decide(ready({}), { ...P, auto_submit: false }, g).why, ["sending without asking is switched off"]));
test("gate: shadow mode turns every decision into a question", () => assert.equal(says(ready({}), { ...P, shadow_until: "2030-03-31" }), "needs_you"));
test("gate: the pause switch stops everything", () => assert.equal(says(ready({}), { ...P, paused: true }), "needs_you"));
test("gate: fit under the bar needs the user; far under is skipped", () => { assert.equal(says(ready({ fit: { score: 66 } })), "needs_you"); assert.equal(says(ready({ fit: { score: 40 } })), "skip"); });
test("gate: want under the bar needs the user; far under is skipped", () => { assert.equal(says(ready({ want: { score: 65 } })), "needs_you"); assert.equal(says(ready({ want: { score: 40 } })), "skip"); });
test("gate: one company can have a higher bar", () => {
  const strict = { ...P, bar: { ...P.bar, fit_min_by_company: { Hooli: 80 } } };
  assert.equal(says(ready({ company: "Hooli", fit: { score: 78 } }), strict), "needs_you"); assert.equal(says(ready({ company: "Hooli", fit: { score: 81 } }), strict), "auto");
});
test("gate: the daily limit", () => assert.match(decide(ready({}), P, { ...g, autoToday: 2 }).why.join(), /daily limit of 2/));
test("gate: one per company within the limit's days", () => {
  assert.match(decide(ready({}), P, { ...g, lastAutoByCompany: { Acme: "2030-03-05" } }).why.join(), /already went to Acme/);
  assert.equal(says(ready({}), P, { ...g, lastAutoByCompany: { Acme: "2030-01-05" } }), "auto");
});
test("gate: a company that rejected the user recently needs the user", () => assert.equal(says(ready({ flags: ["Acme rejected an application 5 days ago"] })), "needs_you"));
test("gate: a question only the user can answer is a hard stop", () => assert.match(decide(ready({ package: { dir: "x", checks_ok: true, questions: [{ question: "Notice period?", blocks: true }] } }), P, g).why[0], /1 question only you can answer/));
test("gate: a question that does not block (pay, for a later call) does not hold it back", () => assert.equal(says(ready({ package: { dir: "x", checks_ok: true, questions: [{ question: "Pay if asked?", blocks: false }] } })), "auto"));
test("gate: a failed check is a hard stop", () => assert.equal(says(ready({ package: { dir: "x", checks_ok: false } })), "needs_you"));
test("gate: an unclear location is a hard stop", () => assert.equal(says(ready({ where: "not-in-body" })), "needs_you"));
test("gate: a form the scripts cannot fill is never sent for the user", () => assert.match(decide(ready({ ats: "lever" }), P, g).why[0], /lever forms are never sent/));
test("gate: nothing prepared, or not scored: skipped", () => { assert.equal(says(ready({ package: undefined })), "skip"); assert.equal(says(ready({ want: undefined })), "skip"); });

/* ---------- shadow mode ---------- */
test("shadow: one application the user skipped that would have gone out alone means not ready", () => {
  const d = (would, yours, company) => ({ id: company, company, title: "Brand Lead", want: 80, fit: 75, would, yours });
  const agree = [d("auto", "approve", "Acme"), d("auto", "approve", "Globex"), d("needs_you", "skip", "Initech"), d("needs_you", "approve", "Hooli"), d("auto", "approve", "Umbrella")];
  const ok = shadowReport(agree, { shadow_until: "2030-03-24" }, TODAY);
  assert.equal(ok.ready, true); assert.equal(ok.keener.length, 1); assert.equal(ok.agreedHold.length, 1); assert.equal(ok.daysLeft, 4); assert.match(ok.verdict, /^Ready: 5 decisions/);
  const bad = shadowReport([...agree, d("auto", "skip", "Vandelay")], { shadow_until: "2030-03-24" }, TODAY);
  assert.equal(bad.ready, false); assert.match(bad.verdict, /^Not ready: 1 application you skipped would have gone out without asking \(Vandelay\)/);
  assert.match(shadowReport(agree.slice(0, 2), { shadow_until: null }, TODAY).verdict, /^Too early to say: 2 of 5/);
  assert.equal(shadowReport([d("skip", "skip", "Acme")], {}, TODAY).total, 0, "an application the rules skipped is not comparable");
});

/* ---------- Ashby forms ---------- */
const C = { name: "Alex Example", email: "alex@example.com", phone: "+1 555 0100", linkedin: "https://www.linkedin.com/in/alex-example", website: "", portfolio: "https://alex.example.com", location: "Lisbon, Portugal" };
const A = { text: { "why do you want": "Because.", "country are you based": "Portugal" }, picks: [{ label: "european time zone", options: ["Yes"] }], leave: ["consenting to the use of AI"] };
const F = { cv: "/tmp/Alex_Example_CV.pdf", letter: null };
const field = (f) => ({ required: true, options: [], survey: false, path: "p", ...f });
test("ashby: each kind of question gets the right answer, or none", () => {
  const plan = (f) => planField(field(f), A, C, F);
  assert.deepEqual(plan({ title: "Name", type: "String", path: "_systemfield_name" }), { kind: "text", value: "Alex Example" });
  assert.deepEqual(plan({ title: "Email", type: "Email" }), { kind: "text", value: "alex@example.com" });
  assert.deepEqual(plan({ title: "Resume", type: "File" }), { kind: "file", value: "/tmp/Alex_Example_CV.pdf" });
  assert.equal(plan({ title: "Cover letter", type: "File" }), null, "no letter on file: nothing attached");
  assert.equal(plan({ title: "A screenshot of your best campaign", type: "File" }), null, "another file is never the CV");
  assert.deepEqual(plan({ title: "Why do you want to join us?", type: "LongText" }), { kind: "text", value: "Because." });
  assert.deepEqual(plan({ title: "Are you in an European time zone?", type: "Boolean" }), { kind: "pick", value: ["Yes"] });
  assert.equal(plan({ title: "Have you worked at a startup?", type: "Boolean" }), null, "no answer on file: not guessed");
  assert.deepEqual(plan({ title: "What country are you based in?", type: "Location" }), { kind: "location", value: "Portugal" });
  assert.deepEqual(plan({ title: "Your location", type: "Location" }), { kind: "location", value: "Lisbon, Portugal" });
  assert.deepEqual(plan({ title: "LinkedIn profile, personal website, or GitHub URL", type: "String" }), { kind: "text", value: "https://www.linkedin.com/in/alex-example" });
  assert.deepEqual(plan({ title: "Portfolio", type: "Url" }), { kind: "text", value: "https://alex.example.com" });
  assert.equal(plan({ title: "GitHub profile", type: "String" }), null, "no such link in the profile");
  assert.equal(plan({ title: "What yearly pay do you expect?", type: "String" }), null, "pay only from the prepared answers");
  assert.deepEqual(plan({ title: "By selecting Yes, I am consenting to the use of AI for evaluating my candidacy.", type: "Boolean" }), { kind: "leave" });
  assert.deepEqual(plan({ title: "What is your gender identity?", type: "ValueSelect", survey: true }), { kind: "leave" });
});
test("ashby: the plan lists what will be typed, what is the user's, and what is required but unanswered", () => {
  const fields = [{ title: "Name", type: "String", path: "_systemfield_name" }, { title: "Resume", type: "File" }, { title: "Notice period", type: "String" }, { title: "Notice period", type: "String", required: false },
    { title: "Gender", type: "ValueSelect", survey: true, required: false }].map(field);
  const plan = planForm(fields, A, C, F);
  assert.deepEqual(plan.fill.map((q) => [q.title, q.kind]), [["Name", "text"], ["Resume", "file"]]);
  assert.deepEqual(plan.missing, ["Notice period"]);
  assert.deepEqual(plan.check.map((q) => q.nth), [0, 0, 0, 1, 0], "two questions with one title are told apart");
  assert.equal(plan.check[4].yours, true);
  const s = ashbyScripts({ key: "0000-aaaa", form: "https://jobs.ashbyhq.com/acme/0000-aaaa/application", company: "Acme", role: "Brand Lead */ x" }, plan);
  for (const src of [s.fill, s.check]) assert.equal(typeof new Function(`return (${src})`)(), "function", "each script is one well-formed function");
  assert.ok(!/\.click\([^)]*submit|type=submit/i.test(s.fill + s.check), "nothing in the scripts presses Submit");
});

/* ---------- posting links ---------- */
test("links: the three job boards are recognised", () => {
  assert.deepEqual(parsePostingRef("https://job-boards.greenhouse.io/acme/jobs/1234567"), { ats: "greenhouse", board: "acme", id: "1234567" });
  assert.deepEqual(parsePostingRef("https://jobs.ashbyhq.com/acme/0000-aaaa"), { ats: "ashby", board: "acme", id: "0000-aaaa" });
  assert.deepEqual(parsePostingRef("https://jobs.lever.co/acme/1111-bbbb/apply"), { ats: "lever", board: "acme", id: "1111-bbbb" });
  assert.equal(parsePostingRef("https://www.example.com/careers/42"), null);
});
