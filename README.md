# Specular website

Official website for [Specular](https://github.com/specular-org/Specular), an
open-source workflow for finding and reproducing deep bugs in concurrent and
distributed systems with coding agents and TLA+.

The site is dependency-free and served directly by GitHub Pages from the
repository root. It follows the visitor's system color scheme by default and
stores any manual theme choice locally in the browser.

The permanent community entry is `https://specularhq.ai/slack/`. When the Slack
invitation is renewed or replaced, update its target only in `slack/index.html`.

## Bug list

`https://specularhq.ai/bugs/` shows the findings from the public
[bug spreadsheet](https://docs.google.com/spreadsheets/d/1AVXdKjNfD4952hZqyB-_wTdrzeTw0SD73f3F0zWJ0as/edit?gid=996176958#gid=996176958).
The spreadsheet stays the only place where findings are edited.

- The `Sync bug list` workflow runs once a day. It downloads the spreadsheet,
  writes `bugs/data.json`, and commits it when something changed. To publish an
  edit right away, run the workflow by hand from the Actions tab.
- `scripts/sync_bugs.py` does the work and needs only Python 3. It reads the
  `Bugs found` and `Systems checked` tabs by column name, so columns can be
  added or reordered freely. Renaming or removing the `Bugs found` tab or its
  `System` or `Finding` column makes the run fail, and the site keeps its last
  snapshot. The same happens when the sheet loses more than 30% of its
  findings between two runs; rerun with `force` if that was intended.
- The page applies two rules on top of the spreadsheet: a `Known` finding
  shows no status and stays out of the status counts, and a finding without a
  link shows `WIP` in place of the link. The `Notes` column is not published.
- `bugs/systems.json` lists the systems as they appear in the paper, each with
  its type, its repository, and the other names it goes by in the spreadsheet
  (`aliases`). A system that is missing from this file still appears on the
  page, under the type `Other` and without a logo; the workflow summary names
  it.
- Logos in `assets/systems/` are the avatars of the organizations that own the
  repositories, downloaded by the workflow. A repository owned by a personal
  account gets initials instead. To use a different image, set `"logo"` on the
  system in `bugs/systems.json` to a path under the site root, or to `null`
  for initials.
