# Changelog

All notable changes to staged.

## v1.4.0 · 24 Dec 2026

### New
- Added a fold that opens and shuts in place
- Changed “Repo weight” to “Page assets”
- Added live from to run
- Checked the restart and version after an update
- Redesigned the Tree
- Named thin commits from the comment above the change
- Added the update curtain closing interaction

### Design
- Eased the message style pick in Project settings
- Kept Undo beside the newest commit in the cart
- Eased the branch menu to its real height
- Closed the emoji picker and modals as soon as they finish leaving
- Moved the ⌘K selection without rebuilding the list
- Kept the README page in place when the app redraws
- Smoothed toast enter and exit
- Grew the release line in instead of popping it
- Refined animations and transitions in 16 places
- Kept Settings still while it redraws
- Folded Codebase and Page assets as one row during search
- Smoothed the cart redraw and file dragging
- Carried a spring’s speed into the next animation
- Smoothed opening and closing in the sidebar and release rows
- Simplified release rows in the Tree

### Fixes
- Counted each push's new commits once across branches
- Kept focus in the GitHub form and a steady wait spinner
- Kept your other README edits out of release commits
- Kept picked chunks after a refresh

### Performance
- Rested the pixel charge once its picture stops changing
- Kept the About card up instead of redrawing its stamp
- Moved the wheel listener off the page so scrolling never waits
- Improved commit grouping and naming

### Maintenance
- Removed the Features row from the README
- Redrew the commit cards in place instead of rebuilding them
- Reworked how pages redraw

### Other
- Updated audio in sfx

## v1.3.2 · 15 Dec 2026

### New
- Updated pixel charge in ripple

### Fixes
- Fixed npm install missing safety.mjs

## v1.3.1 · 8 Dec 2026

### New
- Added Smart Port allocation and switching

### Other
- Updated CI workflow

## v1.3.0 · 4 Dec 2026

staged v1.3.0 is out 🦦 Less terminal than ever: start repos, switch branches and put things on GitHub without leaving the app, and pushes that check themselves first.

### New
- **Start from any folder.** “New repo” on Home turns a folder into a git repo, and “Put on GitHub” in a local repo’s header gets it online in a few clicks.
- **Switch branches from the header.** The branch name in a repo’s header is now a menu, so switching is one click.
- **Pushes check themselves.** Before you push, staged looks at each commit and tells you if one needs a file or chunk that’s still sitting in your changes. It says why, and “Add it” slips that piece into the right commit, quietly, without reloading anything. Changed your mind? Undo.
- **Search everywhere.** Find commits, releases and repos by typing.
- **Publish a release that was only tagged.** Tags without a GitHub Release get a Publish button.
- **What’s new, right in the update notice.** The sidebar update card now shows the release notes.

### Better
- **Even tidier commits.** Grouping reads your changes better, so mixed piles split into commits that each work on their own.
- **Gitmoji look like little pictures now,** in full colour.
- **A pixel charge on push.** Handing your commits over to GitHub got a new pixel animation.
- New toasts: a dark pill with a coloured icon and a quiet spinner while things work.
- Skeletons show the shape of what’s coming instead of a blank page, and empty pages got two-ink illustrations.
- Shrink remembers files that are already small, so it stops offering them.
- The stash card, receipt grid and paint panel were reworked, and animations got a polish.
- If the push check can’t reach GitHub, it says “Couldn’t check right now” instead of guessing.

### Fewer buttons, less thinking
- Gone: the latest commits list on Home.
- Sort again and Add all stay usable while a commit is in progress.

## v1.2.0 · 26 Nov 2026

staged v1.2.0 is out 🦚 A big little update: tidier commits, a cosier home, and everything feels a bit bouncier.

### New
- **Sorts your messy changes like a tidy friend.** Big, mixed piles now split into much better commits, with names that actually say what changed.
- **A cosy new Home.** One line tells you how things stand ("Everything is saved", or what's waiting on you). Below it: your activity in staged greens, and the commits that are ready to go, folded per repo.
- **Puts heavy images on a diet.** Open Media and a tiny scale weighs your heavy images and videos. One click shrinks them (PNG to WebP, videos to H.264), the dot display counts down, and the links in your code get updated for you.
- **Tells you when it's safe to push.** A little pill on each suggestion, so you never guess.
- **The drag card follows you around.** Drag a file to another commit and a clear card sticks to your cursor until you drop it.
- **Running dots** in the sidebar show which repos have a dev server on. Home now lives in the repo list too, and there's a compact sidebar in Settings.
- **An Overview** for each repo, with Codebase and Repo weight side by side.
- **Stop anything.** Dev servers you started outside staged can be stopped from the Run deck now.

### Better
- **Everything feels a bit bouncier.** staged has its own springs now, tuned so menus pop, panels glide, and closing is always quicker than opening.
- Crisp hairline edges, a calmer stone palette and smaller leaf-green toggles.
- One quiet progress bar for the whole app, and pages cross-fade instead of jumping.
- Wheel scrolling stays inside the panel you're in.

### Fewer buttons, less thinking
- Gone: the "Try them" section, Copy notes, and Rename in the commit menus.
- The push check no longer trips over imports mentioned in comments.

## v1.1.0 · 21 Nov 2026

### New
- Added coffee, About and License to the README
- Added an About page
- Added the staged License

### Fixes
- Fixed badges and section links in the README view
- Made Run work on Windows and Linux without zsh

### Other
- Updated Buy Me a Coffee username in FUNDING.yml
- Made the README clone the latest release
- Updated README for 1.0

## v1.0.0 · 21 Nov 2026

### New
- Added Run, a cassette deck for each project's commands
- Added rename last commit and the file move button
- Updated ai
- Removed “you are here” and “commit, coloured by type”
- Updated release tooling
- Updated compare url and receipt spec in receipt
- Added GitHub release
- Added tiny Markdown view for notes and changelogs
- Added project settings
- Stripped Markdown from commit messages
- Removed “Your repos” and “last 12 weeks”
- Removed “Lines this week”
- Added “Sound”
- Added receipt image that turns a receipt or statement spec
- Updated commit: what a change says about itself, read without any model
- Added receipts and weekly statements

### Design
- Docked side panels inside the app

### Maintenance
- Removed categorise, tree weight and image report from insights
- Removed count up
- Removed the AI engine picker and its panel
- Added “Branches and stashes” and “Copy the command to delete it”
- Removed slide into place, push launch and push button done from fx
- Reworked branch card

### Other
- Released 1.0.0
- Cleaned up unused code and engine naming
- Updated documentation

## v0.1.0 · 18 Nov 2026

### New
- Updated engine
- Added a close sheet button
- Added ai
- Added a shared highlight that glides between repository rows
- Turned Today into Home
- Updated stats and page panel
- Added low-profile scrollbar treatment across 12 files
- Added release tooling
- Added in-app update flow
- Added settings view
- Updated commit routes in commit
- Added the gitmoji picker
- Added local indexes for feature grouping
- Added little moments, kept smooth
- Updated package
- Added commit grouping research
- Added glance rail
- Added staged's web server
- First version of staged

### Design
- Changed border from 1px line to .5px line-strong in 24 places
- Changed font-weight from 600 to 500 in 4 places
- Added keyboard shortcuts to palette
- Updated icons
- Updated app icons

### Maintenance
- Added terminal helpers
- Updated ignore rules
- Updated sidebar

### Other
- Updated documentation
