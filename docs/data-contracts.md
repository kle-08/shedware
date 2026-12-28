# Data an app keeps: entities, types and contracts

An app keeps what it knows in one of two places. Shared, typed records go to the **entity store**, a set of
tables in the orchestrator's database that every app, the master and the owner reach through the same
functions. An app's private bytes go to its **key-value storage**. A record belongs to a **type** (`invoice`,
`time_entry`), and an app is granted types, not records. An app may also **declare** the shape of the types it
owns in its manifest: the OS then keeps that declaration with the type, checks every write against it, and
refuses a later version that would make the stored records unreadable.

All paths are under `orchestrator/` unless they start with `host-web/` or `docs/`. Terms used below:

- **entity**: one record in the entity store, of one type.
- **type**: the name an entity is filed under. Any string an app writes becomes a type; nothing creates it first.
- **declared type**: a type whose fields an app listed under `[data.types.<name>]` in its `manifest.toml`.
- **contract**: a type's declaration as the OS stores it, with the app that owns it.
- **grant**: the types an app may read or write, from `[capabilities.data]` (syntax in
  [capabilities.md](capabilities.md#data)).
- **actor**: who made a change, as the store records it: `owner`, `master`, `app:<id>` or `service:<id>`.

## 1. Two stores

| | Entity store | Key-value storage |
|---|---|---|
| Table | `entities`, `oplog`, `types` | `app_kv` |
| Capability | `data` | `storage = "own"` |
| Who reaches it | Every app granted the type, the master, the owner, services | The one app, by its id |
| What a value is | A JSON object, filed under a type | Bytes under a key |
| Checked against a shape | Yes, when the type is declared | No |
| History | Every change in the operation log | None: a write replaces the value |
| Delete | Archive (reversible); a hard delete exists in code but nothing calls it | A write of nothing removes the key |
| Seen by the owner and the master | Data browser, `edit_data`, `delete_data` | Not shown anywhere |
| In the nightly backup | Yes | Yes, since 2026-12-20 |

Both live in the one SQLite database opened by `openDb` (`storage/db.mjs`). The entity functions are made by
`makeEntities` (`storage/entities.mjs`) over the raw handle.

## 2. The entity store

### What an entity is

`storage/db.mjs` creates the `entities` table; `rowToEntity` reads a row back as:

| Field | What it holds |
|---|---|
| `id` | `ent_` and 26 characters. The OS mints 10 characters of time and 16 random ones (`ulid`). A create may carry its own id: it is kept when it matches `^ent_[0-9A-Za-z]{26}$` and is not used yet. The shell's SDK sends one with every create, made of 26 random characters |
| `type` | The type name. Not checked against any list when it is written |
| `type_version` | What the create said, else 1. Nothing reads it |
| `data` | The record, a JSON object |
| `links` | A list of `{rel, to}`. `to` is not checked to name an entity |
| `provenance` | `{created_by: <actor>}`, set at create and never changed. Later changes are recorded in the operation log, not here |
| `status` | `active` or `archived` |
| `created_at`, `updated_at` | ISO times |

### Operations

`commit({actor, grants, ops})` applies a list of operations. It opens a savepoint, runs `applyOps`, and rolls
everything back when one operation is refused or throws: a batch is all or nothing. The answer is
`{ok, results}` or `{ok: false, error}` naming the first refusal.

| Kind | Grant needed | Checked | Written to the operation log | Inverse logged |
|---|---|---|---|---|
| `create` | `write` on the type | The record fits its type (section 4); its data is at most `PAI_ENTITY_MAX` bytes of JSON | `{type, data}` | `{kind: "archive"}` |
| `patch` | `write` on the record's type | The record as it would be after the patch fits its type, and is not over the size limit. An archived record can be patched and stays archived | The patch | The old value of each patched field |
| `archive` | `write` on the record's type | The record exists | nothing | `{status: <before>}` |
| `restore` | `write` on the record's type | The record exists | nothing | `{status: <before>}` |
| `link`, `unlink` | `write` on the record's type | The record exists | `{rel, to}` | none |
| `purge` | `{all: true}` only (the owner and the master) | The record exists | Deletes the record and every log row about it | none |

Anything else is refused as an unknown kind. `ALL_GRANTS` (`{all: true}`) is what the master and the owner's
routes pass; it reads and writes every type. No route, tool or handler sends a `purge` operation: the only way
records leave the database is the owner-signed wipe (section 5).

### Reading

| Function | What it returns | Limits and order |
|---|---|---|
| `query({filter, grants})` | Active records of one type: `{items, cursor}` | `filter` is `{type, where?, limit?, cursor?}`. `type` is required and needs `read`. `where` is strict equality on fields of `data`, tested in code, not in SQL. `limit` 100 by default, 1 to 1000. Ordered by id; `cursor` is the last id of a full page |
| `get({id, grants})` | One record, archived ones included, or `entity: null` | Needs `read` on that record's type |
| `listByType({type, status, grants, limit})` | Records by status (`active`, `archived`, `all`) | Newest change first, 500 by default, at most 2000. Used by the data browser |
| `allTypes`, `activeTypeCounts`, `allTypeCounts` | Registered types; active counts per type; active and archived counts | For catalogs, the gate and orphan detection |
| `history(target, limit)` | The log rows of one entity, oldest first | No caller outside the tests |

Order by id is creation order only for ids the OS minted. A record an app created on screen has the random id
its SDK made, so a `query` of that type returns such records in no useful order, and a limit cuts an arbitrary
set.

### The operation log

Every `create`, `patch`, `archive`, `restore`, `link` and `unlink` adds an `oplog` row: an id, the time, the
actor, the kind, the target entity, the payload, the inverse and an optional `reason` given with the operation.
What the code does with it today:

- It is written, backed up and wiped. Nothing else reads it: `history` has no caller and no inverse is ever
  applied. There is no undo built on it.
- It keeps what was archived or changed: a create row holds the whole record, a patch row the old values.
  Archiving a record removes nothing from the log.
- It is never trimmed.

### Limits

| What | Limit | Where |
|---|---|---|
| A record's `data` | `PAI_ENTITY_MAX`, 65536 bytes of JSON; read once when the module loads | `tooBig` in `storage/entities.mjs` |
| A record's `links`, an operation's `reason` | None. A create with 2000 links stored 1,046,891 bytes in a test run for this page | `applyOps` |
| Operations per commit from an app's frame | 500, and 2048 KiB as JSON | `bridgeRefusal` in `host-web/js/bridge-guard.js` |
| A request body to `/data/commit` | 8 MiB | `JSON_BODY_MAX` in `http/routes.ts` |
| Records per query | 1000 | `query` |
| Commits per app | A burst of 100, refilled at 50 a second | `allowCommit` in `runtime/limits.ts` (section 3) |

There is no limit on the number of records of a type, of an app, or in all.

## 3. The `data` capability

The manifest syntax, the calls and what an app sees in its frame are in [capabilities.md](capabilities.md#data).
This section is what the server does.

### Where grants come from, and how they are applied

`handleData(kind, body, override)` (`data/app-data.ts`) answers `query`, `get` and `commit`. Any other kind,
`subscribe` included, is answered `unknown data op`.

| Caller | Route or path | Actor | Grants |
|---|---|---|---|
| An app on screen | `POST /data/query`, `/data/get`, `/data/commit`, sent by the shell (`fetchEntities`, `hDataCommit` in `host-web/js/app-host.js`) | `app:<body.app_id>` | `appGrants`: `read`, `write`, `subscribe` of the app's newest version in the database, reserved types removed |
| A scheduled run | `data-commit` message to the main thread (`runScheduled` in `runtime/app-runtime.mjs`) | `app:<id of the run>` | `appGrants` |
| A service | Its data socket (`openDataSocket` in `services/sockets.ts`) | `service:<id>` | The approved envelope through `withoutReservedTypes` |
| The master, the owner's routes | `entities.commit` and `entities.query` directly | `master`, `owner` | `ALL_GRANTS` |

The store checks the grant on every operation (table in section 2): `read` for `query` and `get`, `write` for
every change. A grant is per type and has no owner filter: an app granted `write` on a type can patch or archive
records another app made of it. `subscribe` is parsed and kept with the capabilities, and is read only by
`widenedScopes` and the reserved-type filters; it has no effect at run time. No app or service holds
`{all: true}`, so none can purge.

The app id on the HTTP routes comes from the request body; the shell sends the id of the manifest it loaded.
See [security-claims.md](security-claims.md) section 7, "An app can only act as itself".

### Reserved types

`RESERVED_DATA_TYPES` (`runtime/capabilities.mjs`): `note`, `file`, `shell`, `workspace`, `utterance`, `skin`,
`presentation`, `request`, `job`. They hold the owner's memory, files and chat and the shell's layout. No app or
service is ever granted one:

| Where | What happens |
|---|---|
| `parseManifestCaps` | Drops them from `read`, `write` and `subscribe` when the manifest is read |
| The build loop | `reservedDataTypesIn` finds them in `[capabilities.data]` and sends the agent back with the reason, except on the last round ([build.md](build.md) section 3) |
| `appGrants` | Drops them again from the stored capabilities, for a version stored before the parser did |
| `withoutReservedTypes` | Drops them from a service's data socket grants. A service's envelope is also refused at build time: [security-claims.md](security-claims.md) section 9, "A service is never handed the owner's own data" |
| The master's and the owner's data paths | `handleDataEdit`, `handleDataDelete`, `handleDataRestore`, `handleDataItem` and `importFileToEntity` refuse a reserved type |

These checks cover grants. They do not cover declarations: an app can declare `[data.types.note]` and take
over the shape of a reserved type (section 7).

### Rate limit and change events

`createLimits` (`runtime/limits.ts`) keeps one token bucket per app id, in memory: 100 tokens, 50 more each
second. `handleData` takes one token per commit when the call has an `app_id` and no override; with none left
it answers `err.commit.rate` and nothing is stored. Commits from a scheduled run are counted. Commits from a
service (it passes an override), from the master and from the owner are not.

After a commit that succeeds, `broadcastDataChange` collects the types of the operations for 150 ms and sends
one `data-change` event with their union. An operation that carries no `type` (a patch or an archive sent by an
app) adds nothing to the list. The shell answers the event by handing open apps a fresh snapshot
(`refreshData` in `host-web/js/sandbox.js`).

### The same rules where there is no store

A run that does not reach the database checks commits the way the store does: `buildImports`
(`runtime/app-imports.mjs`), used by scheduled runs and the headless playtest, refuses a whole commit when one
create or patch does not fit a type the app declared. The declarations are read from the `manifest.toml` next to
the bundle (`declsNear`). The SDK in the shell's frame does not check: it applies the commit to its snapshot at
once, and a refusal by the store reaches the owner as a notice from the shell (`hDataCommit`), not the app.

## 4. Declared types and data contracts

### The declaration

```toml
[data.types.time_entry]
description = "Hours logged on one project on one day"
fields.project = "ref:project"
fields.date    = "date"
fields.minutes = "integer"
fields.note    = "text?"           # ? = optional
fields.status  = "enum:draft|billed"
example = { project = "ent_01J…", date = "2027-01-04", minutes = 90, status = "draft" }
```

`parseDataTypes` (`data/contracts.ts`) reads the manifest with a TOML parser. A type name matches
`^[a-z][a-z0-9_]{0,47}$`, a field name `^[A-Za-z_][A-Za-z0-9_]{0,63}$`. A type needs at least one field. The
description is cut to 300 characters. `example` is optional; when present it must fit the fields.

### Field kinds

| Kind | A value must be |
|---|---|
| `text` | A string |
| `integer` | A whole number (`Number.isInteger`) |
| `number` | A finite number |
| `boolean` | `true` or `false` |
| `date` | A string shaped `YYYY-MM-DD`. The shape only: `2027-13-45` passes |
| `datetime` | An ISO date and time, with or without seconds and zone |
| `object` | Any non-null object. An array passes |
| `ref:<type>` | A string of 1 to 128 characters. Not checked to name a record, nor one of that type |
| `list:<kind>` | An array whose every item fits `<kind>`: a plain kind or `ref:<type>` |
| `enum:a\|b` | One of the listed strings; at least two |

A trailing `?` makes a field optional. `checkRecord` applies these rules: a required field must be present and
not `null`; an optional one may be missing or `null`; fields the declaration does not name are allowed.

### How a declaration is kept

At publish, `publishBundle` (`build/publish.ts`) parses the bundle's manifest and calls
`entities.declareTypes(appId, types)`. That refuses the whole call when any of the types is already declared
by another app, and otherwise writes each type to the `types` table with `toStoredSchema`: a JSON schema whose
`required` lists the required fields, with the declaration in `x-owner`, `x-fields` and `x-example`.
`declFromSchema` reads it back; a type without `x-owner` and `x-fields` reads back as undeclared. A refusal is
logged as a warning and the app is installed anyway. A declaration whose example did not fit is stored too:
`parseDataTypes` reports the error and still returns the type.

The `types` table also holds the OS's own types (`seedCoreTypes`: `file`, `note`, `utterance`, `workspace`,
`shell`, each with required keys only) and the types `import_file` registers (section 5). Its `version` is
always 1 and its `sensitivity` always `normal`; nothing reads either.

### What a write is checked against

`checkData` runs for every `create` and on the record a `patch` would leave:

| The type is | Check |
|---|---|
| Declared | `checkRecord` against the declaration; the message names the field and quotes the value |
| Registered, not declared (an OS type, an imported type) | Only the keys in the schema's `required` |
| Not registered | None. Any object is stored |

### The build gate

In the check loop of a build ([build.md](build.md) section 3, step 3), `contractProblems` compares the
worktree's manifest with what the store holds. `attachDataStore` (`build/pipeline.mjs`) gives the spec three
readers, as a hidden property so that no record rides on the stored spec: every declared type with its owner,
the active record count of each type, and up to 500 active records of a type. The problems it reports:

1. A declaration that does not parse (bad name, no fields, unknown kind, an example that does not fit).
2. A type declared here that another app owns.
3. A change to this app's own declaration that breaks records already stored (next table), when the type
   holds active records.
4. Stored records (the first 500) that do not fit the new declaration, when nothing in 3 was found. Field
   names and counts only, never values.
5. A type in `[capabilities.data] write` that is neither declared here nor declared by another app.

A problem sends the agent back with the list, except on the last round. It never fails a build: on the last
round, for the stand-in builder and for an import the build goes on with it. The canvas path
(`buildWithFeedback`) does not run this check, but its publish declares the types like any other.

### Who owns a type

The first app whose published manifest declares a type owns it. Ownership is the `x-owner` field and nothing
else:

- Another app cannot declare the type: the gate sends it back, and `declareTypes` refuses it at publish.
- It can read and write the type when granted, without declaring it (problem 5 does not apply), and the store
  checks its writes against the owner's declaration.
- Ownership is never released. A later version that drops the declaration, deleting the app, or a wipe leaves
  the `types` row as it was. A new app with the same id owns the type again.
- `import_file` and anything else that calls `registerType` for that name replaces the row and with it the
  owner (section 7).

### What a later version may change

`breakingChanges` lists what a new declaration of an owned type breaks:

| Change | Allowed while active records exist |
|---|---|
| Add an optional field | Yes |
| Make a required field optional | Yes |
| Change a description or the example | Yes |
| Remove a field | No |
| Change a field's kind, including another `ref:` target, another `list:` item kind, or any change to an enum's values (adding a value counts) | No |
| Make an optional field required | No |
| Add a required field | No |

With no active records of the type, any change passes. Archived records are not counted and not checked, so a
restored record may not fit. These rules hold only through the gate: a version built through its last round, a
reverted version (`revertApp` republishes an old bundle, and `publishBundle` writes its old declaration over the
current one), and a canvas app are not checked.

### Foreign types and the owner's approval

A type declared by another app is **foreign** to this one. `foreignTypesOf` (`build/pipeline.mjs`) lists them
for each build, and `widenedScopes` (`runtime/capabilities.mjs`) counts `data` as wider when the new version
holds a foreign type in `read`, `write` or `subscribe` that the installed version did not. A wider scope needs
the owner's signature (`requiredSigner` in `build/bundle.ts`), and `capsAdded` names `data` on the approval card.
What is not judged:

- a type another app writes but never declared (an older app, an imported type): reaching it needs no
  approval;
- a revert: `revertApp` calls `gainedSensitive` without the foreign types ([security-claims.md](security-claims.md)
  section 4, "So does a WIDER one");
- the `data` capability itself is not sensitive: an app that gains it with its own types needs no signature.

### Who is shown the declarations

- The build agent: `dataTypesCatalog` in `build/flow.ts` lists every registered type, and every type that holds
  active records, minus the reserved ones. A declared type is shown with its fields and example, empty or not.
  A registered type that is not declared is shown with one stored record as a sample (up to 300 characters); a
  type that is only used, with field names and value kinds.
- The master: each installed app with the data types it writes and their declared fields
  ([chat-turn.md](chat-turn.md) section 2).
- The data editor behind `edit_data`: the declarations of the target types and of the types their `ref` fields
  point at (`describeDecls`).

## 5. How the owner and the master see and edit data

### The data browser

Every route needs a session and nothing more ([routes.md](routes.md)). The handlers are in `data/app-data.ts`;
the shell calls them from its Settings screen (`host-web/js/settings.js`, not read for this page).

| Route | Handler | What it does |
|---|---|---|
| `GET /data/catalog` | `handleDataCatalog` | Every type that has active or archived records: counts, whether it is reserved, which installed apps read or write it, its description, and `orphan` when no app does and it has active records |
| `POST /data/list` | `handleDataList` | Up to 500 records of a type, newest change first, by status (`active`, `archived`, `all`). Reserved types are listed too |
| `POST /data/manage` `archive-type` | `handleDataDelete` | Archives the active records of a type, at most 1000, as actor `master` |
| `POST /data/manage` `restore-type` | `handleDataRestore` | Restores the archived records of a type, at most 1000, as actor `owner` |
| `POST /data/manage` `archive-item`, `restore-item` | `handleDataItem` | Archives or restores one record, as actor `owner` |
| `POST /shell/query` | in `http/routes.ts` | `entities.query` on any type with `ALL_GRANTS` |

The three changes refuse a reserved type. The browser cannot change a record's content, and nothing in it
deletes a record for good. The owner-signed wipe (`POST /purge`, `purgeAll` in `storage/purge.mjs`) empties the
`entities` and `oplog` tables with everything else ([files.md](files.md) section 7); it leaves the `types` and
`app_kv` tables in place.

### The master

- `edit_data` creates, changes or archives records of up to six related types from an instruction, optionally
  from an uploaded file (`handleDataEdit`). A model proposes operations; `planEditOps` (`data/contracts.ts`)
  keeps those that fit the declarations, swaps `@label` references for ids minted in the same edit, and returns
  a reason for each one it drops. The rest are committed as actor `master` in one commit. The model is shown up
  to 100 active records of each target type and of each type a `ref` field points at. Where it sits in a turn:
  [chat-turn.md](chat-turn.md) section 5.
- `delete_data` archives every active record of a type, at most 1000 (`handleDataDelete`).
- `import_file` turns a JSON file into records of a type (`importFileToEntity` in `storage/import-file.mjs`):
  [files.md](files.md) section 5.

All three run without a signature: [security-claims.md](security-claims.md) section 5.

### Orphaned types

`orphanedTypes` lists every non-reserved type that has active records and that no installed app holds in
`read` or `write`. After a delete, `handleDelete` (`apps/admin.ts`) sends open pages a `reply` event naming
which of the deleted app's types are now orphaned, with their counts; the catalog marks them. The records stay, the declaration stays
with the deleted app as its owner, and the master's rules offer `delete_data` or an `edit_data` migration into
another app's type (`prompts/master/rules-a.ts`).

## 6. App-own key-value storage

An app granted `storage = "own"` keeps bytes under keys of its own. The server's copy is the `app_kv` table,
keyed by the install of the app (`storageName` in `orchestrator/lib/app-storage.ts`) and the key; the shell keeps
an offline copy in IndexedDB under the same name.

| Step | Code | Behaviour |
|---|---|---|
| At launch | `launchApp` (`host-web/js/sandbox.js`), `hLoadStorage` | `POST /app/kv/get` returns every key. The server's value wins for a key both hold; a key only the device holds is sent up |
| A write | `storage-write` → `writeKv`, `hWriteStorage` | The offline copy is written, then `POST /app/kv/set`. The server's answer is not read |
| On the server | `handleAppKvGet`, `handleAppKvSet` (`data/app-data.ts`) | The id must match `^[a-z0-9-]{1,64}$` (`okAppId`), of an installed app, and the install the request names must be the one there is. A value of nothing deletes the key |
| A scheduled run | `appStorage` in `runtime/schedule-sweep.ts` | Loads the same keys at the start and saves what the run wrote at the end, through `handleAppKvSet` |

The limits differ by layer, and a write that passes one can fail the next without anyone being told:

| Layer | Key | Value | Total |
|---|---|---|---|
| The SDK in the frame (`sdk.js`) | none | 65536 bytes | 5,242,880 bytes |
| The shell's guard (`bridge-guard.js`) | 1 to 1024 characters | 64 KiB | none |
| The server (`handleAppKvSet`) | 1 to 512 characters | 2 MiB | 4000 keys, 8 MiB |
| A scheduled run (`buildImports`) | none | 65536 bytes | none |

How it differs from the entity store: no type, no declaration, no grant beyond the flag, no history, no archive,
no actor, and no route that shows it to the owner or the master. It is in the nightly backup since 2026-12-20
([background-jobs.md](background-jobs.md) section 3). It stays while a deleted app is
in the trash, so a restored app finds its keys again, and is removed with it after 30 days (`pruneTrash` in
`apps/lifecycle.ts`). A new app given the same id is another install and does not find it, neither on the server
nor in the offline copy; that copy itself stays on the device.

## 7. Not enforced, weak

Rows of [security-claims.md](security-claims.md) that bear on data, not repeated here:

- Section 1, "An app only gets the capabilities in its manifest", and "The shell bounds how often a frame may
  ask" (the orchestrator's own quota and commit limit are the bound).
- Section 4, "So does a WIDER one": data types are not judged when a version is reverted.
- Section 5, "What such a turn could trigger": editing, archiving or hiding the owner's data.
- Section 6, "Its privileged calls go through the same checks as on-screen calls", and "A backup stays on the
  machine".
- Section 7, "An app can only act as itself".
- Section 9, "A service is never handed the owner's own data".
- Section 10, "AI-blind" data: the data editor is shown the records it may change.

Found while reading the code for this page, and true of it on 2026-12-20:

- **A reserved type can be declared.** Neither `contractProblems` nor `declareTypes` refuses a reserved name.
  For a manifest with `[data.types.note]` and a required field, `contractProblems` reported nothing and
  `declareTypes` made the app the owner of `note`; the master's next note was then refused for lacking that
  field (tried in a throwaway database).
- **A grant does not need a declaration.** An app may be granted any non-reserved type, declared or not. The
  gate asks for a declaration of every type an app writes but does not fail the build without one, and the
  store accepts any record of an undeclared type.
- **The gate is advisory.** Every contract problem passes on the last round, through an import, on the canvas
  path, and on a revert.
- **Changing an enum is breaking**, adding a value included, while the type holds active records.
- **`import_file` replaces a type's registration before it commits.** The inferred schema has no owner and no
  required fields, so a declared type loses its contract and its owner, also when the import then fails (seen
  in a throwaway database with a row over the size limit).
- **The size limit covers `data` only.** `links` and `reason` have none.
- **Snapshots are cut by id.** The shell loads 100 records of each read type at launch, a scheduled run 1000,
  ordered by an id that is random for records made on screen. An app with more records than that sees an
  arbitrary part of them.
- **The type-wide actions stop at 1000.** `delete_data` and `archive-type` archived 1000 of 1100 records in a
  throwaway database and reported 1000; `restore-type` has the same cap; the gate reads 500 records.
- **The data browser's type archive is recorded as the master's**, the item and restore actions as the
  owner's.
- **Services are not rate-limited**, and their data socket reads a request body of any size.
- **A refused write is silent to the app.** On screen the owner gets a notice; a scheduled run is told every
  commit succeeded; a refused key-value write is dropped on the server with no notice to anyone, for instance a
  key of 513 to 1024 characters, which the shell's guard lets through.
- **The operation log is never read** and never trimmed; no undo exists.
- **No hard delete of one record.** The store has `purge`; nothing calls it.
- **Leftovers.** A deleted app keeps its types; the wipe keeps them too.
- **Not built:** a check that a `ref` names an existing record of the right type; `subscribe`; a check in the
  frame's SDK against the declarations; any migration step in the gate.

The proposal this was built from is [`design/data-contracts.md`](design/data-contracts.md), and the first plan
of the store is [`design/entity-layer.md`](design/entity-layer.md). They are not reference; where they differ
from this page, the code decides.

## 8. Where to look

| Path | What is there |
|---|---|
| `orchestrator/storage/db.mjs` | The `entities`, `oplog`, `types` and `app_kv` tables; `appKvAll`, `appKvSet` and the quota counts |
| `orchestrator/storage/entities.mjs` | `makeEntities`: `commit`, `applyOps`, `query`, `get`, `listByType`, `declareTypes`, `declaration`, `registerType`, `seedCoreTypes`, `history`, `tooBig`, `checkData` |
| `orchestrator/data/contracts.ts` | `parseDataTypes`, `parseKind`, `checkRecord`, `toStoredSchema`, `declFromSchema`, `breakingChanges`, `contractProblems`, `describeDecls`, `planEditOps` |
| `orchestrator/data/app-data.ts` | `handleData`, `appGrants`, the data browser handlers, `handleDataEdit`, `orphanedTypes`, `handleAppKvGet`, `handleAppKvSet` |
| `orchestrator/runtime/capabilities.mjs` | `RESERVED_DATA_TYPES`, `reservedDataTypesIn`, `withoutReservedTypes`, `parseManifestCaps`, `widenedScopes` |
| `orchestrator/runtime/limits.ts` | `allowCommit`, `broadcastDataChange` |
| `orchestrator/runtime/app-imports.mjs`, `runtime/app-runtime.mjs`, `runtime/schedule-sweep.ts` | The `data` and `storage` interfaces of a server-side run, `declsNear`, the snapshot and storage of a scheduled run |
| `orchestrator/build/pipeline.mjs` | `attachDataStore`, the reserved-type and contract steps of `buildVerify`, `foreignTypesOf`, `capsAdded` |
| `orchestrator/build/publish.ts` | `publishBundle`: declaring the types at install |
| `orchestrator/build/flow.ts` | `dataTypesCatalog`, `declaredTypes`: what the build agent and the master are shown |
| `orchestrator/storage/import-file.mjs` | `importFileToEntity` |
| `orchestrator/services/sockets.ts` | A service's data socket |
| `orchestrator/apps/admin.ts`, `apps/lifecycle.ts`, `storage/purge.mjs`, `storage/backup.mjs` | Delete, revert, wipe and backup, and what each leaves |
| `host-web/js/sdk.js`, `host-web/js/sandbox.js`, `host-web/js/app-host.js`, `host-web/js/bridge-guard.js` | The frame's `data` and `storage` imports, the snapshot, the shell's handlers and limits |
| `orchestrator/tests/` | `entity-test`, `contracts-test`, `publish-contract-test`, `app-imports-data-test`, `data-edit-test`, `backup-test`, `cap-contract-test`: run for this page on 2026-12-20, all passing |
