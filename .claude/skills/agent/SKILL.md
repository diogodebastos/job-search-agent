---
name: agent
description: Agent mode, the watching half of the job search. Use this for "/agent", "watch these companies for me", "check for new jobs", "what's new on my watchlist", "why was this role dropped", "score the new roles", "pause the agent", "change the bar", "how is shadow mode going", or "add <company> to my watchlist". It reads the job boards of the companies the user watches, drops the roles that break their rules (each with its reason), scores the rest for want and fit, and keeps a queue of what is worth an application and what is ready to go.
argument-hint: (nothing: check for new roles) · setup · status · why <role or company> · watch <company> · pause · resume · shadow · tune
---

# agent: watch, filter, score, decide

Follow `CLAUDE.md`, above all its "Agent mode" section: the rules are applied by the scripts, scores come only from the facts file, and nothing goes out without the user unless they switched that on themselves.

```
watchlist → scan → filter → score (want, fit) → /apply prepares → gate → the user's yes → sent
            └──── node scripts/agent.mjs run ────┘   you, in chat        agent.mjs gate
```
Everything it keeps is private: `my/watchlist.json` and `my/agent/` (`policy.json` the rules, `queue.json` one record per role, `rubric.md` how roles are scored, `postings/` the posting texts, `shadow.json`).

## Mode: `setup` (also when `my/agent/policy.json` does not exist yet)
`/start` and `/grill-cv` come first: scoring needs the facts file.
1. Explain in three sentences what agent mode does, and that it starts in shadow mode: for two weeks it only proposes, and they decide everything.
2. Ask, one question at a time, and write the answers under `agent` in `my/profile/preferences.json` as plain words (the note at the top of that block explains the format):
   - Which words would a job title you want contain? (`role_words`. Keep them broad: "marketing", "brand". A star means any ending: `market*`.)
   - Which kinds of role should I skip even when they contain those words? (`roles_to_skip`: a short reason, then the words. Sales, internships, people management…)
   - Any kind of contract to skip? (`contracts_to_skip`: internship, temporary, freelance, part time…)
   - Any industries you would not work in? (`industries_to_skip`)
   - Which places count as yours, as they would appear on a posting? (`places`: city and country, in every spelling, for example "lisbon", "lisboa", "portugal". Add "remote" only if any remote role would do.)
   - The pay floor is already in the preferences. The pay rule needs a yearly amount; if theirs is monthly, ask whether they want to give a yearly one. They may leave it off.
3. Run `node scripts/agent.mjs setup`. It writes the rules, and starts the rubric and the watchlist from the templates. Relay any `note:` lines in plain words: they say which rules are off.
4. **The rubric.** Read `my/agent/rubric.md` with them. Replace every italic line with their own words, from the preferences and a few questions ("which subjects would make you glad to go to work?", "what kind of work do you want less of?"). Offer to move points between the parts. No italics may be left when you finish.
5. **The watchlist.** For each company they name (start from `target_companies`), find its job board as in "watch" below. Remove the two invented example companies.
6. Run `node scripts/agent.mjs run`, then go on as in the default mode.

## Mode: default (no argument, "check for new roles")
1. `node scripts/agent.mjs run`. Tell the user what it found in a few sentences: how many new roles, how many the rules dropped and the two or three commonest reasons, anything held for them to look at, and any board that could not be read.
2. **Score.** `node scripts/agent.mjs todo` lists the roles to score and where each posting is saved. Score each as "Scoring a role" in `CLAUDE.md` says, and record it with `node scripts/agent.mjs score …`. Do them all before talking; do not ask the user anything while scoring.
3. `node scripts/agent.mjs status`. Present the roles worth preparing, best first: title, company, both scores, one sentence on why they might want it and one on the main gap. Say which are above the bar. Then ask which ones to prepare. Remind them of the way in (L-01): for each role they pick, ask who they know there before writing anything.
4. **Prepare** each role they pick with `/apply <the role's link>`, start to finish. Then record it: `node scripts/agent.mjs prepared <role> my/applications/<folder>`, with `--checks-failed` if `render.mjs` still reports a problem and one `--question "…"` for each thing only the user can answer (notice period, pay expectation, a fact the form asks for that `facts.md` does not have).
5. `node scripts/agent.mjs gate`, then `status`. For each application waiting for the user, say whether it is ready ("only your yes is missing") or what it is waiting for, in the gate's own reasons. When they say yes or no: `node scripts/agent.mjs decide <role> approve` or `skip`.
6. **Approved** applications go out as in step 13 of `/apply`: the user sends them, or you fill the form, read it back and leave Submit to them. When it is out: `node scripts/agent.mjs sent <role>`, and update the application's `meta.json` as `/apply` says.

A held role is the user's call: show it with its reason. If they want it, see "tune" (a watchlist `review` note can be removed; an unclear location needs them to check where the team sits).

## Mode: `status`
`node scripts/agent.mjs status`, relayed in plain words: running or paused, shadow mode until when, what is waiting for them, the best scored roles.

## Mode: `why <role or company>`
`node scripts/agent.mjs why <words>` gives the stage, the exact reason, the scores and the gate's reasons. Explain them plainly. If a rule dropped a role they would have wanted, say which word did it and offer to change the preference (see "tune"). Never score, prepare or send a role the rules dropped: change the rule, with their yes, and run the filter again.

## Mode: `watch <company>`
Find the company's job board: open its careers page and see where the job links point (`boards.greenhouse.io/<board>` or `job-boards.greenhouse.io/<board>`, `jobs.ashbyhq.com/<board>`, `jobs.lever.co/<board>`). Check it with `node scripts/find-jobs.mjs <greenhouse|ashby|lever> <board>`. Add `{ "company", "ats", "board" }` to `my/watchlist.json`; optionally `industry` (one or two words, checked against the industries they skip), `places` (when this company's roles need a different place pattern), `review` (a reason to hold its roles for the user), `exclude` (a reason to drop them all). A company on another system (Workday, its own site) cannot be watched this way: say so, and offer `/apply find` when they want a look.

## Mode: `pause` / `resume`
`node scripts/agent.mjs pause` or `resume`. Paused means nothing goes out without asking; scanning and scoring still work.

## Mode: `shadow`
`node scripts/agent.mjs shadow` sets the user's decisions beside what the rules would have done alone. The line that matters is "would have gone out, and the user skipped it": while there is one, the bar is not safe. Explain the verdict. Do not offer to switch on sending without asking unless the verdict is "Ready" **and** the user asks what comes next; then explain exactly what it means (the list under "When the rules say an application may go out" in `CLAUDE.md`) and change `auto_submit` in `my/agent/policy.json` only on a clear yes.

## Mode: `tune`
On request, or after shadow mode: compare the scores and the gate's decisions with what the user decided and with what happened to the applications sent (`my/applications/*/meta.json`). Propose changes, each tied to cases: a word in the preferences, points in the rubric, the bar, a limit. Apply only what they accept:
- preferences → edit `my/profile/preferences.json`, then `node scripts/agent.mjs setup --refresh` (it rebuilds the filters and keeps the bar, the limits and the switches), then `node scripts/agent.mjs filter`;
- the bar, the limits, the shadow date → edit `my/agent/policy.json` directly, and say what you changed.

If Node is missing, agent mode is not available: the watching depends on the scripts. `/apply find` still works by hand.
