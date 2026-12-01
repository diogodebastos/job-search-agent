#!/usr/bin/env node
/* Start an application folder from a job link, when the job is on Greenhouse, Ashby or Lever.
 *   node scripts/fetch-posting.mjs <posting link> [--board <name>]
 * Writes my/applications/<today>-<company>-<role>/posting.md (the posting, its form
 * questions) and meta.json (only if missing). Exit code 3 means "this site can't be
 * read this way": fetch the page yourself, or ask the user to paste the posting. */
import fs from "fs";
import path from "path";
import { MY, readJson, writeJson, today, slugify, parsePostingRef, fetchPosting } from "./lib.mjs";

const args = process.argv.slice(2);
const board = args.includes("--board") ? args[args.indexOf("--board") + 1] : null;
const link = args.find((a) => /^https?:/.test(a));
const ref = link && parsePostingRef(link, board);
if (!ref) { console.log("Not a Greenhouse, Ashby or Lever link. Fetch the page, or ask the user to paste the posting text."); process.exit(3); }

let p;
try { p = await fetchPosting(ref); } catch (e) {
  console.log(e.message === "board-unknown"
    ? "This careers page uses Greenhouse, but its board name is not known. Find it in the page's source (boards.greenhouse.io/<name> or embed/job_app?for=<name>) and re-run with --board <name>."
    : `Could not read the posting (${e.message}). Fetch the page, or ask the user to paste it.`);
  process.exit(3);
}

const apps = path.join(MY, "applications");
fs.mkdirSync(apps, { recursive: true });
const existing = fs.readdirSync(apps).find((d) => readJson(path.join(apps, d, "meta.json"))?.url === p.url);
const dir = path.join(apps, existing ?? `${today()}-${slugify(p.company, 20)}-${slugify(p.role, 36)}`);
fs.mkdirSync(dir, { recursive: true });
const salary = p.salary ?? p.text.match(/[€$£]\s?[\d.,]+\s?[kK]?\s?[-–]\s?[€$£]?\s?[\d.,]+\s?[kK]?/)?.[0].trim() ?? null;
const form = p.questions.map((q) => `- ${q.required ? "**(required)** " : ""}${q.label}${q.options.length ? `\n  - options: ${q.options.map((o) => `"${o}"`).join(" · ")}` : ""}`).join("\n");
fs.writeFileSync(path.join(dir, "posting.md"), `# ${p.role}

- **Company:** ${p.company}
- **Link:** ${p.url}
- **Location:** ${p.location || "not stated"}
- **Team:** ${p.team || "not stated"}
- **Pay (as posted):** ${salary ?? "not stated"}
- **Posting updated:** ${p.updated ?? "unknown"} · **Read on:** ${today()} (from the ${p.ats} job board "${p.board}")

## Application form
${form || "_Not available from the job board: read it on the page._"}

## Posting

${p.text}
`);
const metaFile = path.join(dir, "meta.json");
if (!fs.existsSync(metaFile)) writeJson(metaFile, {
  company: p.company, role: p.role, url: p.url, location: p.location, salary, ats: p.ats, board: p.board,
  status: "drafting", channel: "cold", created: today(), applied: null, fit: null,
  events: [{ date: today(), type: "drafting", note: "Posting read from the job board" }],
});
console.log(path.relative(process.cwd(), dir));
console.log(`  ${p.company} · ${p.role} · ${p.location || "location not stated"} · pay ${salary ?? "not stated"} · ${p.questions.length} form questions`);
