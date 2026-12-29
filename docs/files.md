# The owner's files

A file the owner uploads is stored as bytes in a file store and recorded as a `file` record in the database.
A model reads it once to write a short summary, so the master can find it by what it contains. The master can
then read it, edit it, run a script over it or turn it into app data. It cannot delete it: that takes the
owner's device signature. An app never sees these uploads. An app has its own file space, and may be granted
one bucket of the owner's.

All paths are under `orchestrator/` unless they start with `host-web/`. Terms used below:

- **file store**: where bytes are kept. A folder on disk, or one S3-compatible bucket (section 1).
- **store key**: the name of one object in the file store, such as `uploads/ent_…`.
- **`file` record**: one entity of type `file` in the database: the file's name, type, size and store key.
- **master**: the model that plans each chat turn. It has no tools; it returns actions, and the orchestrator
  carries them out ([chat-turn.md](chat-turn.md)).
- **cage**: the bubblewrap sandbox of `build/sandbox.mjs`. What it holds and what it does not is in
  [security-claims.md](security-claims.md) section 2.
- **device signature**: a signature by one of the owner's paired devices over a message that names the
  action. It is good for five minutes and accepted once (`verifyDevice` in `security/devices.ts`;
  [security-claims.md](security-claims.md) section 4).

## 1. Where the bytes are kept

`loadR2` (`storage/r2.mjs`) decides, at every call:

| Case | Store |
|---|---|
| The vault file `secrets.json` in the key folder has an `r2` entry with `endpoint`, `access_key_id`, `secret_access_key` and `bucket` | That bucket. Requests are signed in `r2.mjs` (`call`), path-style, region `auto` |
| No such entry | A folder on disk: `PAI_BLOB_DIR`, or `blobs` in the key folder (`PAI_KEY_DIR`, default `~/.config/pai-os`) |
| No such entry and `PAI_FORCE_R2` is set | None. The handlers answer an error, or do nothing |

The two settings are in `config/settings.ts`; the key folder is `paths.keyDir` in `config/paths.ts`. Both
stores answer the same functions (`put`, `get`, `getBytes`, `del`, `head`, `getRange`, `getStream`, `list`,
and the multipart calls). In the folder store a key `a/b/c` is the file `<folder>/a/b/c`; empty, `.` and `..`
segments are dropped from a key (`safeSegs`), and a content type is kept in a side file `<path>.ctype`.
`tests/r2-local-test.mjs` covers the folder store.

One store holds everything, under these prefixes:

| Prefix | What | Written by |
|---|---|---|
| `uploads/<file id>` | An owner's file as uploaded, a script's output, an exported PDF | `handleUpload`, `processWithScript`, `exportHtmlAsFile` |
| `uploads/<file id>/v<N>` | The file after its edit number N-1 | `applyFileEdit` |
| `thumbs/<store key>` | The small preview of an image | `handleThumbPut` |
| `apps/<app id>/<key>` | An app's private files, and uploads the owner made into that app (`up/<id>`) | `fileOp`, `handleUploadToApp`, the multipart handlers |
| `shared/<type>/…` | Files apps share by data type | `fileOp` |
| `backups/pai-<time>.json` | A copy of each database backup (section 7) | `snapshot` in `storage/backup.mjs` |

A bucket the owner registered for an app (section 6) is a different thing: another bucket, with its own
credentials, reached through `integrations/bucket-client.mjs`.

## 2. How a file gets in

The shell uploads; an app cannot. `uploadFile` (`host-web/js/files-ui.js`) reads the file, hashes it with
SHA-256, asks the kernel to sign `upload:<hash>`, and posts the raw bytes. It is called for each file attached
to a chat message (`onSay` in `host-web/js/chat.js`) and by the upload button of the files panel
(`uploadToFolder`). A message with files and no text only stores them: the master is not called.

`POST /upload` needs a session and the device signature ([routes.md](routes.md)). `handleUpload`
(`files/uploads.ts`) does, in order:

1. Refuses when no device is paired, or when the signature over `upload:<sha256 of the body>` is not valid.
2. Refuses a body over 25 MiB (`UPLOAD_MAX`). The route itself stops reading at 26 MiB and answers 413
   (`rawBody` in `http/routes.ts`).
3. Takes `name` (cut to 200 characters) and `mime` (cut to 100, default `application/octet-stream`) from the
   query string. Any type is accepted. The type is what the device said; the bytes are not examined.
4. Stores the bytes at `uploads/<id>`, where `<id>` is a new entity id `ent_…`.
5. Creates the `file` record with that id, as actor `owner`:
   `{ name, mime, size, r2key }`. `r2key` is the store key.
6. Writes an activity line, broadcasts `data-change` with `kinds: ["file"]`, and answers
   `{ ok, file_id, name, mime, size }`.
7. Starts `describeFile` in the background (section 3). The upload does not wait for it.

**The record.** The `file` type requires `name`, `mime` and `size` (`seedCoreTypes` in
`storage/entities.mjs`). Other fields appear later:

| Field | Set by | Meaning |
|---|---|---|
| `r2key` | upload, edit, revert | The store key of the current bytes |
| `summary`, `tags` | `describeFile` | One phrase of at most 200 characters and up to 6 keywords |
| `version`, `prev_r2key` | `applyFileEdit`, `revertFile` | Edit counter, and the key of the bytes before the last edit |
| `folder` | `handleOrganizeFiles` | The group the file is shown under, at most 80 characters |
| `derived_from` | `processWithScript` | The ids of the files a script made this one from |

`file` is a reserved type (`RESERVED_DATA_TYPES` in `runtime/capabilities.mjs`): no app can be granted it, so
no app reads the list of the owner's files. Creating, patching and archiving a record are written to the
`oplog` table with their inverse, like any entity.

## 3. After the upload

### The summary

`describeFile` (`llm/docread.mjs`) fetches the bytes, writes them as `doc.<ext>` in a new temporary folder,
and makes one model call through `askAboutFiles` (`llm/ask-files.ts`): model `PAI_LIGHT_MODEL` (default
`haiku`), the `Read` tool only, in the cage with the network on, 120 seconds. The extension comes from the
declared type for PDF, text, Markdown, CSV and JSON, else from the file's name, else `bin`. The model returns
JSON with a summary and tags; `handleUpload` patches them onto the record and broadcasts again. When the call
fails, or its answer holds no summary, the record stays without one and nothing is reported.

The same call runs again after an edit and for every output of a script.

### Previews of images

The server has no image library, so the owner's device makes the preview. After an upload of an image,
`thumbForUpload` (`files-ui.js`) draws it at most 320 pixels wide, encodes it as WebP, and posts it to
`POST /file/thumb` with a signature over `thumb:<file id>:<hash>`. `handleThumbPut` (`files/thumbs.ts`) accepts
at most 200 KB of JPEG, PNG or WebP (judged by the first bytes), only for a `file` record whose type starts
with `image/`, and stores it at `thumbs/<the file's store key>`.

`GET /file/thumb/<id>` (session) answers the preview, or 204 when there is none. The files panel then loads
the original once, shrinks it and sends the preview back (`loadThumb`). An edit gives the file a new store
key, so it has no preview until it is next shown.

### A picture attached to a message

Before the master is asked, `handleSay` (`master/turn.ts`) calls `shownPictures` (`files/shown-pictures.ts`)
on the files attached to that message. A picture that passes is sent to the model inside the message, as
base64; the master still has no tool.

- Only attachments whose declared type is empty or `image/…` are looked at, the first 8 (`LOOKED_AT_MAX`); at
  most 4 are shown (`SHOWN_MAX`).
- Only the bytes of a `file` record can be loaded (`fileBytes`). The kind is read from the first bytes: PNG,
  JPEG, GIF or WebP (`pictureKind`).
- `fitPicture` runs `ffmpeg` in the cage with the network off, 30 seconds: the picture is decoded and written
  again, its longest side at most 1568 pixels, a PNG as PNG and anything else as JPEG. A picture that declares
  more than 50,000,000 pixels, that `ffmpeg` cannot decode, or whose result is over 3,500,000 bytes is not
  shown.
- Where no scaler can run at all (no `ffmpeg`, no cage), a picture of at most 1,000,000 bytes is sent as it
  came. This is the one case in which bytes reach the model unchecked.

A picture that is not shown stays an attached file; `read_file` still works on it.
`tests/shown-pictures-test.mjs` covers this.

#With another provider than the Claude CLI, reading and editing go another way: [models.md](models.md).

## What runs caged

| Step | Program | Network | Tools or limits | Function |
|---|---|---|---|---|
| Summary, and `read_file` | the model CLI | on | `Read` only; `PAI_LIGHT_MODEL`; 120 s | `askAbout` in `llm/docread.mjs` |
| `edit_file`, and writing a script | the model CLI | on | `Read`, `Write`, `Edit`; `PAI_MASTER_MODEL`; `PAI_FILE_EDIT_MS` (180 s) | `runClaude` in `storage/file-edit.mjs` |
| Running the script | `sh run.sh` | off | `PAI_FILE_PROCESS_MS` (180 s) | `runScriptSandboxed` |
| Making a picture ready to show | `ffmpeg` | off | 30 s | `fitPicture` |
| Rendering HTML to PDF | `google-chrome`, headless | off | `PAI_EXPORT_MS` (60 s) | `renderHtmlToPdf` in `storage/export.mjs` |

Each caged step works in a temporary folder that holds only the files it was given, and that folder is removed
afterwards. A model call in the cage can write only there (`bwrapArgs`). When no cage can be made, the step is
refused; nothing runs uncaged (`runClaudeOnce`, `sandboxRun`). Caged programs are started with `agentEnv()`
instead of the orchestrator's environment ([security-claims.md](security-claims.md) section 8). A caged model
call has the network on and holds a copy of the model sign-in: see section 9.

Three model calls for files run without tools and without a cage, through `complete` (`llm/llm.mjs`): the
master itself, the HTML author of `export_pdf`, and the file organiser. They are given text, not files.

## 4. Seeing a file

`GET /file/blob/<id>` (session) answers the bytes of a `file` record: it loads the whole object into memory
and sends it with the record's `mime` as content type and `cache-control: private, max-age=3600`. There is no
range support on this route.

The files panel (`renderFiles` in `host-web/js/files-ui.js`) asks for up to 200 `file` records, shows images
as previews and other files as a chip, and groups them by `folder` when at least one file has one. A click
opens the file: an image in full, a PDF in the browser's viewer through an object URL, anything else as a
name with a button that opens the blob address in a new tab.

Each turn, the master is given a list of files with id, name, type and summary: the 20 most recently uploaded
or changed (`filesForMaster` in `master/turn-state.ts`).

## 5. What the master can do with a file

The tools are in `master/tools/files.ts`; `dispatchAction` (`master/dispatch.ts`) maps each to a handler,
most of them in `files/ai-ops.ts`. All of them run for the master's turn with no signature: see
[security-claims.md](security-claims.md) section 5.

| Tool | Handler | What it does | Undo |
|---|---|---|---|
| `read_file` | `startFileRead` | A model reads the file and answers an instruction | nothing changes |
| `show_file` | in `dispatch.ts` | Sends the shell one file's id, name and type to show as a card | nothing changes |
| `open_files` | in `dispatch.ts` | Tells the shell to open the files panel | nothing changes |
| `edit_file` | `startFileEdit` | A model rewrites one file; the result is a new version | `revert_file`, one step |
| `revert_file` | `startRevert` | Points the record back at the bytes before the last edit | none |
| `process_files` | `startFileProcess` | A model writes a script; the OS runs it; each output is a new file | the inputs are untouched |
| `import_file` | `startImport` | A JSON file becomes records of a data type | archive the records |
| `export_pdf` | `startExportPdf` | A record of a data type becomes a PDF file | delete the file |
| `organize_files` | `handleOrganizeFiles` in `data/app-data.ts` | A model assigns each file a folder name | organise again |

`edit_data` (a data tool) can also take a `file_id`: `handleDataEdit` has the file transcribed with
`readFileWith` and gives up to 40,000 characters of the text to the data editor.

The validators accept any string as a file id; each handler checks that the id is a `file` record. For
`read_file` and `edit_file` a missing id falls back to the first file attached to the message.

### Read

`startFileRead` answers at once with `reading` and calls `readFileWith` (`llm/docread.mjs`) in the background:
the same caged, `Read`-only call as the summary, with the master's instruction in the prompt. The answer is
handed to `sayDone`, so that it is kept as a chat reply (`activity/log.ts`, not read for this page). The
master does not get the file's text in the turn that asked for it.

### Edit, and how versions are kept

`applyFileEdit` (`storage/file-edit.mjs`):

1. Fetches the current bytes and writes them as `doc.<ext>` in a temporary folder.
2. `editWithClaude` runs the caged model call with `Read`, `Write` and `Edit`. The prompt tells it to change
   that one file. The result is read back with `readPlainFile` (`lib/no-links.ts`): a link in its place is
   refused.
3. Stores the result at `uploads/<id>/v<N>`, where N is the record's `version` (1 when absent) plus one.
4. Patches the record: `r2key` to the new key, `prev_r2key` to the old one, the new `size` and `version`.
5. Starts a new summary, and broadcasts `file-changed`.

A new version is stored whether or not the bytes changed. The original at `uploads/<id>` is never written
again. The record's type and name are not changed, so an edit cannot change the file's format on record.

`revertFile` sets `r2key` to `prev_r2key`, clears `prev_r2key` and lowers `version` by one. That is all:

- It undoes one edit. A second revert answers "no earlier version"; the older bytes are still in the store,
  but no tool points the record at them.
- It does not put back `size`, `summary` or `tags`: they keep the values of the edit that was undone.
- After a revert, the next edit stores to the version number that was undone, replacing those bytes.

Old versions are never removed by the OS. `tests/file-edit-test.mjs` covers edit and revert with a stand-in
editor.

### Process with a script

`processWithScript` refuses when there is no cage (`sandboxReady`). It then:

1. Copies each input into a temporary folder under a safe name (`safeName`: the base name, with every
   character outside `A-Z a-z 0-9 . _ -` replaced, at most 100 characters) and makes an empty `out/` folder.
2. **Write.** `authorScriptWithClaude` runs the caged model call (`Read`, `Write`, `Edit`, network on). It can
   write `run.sh` and helper files. It cannot run anything.
3. **Run.** `runScriptSandboxed` runs `sh run.sh` in the cage with the network off, up to
   `PAI_FILE_PROCESS_MS`. A script that runs out of time fails the whole action.
4. Takes every plain file directly inside `out/` (links are skipped; subfolders are not searched). Each becomes
   a new file at `uploads/<new id>` with a `file` record created as actor `master`: its name, a type guessed
   from the extension (`mimeForName`), its size and `derived_from`. Each gets a summary.

The program that can run commands never has the network, and the one that has the network cannot run
commands. No output is an error that quotes the end of the script's error text. The script's exit code is not
checked: outputs are taken whenever there are any and the script did not time out. The owner is not asked
before the script runs.

### Import into app data

`importFileToEntity` (`storage/import-file.mjs`) takes only JSON (a type that contains `json`, or a name
ending in `.json`): one object, or an array of objects. The data type's name is the tool's `type`, or else
the file's name without extension, lower-cased, with runs of other characters turned into `_`, at most 40
characters. A reserved type is refused. It registers the type with a schema inferred from the first row (field
names and rough kinds) and creates one record per row in a single commit, as actor `owner`; if one row is
refused (over `PAI_ENTITY_MAX`, 65536 bytes) none is stored. The file itself stays. Apps granted that type can
then read and change the records ([capabilities.md](capabilities.md#data)).
`tests/import-file-test.mjs` covers it.

### Export to PDF

Two paths end in `exportHtmlAsFile` (`storage/export.mjs`): HTML is rendered by headless Chrome in the cage
with the network off, the PDF is stored at `uploads/<new id>`, and a `file` record is created with type
`application/pdf`.

- **`export_pdf`** (`startExportPdf`, `exportEntityPdf`): takes one record of the named type, asks a model
  with no tools (`PAI_AGENT_MODEL`) to write one self-contained HTML page from its data (at most 60,000
  characters of it), and renders that. A result of more than one page is refused. The record is the first one
  `entities.query` returns for the type: see section 9.
- **An app's export control** (section 6).

The page count comes from `pdfinfo` when installed, else from a count of page objects in the PDF.
`tests/export-test.mjs` covers both; on the machine this page was written on it included a real render.

## 6. How an app reaches files

An app has no access to the owner's uploads. What it has is described, with manifest syntax, calls and
limits, in [capabilities.md](capabilities.md): this section only says how the parts connect.

**The `files` capability** ([capabilities.md](capabilities.md#files)). `handleFileOp`
(`runtime/cap-handlers.ts`) checks the grant and the day's count, then `fileOp` (`storage/file.mjs`) maps the
app's key to `apps/<app id>/<key>`, or to `shared/<type>/…` when the app holds that type in its shared lists.
Content crosses as a string.

**An upload into an app.** The app asks (`requestUpload`, `requestPhoto`); the owner picks files in the
frame; the shell signs and uploads each one (`hFilePick` in `host-web/js/app-host.js`). The bytes go to
`apps/<app id>/up/<new id>` with their content type. No `file` record is made, so the master's list and the
files panel do not show them.

| Size | Routes | Signed message |
|---|---|---|
| Up to 8 MiB | `POST /file/upload-to-app` (`handleUploadToApp`) | `upload-app:<app id>:<hash>` |
| Larger, up to 300 MiB | `POST /file/upload-init` | `upload-init:<app id>:<name>:<type>:<size>` |
| | `POST /file/upload-part`, one per part of 8 MiB, four at a time | `upload-part:<app id>:<upload id>:<n>:<hash of the part>` |
| | `POST /file/upload-complete` | `upload-done:<app id>:<upload id>:<size>` |
| | `POST /file/upload-abort` (session only) | none |

The app must hold `files`. The server keeps each multipart upload's target key in memory (`pendingUploads`),
so the browser cannot change where the parts go; an upload idle for an hour is dropped the next time one
starts, and a restart of the orchestrator loses those in progress.

**Showing a file in the frame.** A frame cannot fetch anything, and its content policy lets images and media
load only from the orchestrator's origin ([app-runtime.md](app-runtime.md) section 6). So the app names a key
in a view node and the shell asks the server for an address that carries a token:

| Node attribute | Shell asks | Address | Good for | Checked when used |
|---|---|---|---|---|
| `media-key` | `POST /app-media-url` (`handleAppMediaUrl` in `files/app-media.ts`) | `/app-media/<app>/<key>?exp=…&sig=…` | 1 hour | the token |
| `bucket-key` | `POST /bucket-media-url` (`handleBucketMediaUrl` in `integrations/bucket-media.ts`) | `/bucket/<app>/<bucket>/media?key=…&exp=…&sig=…` | 1 hour | the token, then the grant and read prefixes again |
| `picture` | `POST /app-picture-url` (`handlePictureUrl` in `files/app-pictures.ts`) | `/app-picture/<app>/<name>.png?v=…&exp=…&sig=…` | 24 hours | the token |

The three `GET` routes need no session: the frame has none. The token is an HMAC-SHA256, cut to 32 hex
characters, over the app id, the key or picture name (and the bucket id), and the expiry, with a secret the
orchestrator creates once (`media.secret` in the registry folder, mode 0600). The first two routes stream
with range requests, so audio and video can seek and the server does not hold the whole object. `picture`
is for pictures an image model made for the app at build time ([graphics.md](graphics.md)), not for the
owner's files; `files/picture-shrink.ts` belongs to that path too.

**The `bucket` capability** ([capabilities.md](capabilities.md#bucket)). The owner registers a bucket with
`POST /bucket/register`, signed over `register-bucket:<hash of the record>` (`handleBucketRegister`). The
record (`buckets.json` in the registry folder) holds an id, the account, the bucket name, the endpoint and the
NAMES of two vault entries; the credentials stay in the vault and are read at each call (`resolveBucketCfg`
in `integrations/bucket-registry.mjs`). An app that names the bucket in its manifest can `get`, `list` and,
only under a `write` list, `put` (`handleBucketOp` in `integrations/bucket.ts`). `handleSay` passes the ids
of registered buckets to the master's prompt each turn. `tests/bucket-test.mjs` and
`tests/bucket-stream-test.mjs` were not run for this page.

**An app's export control.** A view app can send its current view as HTML (`export-doc`). The shell replaces
media addresses the app may show with inline data (`inlineHtmlMedia`), and posts the HTML to `POST /export`
(`startExport`): the PDF lands among the owner's files. Without view HTML the shell calls
`POST /export/entity` (`handleExportEntity` in `data/app-data.ts`), which needs the app to hold the data type
in `read`, takes only `pdf`, and runs one export per app at a time.

**A scheduled run** of an app may `put`, `get`, `delete` and list its files and use its bucket; it cannot ask
for an upload ([capabilities.md](capabilities.md#schedule)).

## 7. Organising, deleting, backup

**Folders.** `handleOrganizeFiles` gives a model with no tools (`organizeFiles` in `master/file-organize.mjs`,
`PAI_AGENT_MODEL`) the id, name, type, size, summary and tags of up to 500 files and an optional
instruction. It patches a `folder` name onto each file the model assigned and reports groups of likely
duplicates. Nothing is moved in the store and nothing is deleted. It runs from the master's `organize_files`
or from `POST /files/organize` (session).

**Deleting an owner's file.** `POST /file/delete` (in `http/routes.ts`) needs a signature over
`delete:<file id>`; the shell shows the kernel's confirmation dialog first (`deleteFileEntity`). The route
deletes the object at the record's current store key, deletes the previews of the current and the previous
key (`dropThumbs`), archives the record, and takes the file out of the wallpaper setting if it was there.

There is no trash for files. The record stays in the database as `archived`, but its bytes are gone, and the
data browser refuses to restore a record of a reserved type (`handleDataItem`). What a delete leaves in the
store: the original and every older version of an edited file other than the current one.

The master has no tool that deletes a file.

**Deleting an app.** An app's files belong to one **install** of it, not to its id. The id is a slug of the
name, so an app that is deleted and another made later under the same name have the same one. A new app gets a
random code (`addVersion` in `storage/db.mjs`), its versions keep it, and its files are under
`apps/<id>@<code>/` (`storageName` in `lib/app-storage.ts`). An app installed before 2026-12-27 has no code and
keeps its files under `apps/<id>/`; so does an app the shell serves that has no row in the registry (`storageFor`).
Its key-value storage and its context pack go by the same name. The shell says which install it asks for, from
the app's manifest; at start every manifest is made to name the install its registry row names
(`syncInstallCodes` in `build/publish.ts`), which they stop doing when the database is replaced by a backup.

`handleDelete` (`apps/admin.ts`, signed) stops a running build of the app, takes its approval card away, moves
the app to the trash (`deleteApp` in `apps/lifecycle.ts`) and leaves its files where they are. A restore
(`restoreApp`) brings back the same install, which finds them; it is refused while another app of the id is
installed, being built or waiting for approval. A media address made before the delete opens nothing until then.
A restore names one trash entry (`<id>@<time>`: of two deleted apps of one id, the one chosen) and is signed by a
paired device over `restore:<entry>` (`POST /trash/restore`, `handleRestore`): the owner
presses Restore in Settings → Trash, or on the card the assistant's `restore_app` puts in the chat. The assistant
cannot restore by itself.

**Delete for good.** Settings → Trash lists the apps in the trash (`POST /trash`) and deletes one for good now
(`POST /trash/purge`, `handlePurgeApp`, signed over `delete-for-good:<entry>`, a message of its own): that entry
with its files, its storage and its context pack, as the daily job removes them; another deleted app of the same id
is not touched. An entry with no registry row (an app the shell served without one) is found by the install its
moved manifest names. It goes through `purgeTrashed` (the same `emptyEntry` as `pruneTrash`) but never gives up:
when the store refuses, the entry stays for another try and the owner is told. Records of data types are not touched; Settings → Data shows those. A restore of an entry whose things are being removed is refused meanwhile, and what an installed app uses
(with or without a registry row) is never removed. The devices connected then are told to drop their copy of the
app's storage (`storage-gone`, `clearAppStorage` in `host-web/js/store.js`), also when the daily job removes an app;
a device not connected keeps its copy. The nightly backups made before keep the app's storage (`app_kv`).

After 30 days the app can no longer be restored, and the daily `trash` job (`pruneTrash`) removes it: first its
files, listing and deleting until nothing is listed (`nukeApp` in `storage/file.mjs`), then its storage and
context pack, then the trash entry. When the store refuses, the entry stays and is tried again the next day. The
entry notes which store the files are in (`storeId`) and also stays while another one is in use: without its
settings the bucket is replaced by the local folder, whose empty list says nothing about the bucket. That is
tried until the app has been in the trash for 60 days. Then the entry goes all the same, with the app's storage
and context pack; the files stay in the store, under a name no app reads, and the activity feed says so. Files
under `shared/` stay. `tests/app-install-test.mjs`.

**Wipe.** `POST /purge` (signed over `purge:all`) calls `purgeAll` (`storage/purge.mjs`): it removes every
app, those in the trash included, empties the entity, usage, `registry` and `app_kv` tables, and deletes until
nothing is listed under `uploads/`, `apps/`, `shared/` and `thumbs/`. When the store keeps some of it, the chat
says so and the wipe can be run again. `backups/` is kept. `tests/purge-blobs-test.mjs` covers the store part.

**Backup.** `snapshot` (`storage/backup.mjs`) runs once a day (`scheduler.register("backup", …)` in
`server.mjs`) and on `POST /backup/run`. It dumps five tables as one JSON file: `types`, `entities`, `oplog`,
`registry` and `app_kv`. It writes the file to the backup folder (`paths.backups`), keeps the newest 7 there, and puts
a copy in the file store at `backups/<file>`; copies in the store are never pruned.

A backup therefore holds every `file` record, with its summary, tags and store keys, and holds **no file
bytes**: not the owner's uploads, not any version, not apps' files, not previews. With the folder store,
the bytes exist once, in that folder.
With a bucket configured, the dump of all entities is sent to it: [security-claims.md](security-claims.md)
section 6, "A backup stays on the machine".

## 8. Limits

| What | Limit | Where |
|---|---|---|
| An owner's upload | 25 MiB | `UPLOAD_MAX` in `files/uploads.ts` |
| A file's name, declared type | 200, 100 characters | `handleUpload` |
| A preview | 200 KB; JPEG, PNG or WebP | `THUMB_MAX`, `thumbType` |
| An upload into an app, one request | 8 MiB | `UPLOAD_APP_MAX` |
| An upload into an app, in parts | 300 MiB declared; a part at most 12 MiB | `UPLOAD_APP_TOTAL_MAX`, `PART_MAX` |
| An app's `put` content, key | 1,048,576 characters; 1024 characters | `CONTENT_MAX`, `KEY_MAX` in `storage/file.mjs` |
| An app's file operations | 1000 a day, or the manifest's `daily_cap` | `handleFileOp` |
| A bucket `get` or `put` body | 262,144 characters | `BUCKET_BODY_MAX` in `integrations/bucket.ts` |
| A JSON request body (`/export` HTML included) | 8 MiB | `JSON_BODY_MAX` in `http/routes.ts` |
| Pictures shown to the master | 4 a message, of the first 8 image attachments | `files/shown-pictures.ts` |
| Summary; tags | 200 characters; 6 | `describeFile` |
| A file read, an edit, a script run, a PDF render | 120 s; `PAI_FILE_EDIT_MS`; `PAI_FILE_PROCESS_MS`; `PAI_EXPORT_MS` | section 3 |
| Files the master lists a turn | 20 | `handleSay` |
| Files the organiser sees; the panel shows | 500; 200 | `handleOrganizeFiles`, `renderFiles` |
| An imported row | `PAI_ENTITY_MAX` (65536 bytes) | `storage/entities.mjs` |

There is no limit on the total size or number of the owner's files, of one app's files, or of kept versions,
and no daily count on the master's file tools. The daily count of an app's file operations is raised by an
upload but does not refuse one. `PAI_FILE_PROCESS_MS` and `PAI_EXPORT_MS` are read when their module loads, so
a change needs a restart.

## 9. Not enforced, not built

Rows of [security-claims.md](security-claims.md) that bear on files, by section; they are not repeated here:

- **Section 2**: "It cannot send data out", "It does not hold the owner's model credentials", "It cannot reach
  local services". The file reader and the file editor are caged model calls with the network on and a copy
  of the model sign-in, working on a file that came from outside.
- **Section 3**: "A picture the owner attaches reaches only the model"; "Untrusted text is labelled as such in
  prompts" (a file's summary is labelled, an attached file's name is not).
- **Section 5**: every action of a turn is carried out, also when the turn carries a picture. Editing a file,
  running a script over files and importing one need no signature.
- **Section 6**: a scheduled run's file writes and bucket writes have no "unattended" gate; a backup does not
  stay on the machine when a bucket is configured.
- **Section 7**: "An app can only act as itself" (the file, media and bucket routes take the app id from the
  request body); "A media token opens only what it was made for".
- **Section 10**: "AI-blind" data is not a mechanism. A stored file's bytes reach a model whenever it is
  summarised, read, edited or shown.

Found while reading the code for this page, and true of it on 2026-12-20:

- **Which files a list holds.** `entities.query` returns records by id, oldest first. The files panel asks
  for 200 and the organiser for 500, so past those numbers they hold the oldest files and miss the newest.
  `exportEntityPdf` asks for one record of a type and so renders the oldest, where the tool's text says the
  latest. (The master's own list was fixed on 2026-12-20: it is the newest 20.)
- **The declared type is trusted.** The type of an upload is the one the device sent. `GET /file/blob/…`
  answers with it as content type, with no `nosniff` header and no `content-disposition`.
- **Delete leaves bytes.** Older versions of an edited file stay in the store after the file is deleted
  (section 7), and nothing prunes them.
- **Revert is one step** and leaves `size`, `summary` and `tags` as the undone edit set them (section 5).
- **Listing is one page.** `list` in `storage/r2.mjs` makes one `ListObjectsV2` request and follows no
  continuation. An app's `listKeys` acts on that one answer (`nukePrefix` asks again until nothing is left). How many keys a bucket
  returns in one answer was not measured here.
- **A multipart upload's size is declared, not counted.** `handleUploadInit` checks and signs the declared
  size; `handleUploadPart` bounds each part and `handleUploadComplete` checks that the parts are complete.
  Nothing adds up the bytes received or bounds the number of parts.
- **A media address for an app's file is not checked against the grant when used**, only when made; the
  bucket address is checked both times.
- **Import replaces a type's registration.** `importFileToEntity` refuses reserved types only. A file named
  after a type that an app declared re-registers that type with the inferred schema.
- **A failed summary is silent**, and a file without one is found by name only.
- **No script approval.** The design note for file processing proposed that the owner confirm a script before
  it runs; that was not built.
- **Not built:** a way for an app to read the owner's uploads other than `import_file`; folders in the store;
  a restore for a deleted file; removal of old versions and old backups in the store; text extraction on the
  server other than by a model.

The design notes these features were built from are in [`design/`](design/README.md) (`file-upload.md`,
`file-edit.md`, `files-capability.md`, `external-bucket.md`). They are not reference; where they differ from
this page, the code decides.

## 10. Where to look

| Path | What is there |
|---|---|
| `orchestrator/storage/r2.mjs` | The file store: the bucket client and the folder store behind one set of functions |
| `orchestrator/files/uploads.ts` | Uploads from the owner's device: to the owner's files, into an app, in parts |
| `orchestrator/files/thumbs.ts` | Previews of images |
| `orchestrator/files/shown-pictures.ts` | Attached pictures made ready to send to the master |
| `orchestrator/llm/docread.mjs` | The summary and the file reader |
| `orchestrator/llm/claude-once.ts` | The one way a tool-restricted, caged model call is made |
| `orchestrator/files/ai-ops.ts` | The handlers behind the master's file tools |
| `orchestrator/master/tools/files.ts` | The file tools as the master reads them, and their validators |
| `orchestrator/storage/file-edit.mjs` | Edit, revert, and processing with a script |
| `orchestrator/storage/import-file.mjs` | A JSON file into records of a data type |
| `orchestrator/storage/export.mjs` | HTML to PDF, and a record to PDF |
| `orchestrator/master/file-organize.mjs` | The model call that proposes folders |
| `orchestrator/storage/file.mjs` | The `files` capability: private and shared keys, `nukeApp` |
| `orchestrator/runtime/cap-handlers.ts` | `handleFileOp`: the grant and the daily count |
| `orchestrator/files/app-media.ts`, `app-pictures.ts` | Token-carrying addresses for an app's media and pictures |
| `orchestrator/integrations/bucket.ts`, `bucket-media.ts`, `bucket-registry.mjs`, `bucket-client.mjs` | The `bucket` capability, its streaming route and registration |
| `orchestrator/storage/backup.mjs`, `purge.mjs` | The backup and the wipe |
| `orchestrator/http/routes.ts` | Every route named here; `POST /file/delete`, `GET /file/blob/…` and `GET /file/thumb/…` are written there in full |
| `orchestrator/build/sandbox.mjs` | The cage |
| `host-web/js/files-ui.js` | The shell's upload, the files panel, previews, delete |
| `host-web/js/app-host.js` | The shell's side of an app's file, upload, media, bucket and export requests |
| `orchestrator/tests/` | `file-edit-test`, `import-file-test`, `export-test`, `r2-local-test`, `purge-blobs-test`, `shown-pictures-test` (run for this page, all passing), `bucket-test`, `bucket-stream-test` (not run) |
