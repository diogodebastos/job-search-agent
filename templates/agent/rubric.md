# How a role is scored

Two scores from 0 to 100, always worked out the same way so roles can be compared. Claude reads your preferences (`my/profile/preferences.json`) and your facts (`my/profile/facts.md`) first, then the posting.

This is a starting version. The lines in _italics_ are yours: `/agent` asks you what belongs there and writes your words in. Change the points too if one part matters more to you than another; keep each score's total at 100.

## Want: would you be glad to have this job?
Add the five parts.
- **Subject, 30.** _The subjects and missions you care most about_: 22 to 30. A solid product or service with a clear user, nothing you feel strongly about: 12 to 21. _The subjects you said you do not care for_: 0 to 11.
- **The work itself, 25.** _The kind of work you want more of (for example: building something and owning a real part of it)_: 18 to 25. A contributor to something large and established: 9 to 17. _The kind of work you want less of (for example: maintenance, coordination only)_: 0 to 8.
- **Company and culture, 20.** _The kind of organisation you want (size, stage, how it works)_: 14 to 20. Not what you asked for, but nothing against it: 7 to 13. _What you want to stay away from_: 0 to 6.
- **Shape of the role, 15.** At the level you asked for, doing the work you want to do: 7 to 15. A level below, or mostly something else: 0 to 6.
- **Practical, 10.** Clearly in your places and work mode, travel as you want it, pay at or above your floor or not stated: 7 to 10. Unclear on one of these: 3 to 6. Clearly wrong on one: 0 to 2.

## Fit: how well do you match the posting, from your confirmed facts only?
The same sum as `/apply` uses, so the numbers can be compared:
- 70 × the must-haves (each must-have: strong = 1, partial = 0.5, none = 0; averaged). "Partial" only for something done in a job or a real project; having read about it is "none". Anything on the facts file's Gaps list is "none".
- plus 20 × the nice-to-haves, the same way;
- plus 10 × practical fit (location and work mode, language, seniority, and what the interviews will test: 1 fine, 0.5 doubtful or unknown, 0 a deal-breaker).

## Blockers
A role gets a blocker, in one short sentence, when the posting itself breaks one of your rules whatever the scores: it needs a move you have not agreed to, or is remote only inside another country; it needs a citizenship, permit, licence or language you do not have; it is, in substance, one of the kinds of role or contract you skip; or it is one of your deal-breakers (_listed here from your preferences_). A blocked role is dropped, with the sentence as its reason.
