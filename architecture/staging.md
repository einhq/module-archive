# Staging

How the archive module's staging area works: the private inbox new files land in before they join the archive.

Archive's `staging` area (the `staging` module until ein/core#442) owns a private, per-user ingest topology:

```
/home/<user>/staging/                  0700, the home's uid and gid, like every directory below
  files/<category>/<any batch tree>/…  staged files; files/ holds category directories only
  albums/<category>/<slug>             the category's suggested groups (auto-album nodes, each 0700,
                                       the user's) with softlink members
  albums/<category>/.organizer         the organizer's checkpoint: a db-tier JSON file, 0600, whose
                                       attrs hold the summary staging status shows
  journal/<ulid>                       one entry per decision: a db-tier JSON file, 0600, whose
                                       attrs.stagingJournal say what was decided and whose body
                                       is the plan that undoes it, where the audit trail does not
```

A category is a directory under `files/`, a bucket for one source of files: its name is its key
and never changes, and its one setting, `label`, what a page calls it, is in
`attrs.stagingCategory`. Every category is sorted and handled the same way. `files/inbox` is
the default category, labelled Inbox, and cannot be removed; it is the category made first, and
otherwise like any other. A browser upload lands in the `upload-YYYY-MM-DD/` of the category it
was made into, and stays there: a GPX file no single device matches (`track-stage` marks it
`trackPending`) and a GEDCOM file (`gedcom-stage` gives it the type `application/x-gedcom`) wait in
their category until someone answers on its Sort tab. Only
[`lib/staging/paths.ts`](../lib/staging/paths.ts) knows this shape
(`stagingRoots`, `parseStagedPath`, `stagedPlace`, `isStagingGroup`, `uploadPathFor`);
everything else asks it. An area is made where it is first needed, never for every account: the
Staging page, an upload and `import-files` run `staging init`
(`--layout-only`) for their user, and `--all` acts on the users who have one, so the home of an
account nobody used holds nothing and goes when the account is disabled. `staging init` makes an
area whole and is idempotent: the
directories, the default category, a category's settings for any other directory under
`files/`, and with every link following (`renameMany`) a loose entry of `files/` into the
default category's loose batch, and a loose group of `albums/` into `albums/inbox/`. Run by an
administrator, as the service does hourly, it also gives back to the area's owner the staged files and folders
of the library's default owner that a record says were theirs when they were filed, which an undo of a filing by archive up to 0.22.23
leaves when it is cut off ([`lib/staging/ownership.ts`](../lib/staging/ownership.ts)). Whatever else is someone else's stays so:
a member may have moved a picture there that they can write but do not own. `staging-owner-repair --apply` gives them all of it:
declared as the repair `staging-owners`, it runs once after the update, for the photos an undo by archive up to
0.22.21 left, and an administrator runs it for what undoing an entry with no record leaves, which the undo tells.
`staging status` reads an area without writing: one aggregate within each category counts its
originals (media, other files, those not read yet by the file's `indexedAt`, those read but not
interpreted yet and so without a date so far (`interpreting`, by `interpretedAt`), the undated,
bytes), two queries within it list what waits there (`waiting`: the GPX files waiting for a
device and the GEDCOM files waiting to be imported, a hundred of each at most), one read of each
category's checkpoint its organizer summary, and one aggregate over the journal what was decided
per category (`decided`). It counts the categories it is given, or every one; `staging status
--list` gives the categories without counting, for a page to draw from at once. `staging check` reports what
breaks the layout's rules, a group's link outside its category or to nothing among them.
`staging category <name>` reads a category, and with `--create`, `--label` or `--remove`
changes it.

A phone that was reset, or has its backup app anew, sends everything once more, since the app keeps its own list of what it
has sent. A category whose setting `resent` is `remove` takes that away by itself
([`lib/staging/resent.ts`](../lib/staging/resent.ts)). `phoneCategory` sets it for a phone that is let in, unless somebody said `keep`
(`staging category <name> --resent`); any other category keeps. `staging-hold`, which sees every staged original before it is
read, writes its checksum down in such a category, as `/var/lib/archive/sent/<node id of the home>/<sha256>`, the administrator's
alone, which names the file it was first sent as. A later file with those bytes gets `attrs.resent`, with the checksum, as new bytes may be
written over it. `staging resent --all`, run by the `staging-organizer` service every 15 minutes, then resolves the category's
exact copies as `staging dedupe` does, and discards the files so marked that are nobody's copy, which were discarded or deleted since: as each
owner (`runas`), into their own trash, a journal entry each, which `staging undo` takes. A file that came into the category from elsewhere, itself
or with its folder, is never taken: the audit trail has that move, whether it was an undo, the trash or a person. So what was brought back stays. A file is
left for ten minutes after it arrived (`--idle-minutes`), as the app that sent it reads it back. The bytes are always sent: neither app asks for a
file by its content. When a category that is there already is set to `remove`, every photo the audit trail says ever arrived in it is written down first
(`noteHistory`). `phone-category-repair --apply`, declared as the repair `phone-categories`, does that for the categories phones sent to under
archive up to 0.22.29.

The organizer (`staging organize`, [`lib/staging/organizer.ts`](../lib/staging/organizer.ts))
keeps every indexed staged medium of a category in exactly one group: an event, a trip, a seed
(a folder a person named), or a lane — Everyday by year or month, clutter, period and
undated lanes. A full build reads the category in one `within` query a page at a time and its
signals in batched lookups by node id (`vfs.getPoints` for GPS), never a file at a time and never
a library-wide scan of points; plans by time and place
([`lib/staging/strategy.ts`](../lib/staging/strategy.ts), the rules of
[`cluster.ts`](../lib/staging/cluster.ts)); pairs each planned group with a
group there already (a lane by its key, an event by its members), so paths are never renamed;
and writes only what differs, owned by the user (the home's uid and gid) however it runs. An
incremental run reads what changed since the last run from the audit trail (`vfs.audit` with
`after`, its watermark ten minutes behind), plans again only the timeline's segments, seed
folders and lanes that touches, with the same `planCategory`, and gives the groups a full build
would. Its checkpoint, `albums/<category>/.organizer`, keeps what the next run starts from and the
summary `staging status` reads. archive-bridge announces `staging.category.changed` for the
category (`lib/staging/facts.ts`) and the `staging-organize` pipeline runs it, coalesced and
held two minutes, on the `organize` worker kind; `staging organize <c> --queue` writes the
category's `albums/<c>/.request`, which the bridge announces too, so its owner can ask for a run.
The `staging-organizer` service asks for a run every 15 minutes of each category anything waits
for (`--queue --if-pending`); each user and category is on its own, and one failing does not stop
the others. A group pinned, or whose members no longer fit its `memberKey` (a hand edit), is left
alone with its members.
`auto-album-cluster <path>…` plans the same way and writes nothing: an analysis of any readable
media ([auto-albums.md](auto-albums.md)).

Edits last: `staging split`, `regroup`, `merge`, `delete`, `rename` and `pin`
([`lib/staging/edits.ts`](../lib/staging/edits.ts)) change the groups at once
and are journaled, and split, regroup, merge and delete also keep a constraint on their entry
(`attrs.stagingEdit`: a cut, a join, an assignment or a dismissal, by file node ids) that the
organizer applies on every run until the entry is undone, read off the `staging_edit` index. The
organizer, the edit verbs and every decision that takes files out of groups
([`lib/staging/membership.ts`](../lib/staging/membership.ts)) change a
category's groups holding its in-process category lock
([`lib/staging/lock.ts`](../lib/staging/lock.ts)).

Promotion is an identity-preserving move, not an import. Every way out of staging is a
decision in [`lib/staging/decide.ts`](../lib/staging/decide.ts) —
`staging promote <group>... (--into <album> | --name <title>)`, `staging accept`,
`staging discard`, and `album add` of staged files (without `--link`) — and is journaled by
[`lib/staging/journal.ts`](../lib/staging/journal.ts), the one writer
of `journal/`: the entry (`stagingJournal`: inbox, category, time, action, files, summary,
albums, groups, trash batches, state) is made `planned` before
the first change, and finished `done` or `partial` however the decision ends. It is the listing alone, with no body: what
was done is in the audit trail. Only a grouping edit's and a rejection's holds a plan that undoes it. Entries are listed by an
indexed keyset query (`staging_journal`, on inbox, category and time) and never deleted.

**A filing and a promote are undone by the audit trail** ([`lib/staging/trail-undo.ts`](../lib/staging/trail-undo.ts)). Each makes a decision id
(`Command.forDecision`) that every write of it carries, those of the commands it runs too, the entry's own `create` record first. `staging undo` reads the
records of that id ([`lib/staging/trail.ts`](../lib/staging/trail.ts)), which no member can write, and turns them back; the entry is not read. So who decided it, and an
administrator, undo it whole whatever the entry says now, and anyone else as far as their own authority goes. Files move with the caller's
authority; what they and all they hold were before is put back by the server
([`lib/staging/trail-values.ts`](../lib/staging/trail-values.ts)):

- A value goes back only while it is still what the filing gave it. For sharing and owner that includes what the album gave it since: a change made by
  whoever gave the folder filed into that same sharing is the album's. Any other is somebody's own, stays, and is told in `failed` as `<path> (sharing)`.
  Who may write the album could otherwise share it as an owner has closed their file, and have the undo open that again.
- What was made under a file since, such as a face found in it, goes to whom the file goes to, unless somebody closed it, or it or a folder it lies in has another
  name or was brought there, or the caller may not read it: a member may link a folder of someone else's under their photo, and what is put in that is not theirs.
- A file that is only named by the decision's records for another value, such as the finding of a copy left in staging, gets that value back and nothing else.
- An album the filing made goes once nothing else is in it. A group that became the album moves back and is that group again; when something else is in the
  album, the album stays and the group is made again.
- The groups get their members back. The trail does not say all of what a group was: a value over 8 KiB is recorded as its size, and a refresh
  since may have dropped the stacks of the photos that left. So a filing, and a discard, first writes the groups it takes from to
  `/var/lib/archive/left-groups/<node id of the entry>` ([`lib/staging/left-groups.ts`](../lib/staging/left-groups.ts)), the administrator's alone, which goes with the undo. A group that is
  gone is made again of the photos that are back, the older of two filings undone first too. A member key has each member that came or went XOR-ed
  in or out, so a key that says a person edited the group still does.

An undo is a decision of its own, with the record that made the entry as the `cause` of its writes. One cut off anywhere is finished by running it
again: its own records say what it did, and are nobody's change. The category's lock is held throughout, so the organizer finds the files back and in
no group only after one that was cut off, and the next takes them out of the group it made of them. No command runs while the lock is held, since it
would run in the caller's shell, where a function of theirs may have its name: the album's share links are taken off after. A filing into an album on another mount made new files and removed the old: its undo is refused, saying so. One that cannot put
a file back since its folder in staging is gone, or can move none of them since their names are taken, is refused too, and not marked undone.

**A discard is undone by the audit trail too** ([`lib/staging/trail-undo-discard.ts`](../lib/staging/trail-undo-discard.ts)), those of `staging dedupe` included.
Its decision's moves say which files went to which trash and batch, and where each was. The files come back through `trash restore`, entry by entry where the batch holds
anything else, after what the trash says of each (`origPath`, `origParentId`) is put right by the trail: whose trash it is may write that. It runs with the caller's
authority, so a member's own discard, in their own trash, is undone as them (`runas`) for an administrator too, and an administrator's comes only out of the
trash of the administrator who made it (`mayRestoreFrom`): a member's shell functions can put writes of their own under a decision's id, in somebody else's journal too. A folder in staging that is gone, or whose path leads through a link now, a trash the caller cannot reach and a file hidden from them
refuse the undo with nothing changed. What was emptied is told in `failed` by batch. `trash restore` runs in the caller's shell, so with no lock held; the groups then get their
members back as after a filing, holding it. A group follows its files to where they came back, such as a folder renamed since. What a discard or an undo that
was cut off left empty in the trash goes. What `dedupe` filled in on the files it kept stays.

**A grouping edit or a rejection is undone by the plan in its entry** ([`lib/staging/undo.ts`](../lib/staging/undo.ts), `undoMatches` in
[`journal.ts`](../lib/staging/journal.ts)): the groups get their links back with their member keys XOR-ed right, never pinned, and one the
edit emptied is made again under its slug. The entry is a file its owner may write, so an administrator undoes a member's as the member (`runas`).

**A filing or a discard by archive up to 0.22.23**, whose entry's `create` record has no decision id, **is undone by the plan in its entry**
([`lib/staging/undo-older.ts`](../lib/staging/undo-older.ts), which goes once no supported version can have made one). It
resolves each file by id, moves back the ones still where the decision put them (with
`renameMany`, so links follow back), restores trash batches, gives the groups their
links back and makes a group the decision emptied again; then it sets `undoneAt`. A new album gave its files to the
library's default owner, so the server gives those back to the staging area's owner, with what is
stored under them (`giveBack`): they could not file them again otherwise. The plan and the entry are files
they may write, so a record of the server's decides which. Archive 0.22.23 wrote which of the files, of what the folders among them held, and of what was
stored under them, were the area's owner's to `/var/lib/archive/filed/<node id of the entry>`,
the administrator's alone, and the record goes once the entry is undone and all it names is given back. What was made under a file since
it was filed, such as a face found in it, is given back too. An undo that was cut off is finished by running it again: a file back where
it was staged that still has the album's sharing gets its own, and one shared otherwise since keeps that. Anything else the record does not name comes back as it
is, the default owner's, as from an entry of archive up to 0.22.22, whose group, when the album has no record either, is made again beside the album
instead of taken back with it. The record also keeps a digest of the plan and the album filed into (`filingOf`): an
administrator undoing a member's entry goes by its plan, with their own authority, only while that is what the server recorded.
Any other such entry, one changed since or without such a record, and every discard into the member's own
trash, is undone as the member, who may have written it: a filing that names a file they may not move is refused with nothing changed
(`closedToOwner`). Of a discard, one into a trash outside the member's home is undone only when that is the administrator's own, its groups with the member's authority: nothing shows that
the entry names the trash its files went to.

Whichever way an entry is undone, when the default access
lets who made the album only look at it, the server first gives them the album and its files
(`takeBack`), and the undo runs with their own authority. A record decides here too: before the album
is given away the promote writes who made it and the ids of the files of theirs it filed (`recordFiled`)
to `/var/lib/archive/filed/<album id>`. An album that is not as they made it, with a file added, moved, renamed, hidden or closed to
them, is the library's: the undo is refused with nothing changed. The record goes with the album or
its group, and is what an undo cut off goes on from; a later one drops those whose album is gone.

`album add --create` and `album move --create` record the whole step that made the album, whoever
owns it then: beside the staged files filed, every link, staged folder and moved picture with whose it was
and where it came from, and the journal entries. `album undo`
([`lib/staging/undo-album.ts`](../lib/staging/undo-album.ts)) goes by it: it undoes the entries,
takes the links out, moves the pictures back and deletes the album once nothing is left in it. Undoing
one entry of several alone leaves the rest in the album, which the server then gives to the default
owner again.

Filing goes through [`lib/staging/file.ts`](../lib/staging/file.ts)
(`planFiling`, `applyFiling`, `fileStagedMany`): an album directory the caller cannot
write into, or a file they may not move (`assertMovable`), is refused before anything changes, so no
empty album is left behind; the files take its access
(`access-set -L --reference`; a softlink keeps its own, and what it leads to is not touched) and leave their category's groups (`leaveSuggestedAlbums`, which
deletes a group left empty and gives one that lost its cover another), then one
`renameMany` moves them, each under its own name or the first free `name (2).ext`, and
re-points every other softlink at or under each of them — a relation link's `peerLink`
with it — in the same transactions. A promote with `--name` renames the first group's
node into the library as the album, so it keeps its id; its member links are then
removed, those to photos hidden from the caller too (`groupLinksIn`), its auto-origin metadata cleared, and the default access (or, with
`--access private`, the owner alone) applied recursively, respecting access-pinned
descendants. When some files fail to move all the same, the Create album dialog still gives the album its access
and details, from the answer the failed command had written (`partialAnswer`). A move keeps the node id and therefore all metadata and derivative
descendants. `discardStagedMany` takes files out of the groups the same way, then puts
them into trash batches of at most 2,000 whose ids it chose beforehand. `staging move`
moves staged entries to another category, out of their old category's groups first.
A group named with its member key (`--expect`) is decided only while the key is the same.
A photo hidden from the caller is no member to a decision: it stays staged, hidden, and in no group,
where the organizer would leave it, and a group whose other members all go is deleted with its links. A
promote of a group with nothing else in it is refused. Archive
up to 0.22.22 left those links in the new album; `staging-link-repair --apply`, declared as the repair
`staging-links`, takes out the hidden ones older than the album's `files/`, which the promote made.

**The albums of a Google Photos export** are kept apart from its files. An export has a folder per album, whose `metadata.json` names it, and puts an
album's photo in that folder and in its year's folder, so a cleanup of copies may take the one in the album's folder. `media-sidecars` therefore writes,
as it pairs a folder in staging, `attrs.takeoutAlbum` on its `metadata.json` ([`lib/staging/takeout-albums.ts`](../lib/staging/takeout-albums.ts)): the
sha256 of every photo in the folder, and in the same folder of the export's other parts. It only ever grows. `merge-duplicates` adds to `same` which file was kept for
a photo it drops, so a look-alike's place in the album goes to the one kept; it is written without the decision's id, since undoing the decision leaves both.
A photo is then found by those bytes wherever it is, in the library or in the user's own staging area ([`takeout-photos.ts`](../lib/staging/takeout-photos.ts)).

`takeout-album create` and `add` ([`takeout-file.ts`](../lib/staging/takeout-file.ts)) file those only in staging, with `planFiling` and `applyFiling`, and put
a softlink in the album to those the library has. It is one decision with one entry (`linked` beside `files`), undone by the audit trail as a promote is: the links it made go too
(`unlinked`). `attrs.takeoutAlbumDecision` beside the record says which library album it became, or that it is `ignored`; undoing the decision
takes it off. A group Sort made of the folder, filed as an album, settles it as well once that album holds all of its photos that are to be found.
Exports staged by archive up to 0.22.23 have no record of the photos that had left their folder; `takeout-album-repair --apply`, declared as the repair `takeout-albums`,
reads from the audit trail which photos lay in it ([`takeout-repair.ts`](../lib/staging/takeout-repair.ts)).

The module's `/staging` route opens a category's page on Sort, the stream of its groups with its destination column (the group's candidate albums and the
highlighted one's compare strip from `album info`), beside Files, its folders and files, Duplicates (exact copies), Look-alikes, Google albums (`takeout-album list`, shown while the category has any), Done and Info tabs
over this command surface — the decisions of Sort, those of Duplicates and Look-alikes, and those of Google albums, each
through a serial queue of the category's that no component holds (the kit's
`createGuardedCommandQueue`), the Done tab `staging journal <category>`;
its Upload, and the Media page's, go to today's upload folder of the default
category: when files are dropped, `staging init --layout-only`, `staging status --list`'s
`uploadPath` (the archive's day) and `mkdir -p` make it, then the queue sends them.
