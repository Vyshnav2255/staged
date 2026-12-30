# The commit engine

`commit.mjs` at the root is the public entry. It only re-exports from this folder, so everything that
imports `commit.mjs` keeps working. The code here was moved out of that one file line for line
(round 25); nothing was renamed or rewritten. No model and no network: the engine reads the diff only.

## The files, in the order they depend on each other

| File | What it owns | May import from the engine |
|---|---|---|
| `shared.mjs` | A few constants and tiny tests every part reads. | nothing |
| `read.mjs` | Reading the working tree: `parseStatus`, `parseHunks`, `readChanges`. | nothing |
| `links.mjs` | What ties two changes together: names defined and used, imports, comments, clean-outs. | `shared` |
| `phrases.mjs` | Word lists and small wording helpers for subjects. | `shared`, `links` |
| `name.mjs` | Naming a group: subject, body, type, emoji, `toImperative`. | `shared`, `links`, `phrases` |
| `push.mjs` | What is waiting to be pushed and whether it is safe: `outgoingCommits`. | `shared`, `links`, `name` |
| `group.mjs` | Grouping: `suggestGroups`, parts of a chunk, every grouping pass. | all of the above |
| `git.mjs` | Running git for the routes: staging, committing, discarding. | `read` |
| `routes.mjs` | The HTTP routes (`commitRoutes`), the changes cache and the count for the sidebar. | `read`, `git`, `push`, `group` |

Keep the arrows one way. `shared`, `read` and `links` must never import `group`, `name` or `routes`.
Helpers that sit beside the engine stay at the root: `subhunk.mjs`, `syntax.mjs`, `voice.mjs`,
`sittings.mjs`, `changes-cache.mjs`, `corrections.mjs`, `safety.mjs`, `writer.mjs`, `feature-index.mjs`.

## Inside `group.mjs`

`suggestGroups` is still one long function (`suggestGroupsWhole`, about 3,300 lines). Its passes share
many local variables, so they were left inline on purpose. In order:

1. Parts of a chunk are cut, and `suggestGroups` decides whether to use them.
2. Links between files and chunks are collected (from `links.mjs`) and joined into first groups.
3. The rule passes run, oldest first. Each is marked by a comment with its round number.
4. "Library habits (round 11)": how a published package is usually cut.
5. "Round 17: whole-pile shapes": rules that look at the whole pile after the others.
6. Names are built (`name.mjs`), then the plainer-subject pass.
7. "The author's voice" runs last and only changes words.

Lifting a pass into its own file is the next step. Do one pass at a time and prove it with the check below.

## Checking a change

From `logs/bench`:

    node score.mjs $(ls cases | grep -v '^pub-' | grep -v '^tent') --names --exact
    node score.mjs $(ls keys) --names -v
    node score.mjs pub-            # about 7 minutes

and `npm test` plus `npm run test:ui` from the root. For a change that should not alter behaviour, add
`-v --dump-names before.txt`, repeat after the change, and compare the two outputs with `cmp`.

Editing any file here reloads the running app, the same as editing a root `.mjs` file, and that stops
commands started from Run.
