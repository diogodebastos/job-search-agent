#!/usr/bin/env node
/* List a company's openings straight from its job board (Greenhouse, Ashby or Lever).
 *   node scripts/find-jobs.mjs <greenhouse|ashby|lever> <board> [--where "lisbon|portugal|remote"] [--role "marketing|brand"]
 * --where and --role are case-insensitive patterns; leave them out to list everything.
 * Marks roles the user has already applied to. Reads nothing private except my/applications. */
import fs from "fs";
import path from "path";
import { MY, readJson, listOpenings } from "./lib.mjs";

const args = process.argv.slice(2);
const opt = (name) => (args.includes(name) ? args[args.indexOf(name) + 1] : null);
const [ats, board] = args.filter((a, i) => !a.startsWith("--") && !args[i - 1]?.startsWith("--"));
if (!ats || !board) { console.log('usage: find-jobs.mjs <greenhouse|ashby|lever> <board> [--where "<places>"] [--role "<words>"]'); process.exit(2); }
const where = opt("--where") && new RegExp(opt("--where"), "i"), role = opt("--role") && new RegExp(opt("--role"), "i");

let jobs;
try { jobs = await listOpenings(ats, board); } catch (e) { console.log(`Could not read the ${ats} board "${board}" (${e.message}). Check the board name, or look at the careers page instead.`); process.exit(3); }
const dir = path.join(MY, "applications");
const applied = new Map((fs.existsSync(dir) ? fs.readdirSync(dir) : []).map((d) => readJson(path.join(dir, d, "meta.json"))).filter(Boolean).map((m) => [m.url, m.status]));
const hits = jobs.filter((j) => (!where || where.test(j.location)) && (!role || role.test(`${j.role} ${j.team}`))).sort((a, b) => b.updated.localeCompare(a.updated));
console.log(`${board}: ${hits.length} matching of ${jobs.length} open`);
for (const j of hits.slice(0, 60)) console.log(`  ${j.updated || "          "}  ${j.role} · ${j.location}${applied.has(j.url) ? ` · ALREADY ${applied.get(j.url).toUpperCase()}` : ""}\n              ${j.url}`);
if (hits.length > 60) console.log(`  … and ${hits.length - 60} more: narrow it with --role or --where.`);
