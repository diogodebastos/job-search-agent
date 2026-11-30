import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import { spawnSync } from "child_process";

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export const MY = path.join(ROOT, "my");
export const readJson = (p, fallback = null) => { try { return JSON.parse(fs.readFileSync(p, "utf8")); } catch { return fallback; } };
export const writeJson = (p, v) => fs.writeFileSync(p, JSON.stringify(v, null, 2) + "\n");
export const contact = () => readJson(path.join(MY, "profile", "contact.json"), {});

/* Any Chromium-based browser can print a page to PDF without opening a window. */
const BROWSERS = [
  process.env.CHROME_PATH,
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/Applications/Chromium.app/Contents/MacOS/Chromium",
  "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
  "/Applications/Brave Browser.app/Contents/MacOS/Brave Browser",
  "/Applications/Arc.app/Contents/MacOS/Arc",
  `${process.env.HOME}/Applications/Google Chrome.app/Contents/MacOS/Google Chrome`,
  "/usr/bin/google-chrome", "/usr/bin/google-chrome-stable", "/usr/bin/chromium", "/usr/bin/chromium-browser",
  "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
  "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
].filter(Boolean);
export const findBrowser = () => BROWSERS.find((p) => { try { return fs.existsSync(p); } catch { return false; } }) ?? null;

export function printPdf(htmlFile, pdfFile) {
  const browser = findBrowser();
  if (!browser) return { ok: false, reason: "no-browser" };
  const r = spawnSync(browser, ["--headless=new", "--disable-gpu", "--no-pdf-header-footer", "--virtual-time-budget=4000", `--print-to-pdf=${pdfFile}`, `file://${htmlFile}`], { encoding: "utf8" });
  return r.status === 0 && fs.existsSync(pdfFile) ? { ok: true } : { ok: false, reason: (r.stderr || "print failed").slice(-400) };
}

export function screenshot(url, pngFile, width = 1440, height = 900) {
  const browser = findBrowser();
  if (!browser) return false;
  const r = spawnSync(browser, ["--headless=new", "--disable-gpu", "--hide-scrollbars", `--window-size=${width},${height}`, "--virtual-time-budget=9000", `--screenshot=${pngFile}`, url], { encoding: "utf8", timeout: 60000 });
  return r.status === 0 && fs.existsSync(pngFile);
}

/* Page count without extra tools: pdfinfo if present, then macOS metadata. Null when unknown. */
export function pageCount(pdfFile) {
  let r = spawnSync("pdfinfo", [pdfFile], { encoding: "utf8" });
  let m = r.stdout?.match(/^Pages:\s+(\d+)/m);
  if (m) return Number(m[1]);
  r = spawnSync("mdls", ["-raw", "-name", "kMDItemNumberOfPages", pdfFile], { encoding: "utf8" });
  m = r.stdout?.match(/^\d+$/);
  return m ? Number(m[0]) : null;
}
export const today = () => new Date().toISOString().slice(0, 10);

/* ── Job boards ─────────────────────────────────────────────────────────────
 * Many companies publish their openings through Greenhouse or Ashby, and both
 * have a public, read-only API. Reading it is more reliable than scraping the
 * careers page, and it also lists the questions on the application form. */
const GREENHOUSE = "https://boards-api.greenhouse.io/v1/boards";
export const slugify = (s, max = 40) => {
  let out = "";
  for (const w of String(s).toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/[^a-z0-9]+/g, " ").trim().split(/\s+/)) {
    if ((out + "-" + w).length > max) break;
    out = out ? `${out}-${w}` : w;
  }
  return out;
};
const decode = (s) => s.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;|&#x27;/g, "'").replace(/&nbsp;/g, " ").replace(/&amp;/g, "&");
export function htmlToText(html) {
  return decode(decode(html ?? ""))
    .replace(/<h[1-6][^>]*>([\s\S]*?)<\/h[1-6]>/gi, (_, t) => `\n\n## ${t.trim()}\n\n`)
    .replace(/<(strong|b)>([\s\S]*?)<\/\1>/gi, "**$2**")
    .replace(/<a [^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi, "[$2]($1)")
    .replace(/<li[^>]*>/gi, "\n- ").replace(/<br\s*\/?>/gi, "\n").replace(/<\/(p|div|ul|ol)>/gi, "\n\n")
    .replace(/<[^>]+>/g, "").replace(/\*\*\s*\*\*/g, "").replace(/[ \t]+\n/g, "\n").replace(/\n- \s*\n/g, "\n- ").replace(/\n{3,}/g, "\n\n").trim();
}

/* Company notes: my/companies/<slug>.md, starting with lines such as
 *   name: Acme · ats: greenhouse · board: acme · careers: careers.acme.com
 * between two "---" lines. They let a careers-site link find its job board. */
export function companies() {
  const dir = path.join(MY, "companies");
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir).filter((f) => f.endsWith(".md")).map((f) => {
    const fm = { slug: f.replace(/\.md$/, "") };
    for (const line of (fs.readFileSync(path.join(dir, f), "utf8").match(/^---\r?\n([\s\S]*?)\r?\n---/)?.[1] ?? "").split(/\r?\n/)) {
      const m = line.match(/^([\w-]+):\s*(.*)$/);
      if (m) fm[m[1]] = m[2].replace(/^["']|["']$/g, "");
    }
    return { name: fm.slug, ...fm };
  });
}

/* A posting link → { ats, board, id }, or null when the site is not one we can read
 * (LinkedIn, Workday, a plain careers page: ask the user to paste the posting).
 *   https://job-boards.greenhouse.io/<board>/jobs/<id>    https://boards.greenhouse.io/<board>/jobs/<id>
 *   https://careers.acme.com/jobs/123?gh_jid=<id>         (board from --board or a company note)
 *   https://jobs.ashbyhq.com/<board>/<id> */
export function parsePostingRef(link, board = null) {
  let u;
  try { u = new URL(link); } catch { return null; }
  if (/(^|\.)ashbyhq\.com$/.test(u.hostname)) {
    const [org, id] = u.pathname.split("/").filter(Boolean);
    return org && id ? { ats: "ashby", board: org, id } : null;
  }
  if (/greenhouse\.io$/.test(u.hostname)) {
    const m = u.pathname.match(/^\/([^/]+)\/jobs\/(\d+)/);
    if (m && m[1] !== "embed") return { ats: "greenhouse", board: m[1], id: m[2] };
    const id = u.searchParams.get("token") ?? u.searchParams.get("gh_jid");
    return id ? { ats: "greenhouse", board: board ?? u.searchParams.get("for"), id } : null;
  }
  const id = u.searchParams.get("gh_jid");
  if (!id) return null;
  const known = companies().find((c) => c.ats === "greenhouse" && c.careers && u.hostname.endsWith(c.careers.replace(/^https?:\/\//, "").split("/")[0]));
  return { ats: "greenhouse", board: board ?? known?.board ?? null, id };
}

const json = async (url) => { const r = await fetch(url, { headers: { accept: "application/json" } }); if (!r.ok) throw new Error(`HTTP ${r.status}`); return r.json(); };
const nameOf = (ats, board) => companies().find((c) => c.ats === ats && c.board === board)?.name ?? null;

/* One posting, in one shape whatever the board. `questions` is the application form (Greenhouse only). */
export async function fetchPosting(ref) {
  if (ref.ats === "greenhouse") {
    const boards = ref.board ? [ref.board] : companies().filter((c) => c.ats === "greenhouse" && c.board).map((c) => c.board);
    if (!boards.length) throw new Error("board-unknown");
    for (const b of boards) {
      let job;
      try { job = await json(`${GREENHOUSE}/${b}/jobs/${ref.id}?questions=true`); } catch { continue; }
      return {
        ats: "greenhouse", board: b, id: String(job.id), company: nameOf("greenhouse", b) ?? job.company_name ?? b, role: job.title, url: job.absolute_url,
        location: [...new Set([job.location?.name, ...(job.offices ?? []).map((o) => o.name)].filter(Boolean))].join(" · "),
        team: (job.departments ?? []).map((d) => d.name).join(", "), updated: job.updated_at?.slice(0, 10) ?? null, text: htmlToText(job.content),
        questions: [...(job.questions ?? []), ...(job.location_questions ?? [])].map((q) => ({
          label: q.label.trim(), required: !!q.required, options: (q.fields ?? []).flatMap((f) => (f.values ?? []).map((v) => v.label)),
        })),
      };
    }
    throw new Error("not-found");
  }
  if (ref.ats === "ashby") {
    const data = await json(`https://api.ashbyhq.com/posting-api/job-board/${ref.board}?includeCompensation=true`);
    const job = (data.jobs ?? []).find((j) => j.id === ref.id);
    if (!job) throw new Error("not-found");
    return {
      ats: "ashby", board: ref.board, id: job.id, company: nameOf("ashby", ref.board) ?? ref.board, role: job.title, url: job.jobUrl,
      location: [job.location, ...(job.secondaryLocations ?? []).map((l) => l.location)].filter(Boolean).join(" · "),
      team: [job.department, job.team].filter(Boolean).join(", "), updated: job.publishedAt?.slice(0, 10) ?? null,
      text: htmlToText(job.descriptionHtml), salary: job.compensation?.compensationTierSummary ?? null, questions: [],
    };
  }
  throw new Error("unsupported");
}

/* Every opening on a board, for `find`: [{ id, role, location, team, url, updated }]. */
export async function listOpenings(ats, board) {
  if (ats === "greenhouse") {
    const { jobs } = await json(`${GREENHOUSE}/${board}/jobs?content=true`); /* content=true is what adds offices and departments */
    return jobs.map((j) => ({ id: String(j.id), role: j.title, location: [...new Set([j.location?.name, ...(j.offices ?? []).map((o) => o.name)].filter(Boolean))].join(" · "),
      team: (j.departments ?? []).map((d) => d.name).join(", "), url: j.absolute_url, updated: j.updated_at?.slice(0, 10) ?? "" }));
  }
  if (ats === "ashby") {
    const data = await json(`https://api.ashbyhq.com/posting-api/job-board/${board}`);
    return (data.jobs ?? []).map((j) => ({ id: j.id, role: j.title, location: [j.location, ...(j.secondaryLocations ?? []).map((l) => l.location)].filter(Boolean).join(" · "), team: j.department ?? "", url: j.jobUrl, updated: j.publishedAt?.slice(0, 10) ?? "" }));
  }
  throw new Error("unsupported");
}
