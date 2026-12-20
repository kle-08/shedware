> **Replaced on 2026-12-20 by a page of the same name, [`../data-contracts.md`](../data-contracts.md), written from the code. Kept as it was written; it is not a description of the code today.**
> Several statements in it are no longer true.
> What is true now: the reference pages listed in [`docs/README.md`](../README.md).

# Data contracts: an app declares the shape of the data it owns

Status: **approved by the owner 2026-12-14, being built.** Both questions at the end were settled as proposed.

## The problem

An app keeps its records in the shared data layer under type names it invents at build time (`project`,
`time_entry`, `invoice`). Its manifest names those types and nothing else:

```toml
[capabilities.data]
read  = ["client", "project", "time_entry", "invoice"]
write = ["client", "project", "time_entry", "invoice"]
```

The shape of a record — which fields, of what kind, which are required — exists only in the app's code. Everyone
else who touches that data has to guess it from records that already exist:

| Who | What it is shown today | What goes wrong |
|---|---|---|
| The master's data editor (chat edits, imports) | up to 3 existing records of the type | an empty type has no example: it guesses field names |
| A build that reads another app's data (a widget) | 1 existing record per type | an empty type is invisible: the build refuses or guesses |
| Another app writing the same type | 1 existing record | the same |

The freelance playthrough (2026-12-13) shows the result end to end. The app declared `project`, `time_entry`,
`invoice`, but only two `client` records existed after the owner's setup turns:

- the CSV import of 24 hours wrote none, because no project matched,
- a rate change and a delete had nothing to act on,
- two widgets over the app's data refused to build ("I was only told how Client Work saves clients"),
- the scheduled reminder had no overdue invoice to send.

A second effect: when the app's own check failed on its first build, the build agent guessed (its note says
"UNCONFIRMED cause: shared OS type `project` rejects/strips our fields") that another app's shape lived under
the generic names, and added prefixed copies (`client_work_project`, …) next to them, reading both. Its data
now lives under two names for the same thing. A guess made for lack of a declaration; nothing checks it.

A third, found in the same run: the owner asked for two clients **and their projects** in one sentence. The
master planned one data edit, for `client`, because an edit takes one type; the projects were dropped without
a word, and every later step had nothing to work on.

The storage already has a place for shapes: the `types` table and `entities.registerType()`, and
`entities.mjs` checks required fields on every write. Only the OS's own five types and imported files are
ever registered; app builds never are.

## The proposal

### 1. The manifest declares each type the app owns

```toml
[data.types.time_entry]
description = "Hours logged on one project on one day"
fields.project  = "ref:project"     # the id of a `project` record
fields.date     = "date"            # YYYY-MM-DD
fields.minutes  = "integer"
fields.note     = "text"
fields.billed   = "boolean"
fields.invoice  = "ref:invoice?"    # ? = optional
```

A small fixed set of kinds: `text`, `integer`, `number`, `boolean`, `date`, `datetime`, `ref:<type>`,
`list:<kind>`, `enum:a|b|c`, `object` (free-form, for what does not fit). A trailing `?` means optional.
Everything else is required. The OS turns this into the JSON schema it stores. The OS knows nothing about
invoices: it keeps what the app says, as a database keeps a table definition it did not design.

### 2. One owner per type

- A type is **owned** by the app that declares it. Its name must not be taken by another app or be a reserved
  OS type. A clash at install sends the build back: read the existing type, or choose another name.
- This replaces the forced name prefix. The prefix rule stays only for reserved names (`note`, `file`, …).
- An app may **read or write** a type it does not own only if that type exists and its owner declared it.
  The build sees that declaration (step 4).
- A type an app writes must be declared, either by the app itself or by its owner. Writing an undeclared type
  is refused at the gate (today it silently creates a new type).

### 3. Writes are checked against the declaration

`commit` checks each record: required fields present, each field of its declared kind, `ref:` fields
holding an id. A bad write is refused with a message naming the field. The headless checks then catch an
app that writes the wrong shape before the owner ever sees it, and the data editor can no longer store
records the app cannot read.

### 4. Everyone who touches the data gets the declaration

- **Builds** (any app or widget that reads or writes an existing type): the catalog gives the declared fields
  for every declared type, **including types with no records yet**. A sample row is no longer needed.
- **The data editor** (chat edits, imports, migrations): the declaration of the target type, and of the types
  its `ref:` fields point to, so an import can match rows to projects by name.
- **The master**: a one-line summary per app of the types it owns, so a request like "import these hours"
  names the right type.

### 5. Changing a declaration

A modify may **add** optional fields freely. Removing a field, renaming one, making one required or changing
its kind is a breaking change: the gate compares the old and new declaration and refuses unless the build
also ships a migration (the existing `edit_data` migrate path) or no records of the type exist yet.

### 6. Apps built before this

They keep working. An app without declarations is treated as today: shapes inferred from records, nothing
checked on write. Its next modify must add declarations for the types it owns. The gate asks for them,
proposed from the app's code and existing records.

### 7. The data editor works on several related types, and never drops a record silently

- One `edit_data` may name several types. The editor creates them in the order their `ref:` fields need (a
  client before its projects), and a record may point at one created in the same edit by a temporary label;
  the OS swaps the label for the real id when it stores the record.
- A record the editor proposes that does not fit its declaration is not stored, and the owner is told which
  one and why. Today such a record is skipped without a word.

### 8. An example per type

The build writes one example record per type (`example = {...}`). The OS checks it against the declaration at
install, so the two cannot drift. Editors and other builds see it next to the fields.

### 9. Found in review (2026-12-14) and closed

- **A refused write was silent on screen.** The shell's SDK applies a commit on screen at once and the store
  decides afterwards; the answer was ignored, so a record that did not fit looked saved and was gone at the next
  load. The shell now tells the owner ("<app>: not saved — <reason>").
- **The headless runs accepted any shape,** so "the checks catch a wrong shape before the owner sees it" (§3)
  was not true: the playtest, the agent's own try-out and the scheduled runtime now refuse a commit that does
  not fit the app's own declaration, as the store does.
- **A first declaration was never compared with the records already stored** (an older app declaring its
  types at its next change): the gate now sends back a declaration the stored records do not fit, naming
  fields, never values.
- **Still open:** the SDK in the browser does not check a commit itself (it would need the declarations in the
  installed manifest); a type stays owned by an app that was deleted.

## Out of scope

- Checking that a `ref:` points to a record that exists (only that it is an id).
- An OS library of common types ("contact", "event") that apps would share. It may come later, built on this.
- Relations between types across apps beyond read and write grants.

## How it would be checked

- **Unit tests:**
  - the manifest parser (kinds, `?`, `ref:`, bad declarations);
  - write checks (each kind, missing required, wrong kind);
  - ownership clashes;
  - breaking-change detection;
  - a catalog showing a declared but empty type.
- **The freelance playthrough again:**
  - the import lands;
  - the edit and delete act on real records;
  - the widgets build from the declared shape;
  - the reminder arrives.

## Questions for the owner

1. **A write that does not match the declaration:** refuse it, or store it and log a warning? Proposed: refuse.
   A bad write is a bug in the app, and storing it is how the shape drifted this time.
2. **Type names:** one global name per type with one owner (proposed), or always prefixed by the app?
   - One owner: names stay readable (`invoice`), and a second app reuses the type instead of making its own.
   - Prefixed: names never clash, but two apps about invoices never share them.
