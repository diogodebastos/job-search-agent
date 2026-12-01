#!/usr/bin/env node
/* Prepare two browser scripts that pre-fill a Greenhouse or Ashby application form. They never submit.
 *   node scripts/form-fill.mjs my/applications/<folder> [--cv <pdf inside the folder>]
 *
 * Use this only when the user asks you to fill the form in for them. It needs a
 * browser tool that can run Playwright code (the Playwright MCP server's
 * browser_run_code_unsafe, with `filename`). With any other browser tool, fill the
 * form by hand and follow the same rules (see "Pre-fill the form" in the apply skill).
 *
 * Reads <folder>/form-fill.json, <folder>/meta.json and my/profile/contact.json. Writes
 *   .playwright-mcp/<folder>/fill.js    fills the form in the tab showing the posting
 *   .playwright-mcp/<folder>/check.js   reads every field back: ok / YOURS / EMPTY
 * Each script finds its own tab by the posting link, so several forms can be filled
 * at once, one tab each. Delete the folder after the user has submitted.
 *
 * form-fill.json:
 *   { "text":  { "Preferred First Name": "Alex" },                  extra text boxes, by label
 *     "picks": [ { "label": "authorised to work", "options": ["Yes"] },
 *                { "label": "In what cities", "options": ["Lisbon", "Remote"] } ],   dropdowns, by part of the label
 *     "leave": ["Gender", "consent"] }                              questions only the user may answer
 * Name, email, phone (dial code picked separately), LinkedIn, website and the CV come from the profile.
 * An Ashby form (a jobs.ashbyhq.com link) uses the same file, plus "location": "Lisbon, Portugal" for its
 * location questions; its questions are read from the job board first. See form-fill-ashby.mjs.
 */
import fs from "fs";
import path from "path";
import { ROOT, readJson, contact, parsePostingRef, ashbyForm } from "./lib.mjs";
import { planForm, ashbyScripts } from "./form-fill-ashby.mjs";

const args = process.argv.slice(2);
const dir = args[0] && !args[0].startsWith("--") ? path.resolve(args[0]) : null;
const meta = dir && readJson(path.join(dir, "meta.json")), answers = dir && readJson(path.join(dir, "form-fill.json"));
if (!meta?.url || !answers) { console.log("usage: form-fill.mjs my/applications/<folder> [--cv <file>]   (the folder needs meta.json with the posting link, and form-fill.json)"); process.exit(2); }
const c = contact();
const base = (c.name || "CV").trim().replace(/[^\p{L}\p{N}]+/gu, "_").replace(/^_|_$/g, "");
const cvArg = args.includes("--cv") ? args[args.indexOf("--cv") + 1] : null;
const cv = [cvArg && path.join(dir, cvArg), path.join(dir, "brand", `${base}_CV.pdf`), path.join(dir, `${base}_CV.pdf`)].filter(Boolean).find((f) => fs.existsSync(f));
if (!cv) { console.log("No CV PDF in the folder yet: run render.mjs first."); process.exit(2); }

const ref = parsePostingRef(meta.url);
if (ref?.ats === "ashby") {
  let fields;
  try { fields = await ashbyForm(ref.board, ref.id); } catch { console.log("Could not read this form's questions from Ashby. Fill it in by hand, following the rules in the apply skill."); process.exit(3); }
  const letter = [path.join(path.dirname(cv), `${base}_Cover_Letter.pdf`), path.join(dir, `${base}_Cover_Letter.pdf`)].find((f) => fs.existsSync(f)) ?? null;
  const plan = planForm(fields, answers, c, { cv, letter });
  const scripts = ashbyScripts({ key: ref.id, form: `https://jobs.ashbyhq.com/${ref.board}/${ref.id}/application`, company: meta.company, role: meta.role }, plan);
  save(scripts.fill, scripts.check);
  if (plan.missing.length) console.log(`Required questions with no answer in form-fill.json (they will read EMPTY; ask the user, never guess):\n${plan.missing.map((q) => `  - ${q}`).join("\n")}`);
  process.exit(0);
}

const [first, ...rest] = (c.name ?? "").trim().split(/\s+/);
const phone = (c.phone ?? "").trim(), dial = phone.match(/^\+(\d{1,3})[\s-]/)?.[1] ?? null;
const u = new URL(meta.url);
const key = u.searchParams.get("gh_jid") ?? u.pathname.split("/").filter(Boolean).find((s) => /\d{5,}/.test(s)) ?? u.hostname;
const C = { key, first, last: rest.join(" "), email: c.email, dial, national: dial ? phone.replace(/^\+\d{1,3}[\s-]*/, "") : phone, linkedin: c.linkedin, website: c.website || c.portfolio, cv, text: answers.text ?? {}, picks: answers.picks ?? [] };

const locate = `
  const p = page.context().pages().find((x) => x.url().includes(C.key));
  if (!p) return "No open tab shows this posting (" + C.key + "): open it first.";
  const f = p.frames().find((x) => /greenhouse\\.io\\/embed\\/job_app/.test(x.url())) ?? p.mainFrame();`;
const picked = `(box) => box.evaluate((e) => { let b = e; for (let i = 0; i < 6 && b && !b.querySelector('[class*="single-value"], [class*="multi-value__label"]'); i++) b = b.parentElement; return b ? [...b.querySelectorAll('[class*="single-value"], [class*="multi-value__label"]')].map((x) => x.textContent.trim()) : []; })`;

const fill = `async (page) => {
  /* Pre-fills the application form for ${meta.company} · ${meta.role}. NEVER submits. */
  const C = ${JSON.stringify(C, null, 2)};${locate}
  const log = [];
  const step = async (name, fn) => { try { await fn(); log.push("ok   " + name); } catch (e) { log.push("FAIL " + name + ": " + String(e.message).split("\\n")[0].slice(0, 140)); } };
  const text = (label, value) => value && step(label, () => f.getByLabel(label, { exact: false }).first().fill(value, { timeout: 5000 }));
  const chosen = ${picked};
  /* Dropdowns: open, type a few letters, click the option, then confirm it stuck (lists that take several answers sometimes drop one). */
  const pick = (label, option) => step(label + " = " + option, async () => {
    const box = f.getByRole("combobox", { name: new RegExp(label.replace(/[.*+?^\${}()|[\\]\\\\]/g, "\\\\$&"), "i") }).first();
    for (let attempt = 0; attempt < 2; attempt++) {
      if ((await chosen(box)).includes(option)) return;
      await box.click({ timeout: 5000 });
      await box.pressSequentially(option.slice(0, 10), { delay: 40 });
      const exact = f.getByRole("option", { name: option, exact: true }).first();
      await ((await exact.count()) ? exact : f.getByRole("option", { name: option }).first()).click({ timeout: 5000 });
      await p.keyboard.press("Escape");
    }
    if (!(await chosen(box)).includes(option)) throw new Error("did not stick");
  });
  /* A form filled before the page has settled loses its first fields: wait, and re-check the names at the end. */
  await f.locator("#first_name").waitFor({ timeout: 15000 });
  await p.waitForTimeout(2500);
  const names = async () => { await step("First Name", () => f.locator("#first_name").fill(C.first)); await step("Last Name", () => f.locator("#last_name").fill(C.last)); };
  await names();
  await text("Email", C.email);
  /* The "Country" box beside Phone is the dial-code picker ("Portugal +351"); the phone box then takes the number without the code. */
  if (C.dial && (await f.locator("#country").count())) await step("Phone country +" + C.dial, async () => {
    const box = f.locator("#country");
    await box.click({ timeout: 5000 });
    await box.pressSequentially("+" + C.dial, { delay: 40 });
    await f.getByRole("option", { name: new RegExp("\\\\+" + C.dial + "$") }).first().click({ timeout: 5000 });
  });
  if (C.national) await step("Phone", () => f.locator("#phone").fill(C.national, { timeout: 5000 }));
  await step("CV", () => f.locator("#resume").setInputFiles(C.cv));
  await text("LinkedIn", C.linkedin);
  await text("Website", C.website);
  for (const [label, value] of Object.entries(C.text)) await text(label, value);
  for (const q of C.picks) for (const o of q.options) await pick(q.label, o);
  await p.keyboard.press("Escape");
  if (!(await f.locator("#first_name").inputValue()) || !(await f.locator("#last_name").inputValue())) await names();
  return log.join("\\n") + "\\nNot submitted. Run check.js next.";
}
`;

const check = `async (page) => {
  /* Reads back the form for ${meta.company} · ${meta.role}. Changes nothing. */
  const C = ${JSON.stringify({ key, leave: answers.leave ?? [] })};${locate}
  const s = await f.evaluate((leave) => {
    const rows = [];
    for (const lab of document.querySelectorAll("label")) {
      const el = lab.htmlFor && document.getElementById(lab.htmlFor); if (!el || el.type === "file") continue;
      let b = el; for (let i = 0; i < 6 && b && !b.querySelector('[class*="single-value"], [class*="multi-value__label"]'); i++) b = b.parentElement;
      const picks = el.getAttribute("role") === "combobox" && b ? [...b.querySelectorAll('[class*="single-value"], [class*="multi-value__label"]')].map((x) => x.textContent.trim()) : [];
      const name = lab.textContent.trim().replace(/\\s+/g, " ").slice(0, 60);
      /* Email and phone are confirmed without being printed. */
      const value = el.type === "checkbox" ? (el.checked ? "checked" : "") : picks.length ? picks.join(" | ") : /email|phone/i.test(name) ? (el.value ? "(set)" : "") : el.value;
      const mine = leave.some((l) => name.toLowerCase().includes(l.toLowerCase()));
      rows.push((value ? "ok    " : mine ? "YOURS " : name.endsWith("*") ? "EMPTY " : "      ") + name + " => " + (value || "(empty)"));
    }
    return { rows, cv: (document.body.innerText.match(/[\\w .-]+\\.pdf/i) || ["(no file attached)"])[0],
      errors: [...document.querySelectorAll('[class*="error"], [aria-invalid="true"]')].map((x) => (x.textContent || x.id).trim().slice(0, 80)).filter(Boolean).slice(0, 8),
      sent: /thank you for applying|application (has been|was) (received|submitted)/i.test(document.body.innerText) };
  }, C.leave);
  return s.rows.join("\\n") + "\\nCV attached: " + s.cv + "\\nErrors shown: " + (s.errors.join("; ") || "none") + "\\nAlready submitted: " + s.sent;
}
`;

save(fill, check);

function save(fill, check) {
  for (const src of [fill, check]) new Function("return (" + src + ")"); /* fail here, not in the browser, if a script is malformed */
  const out = path.join(ROOT, ".playwright-mcp", path.basename(dir));
  fs.mkdirSync(out, { recursive: true });
  fs.writeFileSync(path.join(out, "fill.js"), fill);
  fs.writeFileSync(path.join(out, "check.js"), check);
  console.log(`${path.relative(ROOT, out)}/fill.js and check.js are ready (CV: ${path.relative(dir, cv)}).`);
  console.log("Open the posting in the browser, run fill.js, then check.js. Leave Submit, any CAPTCHA and the YOURS fields to the user.");
}
