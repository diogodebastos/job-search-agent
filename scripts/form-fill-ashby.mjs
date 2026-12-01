/* The Ashby half of form-fill.mjs: an application form at jobs.ashbyhq.com/<board>/<job id>/application.
 * Like the Greenhouse half, it writes two browser scripts that fill the form and read it back. They never press
 * Submit and never touch a CAPTCHA.
 *
 * The form's questions come from ashbyForm() in lib.mjs; on the page each question is one block whose label is the
 * question's title. Answers come from the same form-fill.json:
 *   text:     { "<part of the question>": "answer" }                     text, long-text, link and number questions
 *   picks:    [{ "label": "<part of the question>", "options": ["Yes"] }]   yes/no, one-of and any-of questions
 *   location: "Lisbon, Portugal"                                          location questions (default: the profile's location)
 *   leave:    ["<part of the question>"]                                  the user's to answer; reported as YOURS
 * Name, email, phone, LinkedIn, website and the CV are filled from the profile without being listed.
 * A question with no answer is left empty, never guessed, and reported: EMPTY when the form requires it. */

const norm = (s) => String(s ?? "").toLowerCase().replace(/\s+/g, " ").trim();
const has = (title, part) => norm(title).includes(norm(part));

/* What goes into one question, or null when there is nothing for it.
 * → { kind: "text" | "pick" | "file" | "location" | "leave", value } */
export function planField(f, answers, contact, files) {
  const t = f.title, name = String(contact.name ?? "").trim();
  const text = Object.entries(answers.text ?? {}).find(([k]) => has(t, k))?.[1];
  const pick = (answers.picks ?? []).find((p) => has(t, p.label))?.options;
  const value = (v) => (v ? { kind: "text", value: String(v) } : null);
  if (f.survey || (answers.leave ?? []).some((l) => has(t, l))) return { kind: "leave" };
  if (f.type === "File") return /resume|\bcv\b|curriculum/i.test(t) ? { kind: "file", value: files.cv } : /cover letter/i.test(t) && files.letter ? { kind: "file", value: files.letter } : null;
  if (["Boolean", "ValueSelect", "MultiValueSelect"].includes(f.type)) return pick?.length ? { kind: "pick", value: pick } : null;
  if (f.type === "Location") { const v = text ?? answers.location ?? contact.location; return v ? { kind: "location", value: String(v) } : null; }
  if (text != null) return value(text);
  if (f.type === "Email" || f.path === "_systemfield_email") return value(contact.email);
  if (f.path === "_systemfield_name" || /^(full |first and last )?name$/i.test(t.trim())) return value(name);
  if (/^first name/i.test(t)) return value(name.split(/\s+/)[0]);
  if (/^last name|^surname/i.test(t)) return value(name.split(/\s+/).slice(1).join(" "));
  if (f.type === "Phone" || /^phone/i.test(t)) return value(contact.phone);
  /* A link question that names one site gets that link; one that offers several ("LinkedIn, website or GitHub") gets LinkedIn. */
  if (/linkedin/i.test(t)) return value(contact.linkedin);
  if (/github/i.test(t)) return value(contact.github);
  if (/^(personal )?(website|portfolio)|website( or portfolio)?$/i.test(t.trim())) return value(contact.website || contact.portfolio);
  return null;
}

/* Questions with the same title are told apart by their order on the form. */
const numbered = (fields) => { const seen = {}; return fields.map((f) => { const k = norm(f.title); seen[k] = (seen[k] ?? -1) + 1; return { ...f, nth: seen[k] }; }); };

/* Everything the two scripts need, worked out here so the browser only has to type: → { fill, check, missing } */
export function planForm(fields, answers, contact, files) {
  const rows = numbered(fields).map((f) => ({ f, plan: planField(f, answers, contact, files) }));
  return {
    fill: rows.filter((r) => r.plan && r.plan.kind !== "leave").map(({ f, plan }) => ({ title: f.title, nth: f.nth, type: f.type, required: f.required, kind: plan.kind, value: plan.value })),
    check: rows.map(({ f, plan }) => ({ title: f.title, nth: f.nth, type: f.type, required: f.required, yours: plan?.kind === "leave" })),
    missing: rows.filter((r) => !r.plan && r.f.required).map((r) => r.f.title),
  };
}

/* The two functions below run in the browser tool, not here: each is written out whole into its script, so it may use
 * nothing from this file. */
async function fillInBrowser(page, C) {
  const p = page.context().pages().find((x) => x.url().includes(C.key));
  if (!p) return "No open tab shows this posting (" + C.key + "): open it first.";
  if (!/\/application\b/.test(p.url())) await p.goto(C.form, { waitUntil: "domcontentloaded" });
  const norm = (s) => String(s ?? "").toLowerCase().replace(/\s+/g, " ").trim();
  const exactly = (s) => new RegExp("^\\s*" + s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/\s+/g, "\\s+") + "\\s*\\*?\\s*$");
  const block = (q) => p.locator('[class*="_fieldEntry_"]').filter({ has: p.locator("label", { hasText: exactly(q.title) }) }).nth(q.nth);
  const log = [];
  /* A form filled before the page has settled loses its first answers: wait for it, then a moment more. */
  await p.locator('[class*="_fieldEntry_"]').first().waitFor({ timeout: 30000 });
  await p.waitForTimeout(1500);
  for (const q of C.fill) {
    const name = q.title.slice(0, 60) + (q.required ? "*" : ""), box = block(q);
    try {
      if (!(await box.count())) { log.push("FAIL " + name + ": not found on the page"); continue; }
      if (q.kind === "text") { const i = box.locator("input:not([type=file]):not([type=checkbox]):not([type=radio]), textarea").first(); await i.fill(q.value, { timeout: 5000 }); await i.blur(); }
      else if (q.kind === "file") await box.locator("input[type=file]").setInputFiles(q.value);
      else if (q.kind === "location") {
        /* Some location questions take a city, some only a country: try the whole answer, then its country, then its city. */
        const i = box.locator("input[role=combobox], input").first(), parts = q.value.split(",").map((x) => x.trim()).filter(Boolean);
        const options = p.locator("[role=listbox] [role=option]");
        let done = false;
        for (const typed of [...new Set([q.value, parts[parts.length - 1], parts[0]])]) {
          await i.click(); await i.fill(""); await i.pressSequentially(typed, { delay: 60 });
          try { await options.first().waitFor({ timeout: 5000 }); } catch { continue; }
          const all = await options.allInnerTexts(), best = all.findIndex((x) => parts.every((w) => norm(x).includes(norm(w))));
          const at = best >= 0 ? best : all.findIndex((x) => parts.some((w) => norm(x).includes(norm(w))));
          if (at < 0) continue;
          await options.nth(at).click(); done = true; break;
        }
        if (!done) { log.push("FAIL " + name + ': no suggestion for "' + q.value + '"'); continue; }
      }
      else if (q.type === "Boolean") {
        const v = /^(yes|true)$/i.test(q.value[0]) ? "yes" : /^(no|false)$/i.test(q.value[0]) ? "no" : null;
        if (!v) { log.push("FAIL " + name + ': "' + q.value[0] + '" is not Yes or No'); continue; }
        await box.locator("button[data-option=" + v + "]").click({ timeout: 5000 });
      }
      else {
        let lost = false;
        for (const o of q.value) {
          const l = box.locator("label").filter({ hasText: exactly(o) });
          if (!(await l.count())) { log.push("FAIL " + name + ': no option "' + o.slice(0, 50) + '"'); lost = true; continue; }
          const input = box.locator('[id="' + (await l.first().getAttribute("for")) + '"]');
          if (!(await input.isChecked())) await l.first().click({ timeout: 5000 });
        }
        if (lost) continue;
      }
      log.push("ok   " + name);
    } catch (e) { log.push("FAIL " + name + ": " + String(e.message).split("\n")[0].slice(0, 140)); }
  }
  return log.join("\n") + "\nNot submitted. Run check.js next.";
}

async function checkInBrowser(page, C) {
  const p = page.context().pages().find((x) => x.url().includes(C.key));
  if (!p) return "No open tab shows this posting (" + C.key + "): open it first.";
  const exactly = (s) => new RegExp("^\\s*" + s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/\s+/g, "\\s+") + "\\s*\\*?\\s*$");
  const rows = [], attached = [];
  for (const q of C.check) {
    const name = (q.title.slice(0, 60) || "(untitled)") + (q.required ? "*" : "");
    const box = p.locator('[class*="_fieldEntry_"]').filter({ has: p.locator("label", { hasText: exactly(q.title) }) }).nth(q.nth);
    let value = "";
    if (!(await box.count())) value = "";
    else if (q.type === "File") { value = (await box.innerText()).split("\n").map((x) => x.trim()).find((x) => /\.(pdf|docx?)$/i.test(x)) ?? ""; if (value) attached.push(value); }
    else if (q.type === "Boolean") value = (await box.locator("button[aria-pressed=true]").allInnerTexts()).join("");
    else if (q.type === "ValueSelect" || q.type === "MultiValueSelect") value = (await box.locator("label").evaluateAll((ls) => ls.filter((l) => l.htmlFor && document.getElementById(l.htmlFor)?.checked).map((l) => l.innerText.trim()))).join(" | ");
    else value = await box.locator("input:not([type=file]):not([type=checkbox]):not([type=radio]), textarea").first().inputValue().catch(() => "");
    /* Email and phone are confirmed without being printed. */
    const shown = !value ? "(empty)" : /email|phone/i.test(q.type + " " + q.title) ? "(set)" : value.length > 70 ? value.slice(0, 60) + "… (" + value.length + " characters)" : value;
    rows.push((value ? "ok    " : q.yours ? "YOURS " : q.required ? "EMPTY " : "      ") + name + " => " + shown);
  }
  const errors = (await p.locator('[class*="error" i], [role=alert]').allInnerTexts().catch(() => [])).map((x) => x.trim().slice(0, 80)).filter(Boolean);
  const sent = /thank you for applying|application (has been|was) (received|submitted)|successfully submitted/i.test(await p.locator("body").innerText());
  return rows.join("\n") + "\nFiles attached: " + (attached.join(" + ") || "(no file attached)") + "\nErrors shown: " + ([...new Set(errors)].slice(0, 8).join("; ") || "none") + "\nAlready submitted: " + sent;
}

/* The two scripts, as text. `job` = { key, form, company, role }. */
export function ashbyScripts(job, plan) {
  const wrap = (fn, note, C) => `async (page) => {\n  /* ${note} */\n  const C = ${JSON.stringify(C, null, 2)};\n  return (${fn.toString()})(page, C);\n}\n`;
  const who = `${job.company} · ${job.role}`.replace(/\*\//g, "");
  return {
    fill: wrap(fillInBrowser, `Pre-fills the application form for ${who}. NEVER submits.`, { key: job.key, form: job.form, fill: plan.fill }),
    check: wrap(checkInBrowser, `Reads back the form for ${who}. Changes nothing.`, { key: job.key, check: plan.check }),
  };
}
