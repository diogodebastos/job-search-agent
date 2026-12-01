# Job search agent

Turn [Claude Code](https://claude.com/claude-code) into a partner for your job search. No programming needed: you talk, it works.

It will:
1. **Grill your CV.** It reads your current CV, asks you hard questions one at a time, and rewrites it using only what you confirm is true.
2. **Prepare each application.** Send it a job link. It tells you honestly how well you fit, then writes a tailored CV, a cover letter, the answers for the form, and short notes to people who could open a door. If you ask, it fills in the application form in your browser and stops, so you check it and press Submit yourself.
3. **Style it like the company.** On request it restyles your CV and letter in the company's own look: their colours, type and layout, with original artwork.
4. **Keep track.** A simple dashboard of everything you sent and what happened, and a running list of what your own search is teaching you.
5. **Watch companies for you (optional).** Give it a list of companies. When you ask, it reads their job boards, throws out the roles that break your rules (and tells you why), scores the rest, and shows you the few worth an application. This is [agent mode](#agent-mode).

It never sends anything for you, and it never writes anything about you that you haven't confirmed.

| Plain CV (what résumé software reads) | Styled CV (what a person remembers) |
|---|---|
| ![Plain CV example](docs/example-plain-cv.png) | ![Styled CV example](docs/example-branded-cv.png) |

_Both are a fictional person. The styled one is the starting template; `/brand-cv` redesigns it for each company._

## Start in three steps

You need the Claude Code desktop app (or Claude Code in a terminal) and, for the PDFs, Google Chrome (or Edge, Brave or Arc).

**1. Paste this into Claude Code:**

```text
Download https://github.com/diogodebastos/job-search-agent into my Documents folder
(use git clone, or download and unzip the zip from GitHub if git is not installed).
Then read the CLAUDE.md file inside it and follow the "start" skill at
.claude/skills/start/SKILL.md to set me up. I'm not a programmer, so please
explain things simply and do the technical steps yourself.
```

**2. Answer its questions.** It checks your computer, asks for your contact details and what kind of job you want, then asks for your current CV. Drag the file into the chat.

**3. Next time, open the folder.** In the Claude Code app, start a new session and choose the `job-search-agent` folder in Documents. Then you can use the short commands below.

## What to say

| You want to | Say |
|---|---|
| Set up, the first time | `/start` |
| Make your CV much better | `/grill-cv` (or just drag your CV into the chat) |
| Apply to a job | paste the job link (or `/apply <link>`) |
| Find openings at a company | `/apply find Nestlé marketing` |
| Record what happened | `/apply update Nestlé they invited me to an interview` |
| Style the CV like the company | `/brand-cv` |
| See everything at a glance | `/tracker` |
| Check the companies you watch for new jobs | `/agent` |
| Know why a job was left out | `/agent why <company or job title>` |
| Step back and learn | `/apply retro` |

You can also just talk: "what do you think of this job?", "they rejected me", "help me prepare for Thursday's interview".

## Agent mode

The rest of this project waits for you to bring a job link. Agent mode goes looking. You say "anything new?" and it works through the companies on your watchlist.

1. **It reads their job boards.** It works with companies that list their jobs through Greenhouse, Ashby or Lever (many do). It keeps only the roles in your places.
2. **It applies your rules first.** The words a job title must contain, the kinds of role, contract and industry you skip, your pay floor, a company that turned you down recently. A role that breaks a rule is dropped, and the reason is kept: ask "why was that one dropped?" at any time. These rules are plain lists in your preferences, checked by a script, so the answer is the same every time.
3. **It scores what is left**, out of 100, twice: *want* (would you be glad to have this job?) and *fit* (how well do your confirmed facts match it?). The scoring sheet is yours: it starts from a template and you fill in what matters to you.
4. **It shows you the best ones**, and prepares the applications you pick, exactly as `/apply` does.
5. **A gate checks each prepared application** against a bar (minimum want and fit), and stops for anything only you can settle: a form question it has no answer for, a failed check on the CV, an unclear location.

It starts in **shadow mode**: for the first two weeks it only proposes, you say yes or no to everything, and it notes what it would have done by itself. Ask "how is shadow mode going?" to see where you and it disagreed. Sending an application without asking you is switched off, and stays off unless you read that report and ask for it; even then it keeps to a daily limit and a per-company limit that you set, it never answers a question for you, and you can say "pause" at any time. You never have to switch it on. Most of the value is in steps 1 to 4.

One caution from experience: agent mode makes *finding* jobs cheap, and it does not make applications land. Applications sent cold rarely do. Use the time it saves on finding a person at each company (see [`LEARNINGS.md`](LEARNINGS.md)).

Not included here. The author's own setup has these around the same loop, and they are tied to one person's machine and accounts:
- runs that start by themselves on a schedule, with nobody in the chat;
- a reader for replies in the mailbox (rejections, invitations);
- a local dashboard for the queue;
- questions and a daily summary sent to a phone;
- a lookup of who you already know at each company, from a contacts tool.

## Your data stays yours

Everything about you (your CV, your facts, your applications, your pay floor) is kept in a folder called `my/` inside this one, on your computer. It is excluded from git, so it is never uploaded with the project. Claude reads it to do the work; conversations with Claude are covered by your Claude account's own privacy settings.

## How it works

- **A facts file.** `/grill-cv` records everything you confirm as a numbered fact, plus a list of things you have *not* done. Every line of every CV and letter must trace back to a fact. This is what keeps it honest when it is trying to make you look good.
- **A master CV.** Everything true and worth saying, in a plain format software can read. Each application's CV is cut from it.
- **One folder per application**, holding the posting, the analysis and fit score, the CV and letter, the form answers and the outreach notes.
- **A note per company.** What each application taught about the company (where its jobs are listed, what its form asks, what it pays, what its site looks like) is kept and reused the next time you apply there.
- **Learnings.** [`LEARNINGS.md`](LEARNINGS.md) holds what an earlier real job search taught (the short version: who you know matters more than how the CV reads, so look for a way in before you apply). Your own results are added to `my/learnings.md` and take priority.
- **Market notes.** [`markets/`](markets) has local habits per country. Portugal is there; add yours.

## For the curious

```
CLAUDE.md               rules Claude follows in this folder
LEARNINGS.md            what earlier searches taught
.claude/skills/         start, grill-cv, apply, brand-cv, tracker, agent
scripts/                render.mjs (PDFs + checks), tracker.mjs, fetch-posting.mjs and find-jobs.mjs (job boards),
                        form-fill.mjs (fills a form, never submits), study-site.mjs, fetch-fonts.mjs,
                        agent.mjs (agent mode), agent-rules.mjs (its rules) and agent.test.mjs (their tests)
templates/              the plain CV style, an example profile, and agent mode's scoring sheet and watchlist
markets/                country notes
my/                     your private workspace (created by /start, never shared)
```

The scripts use Node 18+ with no packages to install, and any Chromium-based browser to print PDFs. `node --test scripts/agent.test.mjs` runs the tests of agent mode's rules. Improvements and new market notes are welcome as pull requests. Never include anything from a `my/` folder.

## Licence

MIT. Built by [Diogo de Bastos](https://diogodebastos.com) from his own job search, with Claude Code.
