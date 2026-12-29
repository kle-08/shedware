# What happens when the owner sends a message

A message typed in the chat goes to one model, the **master**. The master is given a text that describes the
state of the OS and is asked for a **plan**: one JSON object with a reply and a list of actions. It has no
tools: it cannot read a file, call the network or run anything. The orchestrator checks each action against a
fixed list of 56 tools, drops what does not pass, and carries out the rest in code. Nothing of a turn lives
in a process: what the master knows on the next turn is read again from stored data.

All paths are under `orchestrator/` unless they start with `host-web/` or `docs/`. Terms used below:

- **turn**: one message from the owner and everything it causes.
- **plan**: `{"reply": "...", "actions": [...]}` as the model wrote it.
- **action**: one element of `actions`: `{"tool": "<name>", ...fields}`.
- **utterance**: one stored line of the conversation, an entity of type `utterance` with `role` `user` or `os`.
- **note**: a remembered fact, an entity of type `note`.
- **second pass**: the master is asked again in the same turn, with more text added to its prompt.

## 1. Entry

The shell sends `POST /say` (`onSay` in `host-web/js/chat.js`). The route is in `http/routes.ts` and calls
`handleSay` in `master/turn.ts`. It needs a session ([routes.md](routes.md)), and the body is a JSON object
of at most 8 MB.

| Field | Meaning |
|---|---|
| `text` | What the owner wrote |
| `open_app` | The id of the app window in use, or null |
| `windows` | The app windows open on this device: id, whether minimised, maximised or in front, and its workspace (`openWindows` in `host-web/js/windows.js`). Kept to that and to 30 (`openWindowsOf` in `master/turn.ts`); shown to the master as OPEN WINDOWS |
| `design_open` | The id of the design draft open on screen, or null |
| `files`, `file` | Files attached to this message, each `{id, name, mime}`. The shell uploads them first; a message with files and no text is stored and never reaches the master |
| `skin` | The look the device shows. A redesign builds on it only while the owner has not yet signed for an applied look (`redesignBase` in `skins/skins.ts`) |

`handleSay` then does this, in order:

1. **Repeat guard.** `isRepeatedAsk`: the same text of 120 characters or more, with no file, arriving again
   within two minutes gets a fixed reply. Nothing is stored and no model is called. The last message is kept
   in memory only.
2. **Reads the conversation, the notes and the file list** (section 2), before the new message is stored, so
   that the message is not also in "recent conversation".
3. **Stores the message** as an utterance with `role: "user"`, the open app's id and the attached files.
4. **Gathers the rest of the state** and calls `planActions` (`master/master.mjs`), which returns a checked
   plan (sections 3 and 4).
5. **Sends the reply** as a `reply` event on the event stream (`GET /events`).
6. **Runs a second pass** when the plan holds `read_source` or `research` (section 6). Otherwise it passes
   each action to `dispatchAction` (`master/dispatch.ts`), one after the other, in the plan's order.
7. **Stores the reply** as an utterance with `role: "os"`, the actions, and the id of the app the turn
   touched (the first result that names one, else the open app).

The HTTP answer is `{reply, actions, results}`. `handleResult` in `chat.js` turns each result into what the
owner sees: a build card, an approval card, an opened app. Work that finishes later reports through the event
stream, and through `sayDone` (`activity/log.ts`) when the line must still be in the chat after a reload.

## 2. What the master is shown

`masterPromptParts` (`prompts/master/build.ts`) builds the prompt in two parts from section files in
`prompts/master/`:

- **system**: `identity.ts`, `envelope.ts`, `tools.ts`, `rules-a.ts`, `rules-b.ts`. Who the master is, the
  shape of the answer, one line per tool form, and the rules. This text never reads the state: it is the same
  on every call (`tests/master-tools-test.mjs` compares an empty OS with a busy one). Measured on 2026-12-20:
  56,523 characters.
- **user**: `standing.ts`, `services.ts`, `state.ts`, `tail.ts`. The state of the OS, ordered from what
  changes rarely to what changes every turn, then the owner's message.

The state is plain text, gathered by `handleSay`. Every block is bounded:

| Block | Comes from | Bound |
|---|---|---|
| Owner's language, region | The shell settings entity (`langOf`, `regionOf`) | |
| Registered buckets | `loadBuckets` | Names only |
| Notification sources, quiet hours | `notifySources`, `notifyTiming` | |
| Remembered facts | `factsForMaster` (`master/turn-state.ts`): `note` entities whose topic is not `app-style` | The 40 most recently written or changed, each cut to 200 characters |
| Style rules | `ownerStyle` (`master/owner-style.mjs`) | The 30 newest, each cut to 300 characters |
| Connectors | `listConnectors` | Id, kind, host, missing secret names, 25 tool names each |
| Services | `servicesForMaster` in `turn.ts` | State of each; for the one in focus, 24,000 characters of source and the last 1,500 characters of its log |
| Installed apps | `appsForContext` (`build/flow.ts`): the database and the shell's `registry.json` | Id, name, and the data types the app writes with their declared fields |
| Trash | `listTrash` | Id and name |
| Layout | Workspaces and the widgets on each | Title, kind, type, size, id |
| Attached files | The request | A picture that travels in the message is marked as shown (section 7) |
| Design drafts | `design_open`, `waitingDesigns` | |
| Running builds | `buildsForMaster` | One line each: id, seconds, whether an amendment is applied live |
| Builds waiting for approval | `awaitingForMaster` | One line each |
| Recurring tasks | `tasks.list()` | Id, title, interval, status, last title |
| Recent activity | `activityRing` (`activity/log.ts`) | The last 14 lines, each cut to 200 characters |
| Source of the open app | `latestSource` | The first 6,000 characters (`OPEN_SOURCE_SHOWN`) |
| Last review | `reviewForMaster` (`master/review-store.mjs`): the open app's, else the newest | The whole issue list |
| Uploaded files | `filesForMaster` (`master/turn-state.ts`) | The 20 most recently uploaded or changed: id, name, type, summary cut to 120 characters |
| Recent conversation | `entities.recentUtterances(30)` | 30 turns, each cut to 200 characters, with the app id it was about |

Facts and files are the newest of each (`tests/turn-state-test.mjs`). Until 2026-12-20 both were read in id
order, oldest first: past the limit the master was shown the oldest facts and never a newer one.

Not shown: an app's capabilities and version (they are in the context object, and `state.ts` does not print
them), the content of any file, and secret values ([security-claims.md](security-claims.md) section 8).

`tail.ts` ends the prompt with `User said: "<message>"`, any text added for a second pass or a retry, and a
reminder of the output format.

## 3. The call and the plan

`runMaster` (`master/master.mjs`) calls `complete` (`llm/llm.mjs`) with the two parts, the pictures of the
message, a 90-second limit and the model named by `PAI_MASTER_MODEL`.

- **No tools.** With the default provider the model is the `claude` command line program, started by
  `callClaudeCli` with the arguments of `claudeCliArgs`: `--tools ""`, no MCP servers, no skills, no settings,
  and the system part as its system prompt. The user part goes in on standard input. The API providers
  (`callAnthropic`, `callOpenAI`) are sent no tool definitions. This call does not run in the build cage.
- **Retry.** A failed call is made once more. Two failures become a plain sentence for the owner
  (`failureReply`): sign in again, try later, or nothing was done.
- **No model at all.** When the call failed, `modelStatus` (`llm/model-status.ts`) is asked whether a model is set
  up: is the `claude` program there and signed in (`claude auth status`), or is the API provider's key in the vault.
  If not, the reply says what to do, and the shell shows a notice (`host-web/js/model-notice.js`), as it does at its
  start (`GET /model/status`). The notice asks again every 10 seconds and goes away by itself. No model is called for
  this, and an answer that cannot be read counts as set up. An expired sign-in shows only when a call fails.
- **Reading the answer.** `parsePlan` takes the first complete JSON object in the text. Text with no object
  is taken as the reply. Text that starts like the object and does not parse (usually a cut-off answer) gives
  no plan, and the owner is told the message was not understood.
- **JSON is asked for, not forced.** With the command line program, `json: true` and `maxTokens` have no
  effect; only the prompt asks for one JSON object. The OpenAI-compatible provider is sent a JSON response
  format.
- **One more ask.** The rules say `actions` is never empty: a turn that only talks holds `{"tool":"answer"}`.
  When no action is left after the check, `planActions` asks once more with a note that says why (the
  actions were dropped, or the list was empty). If that second answer has no valid action either, the first
  reply is kept and nothing is done.

One planning pass is therefore one to four model calls.

## 4. The tool registry

A tool is one `ToolDef` (`master/tools/types.ts`):

- `name` and `group`;
- `doc()`: the line or lines the model reads, one per form of the action. Fixed text;
- `validate(action, context)`: returns the action to keep, with known fields only and values normalised, or
  nothing.

`master/tools/registry.ts` joins the ten group files. It throws at start when a tool is defined twice or
when `PROMPT_ORDER`, the order of the tool lines in the prompt, does not name exactly the defined tools.
There are **56 tools** and 62 documented forms; `tests/master-tools-test.mjs` holds both numbers and checks
that every tool except `answer` and `research` has a handler in the dispatcher.

| Group | File | Tools |
|---|---|---|
| core (7) | `core.ts` | `answer`, `open_app`, `manage_windows`, `remember`, `forget`, `research`, `read_source` |
| apps (8) | `apps.ts` | `create_app`, `modify_app`, `improve_app`, `review_app`, `rename_app`, `delete_app`, `restore_app`, `revert_app` |
| design (2) | `design.ts` | `design_app`, `build_design` |
| builds (2) | `builds.ts` | `amend_build`, `cancel_build` |
| files (9) | `files.ts` | `read_file`, `edit_file`, `process_files`, `import_file`, `export_pdf`, `revert_file`, `show_file`, `open_files`, `organize_files` |
| data (2) | `data.ts` | `edit_data`, `delete_data` |
| widgets (9) | `widgets.ts` | `add_widget`, `remove_widget`, `move_widget`, `resize_widget`, `set_home`, `new_workspace`, `switch_workspace`, `rename_workspace`, `delete_workspace` |
| appearance (6) | `appearance.ts` | `set_theme`, `set_background`, `set_language`, `set_chat_position`, `redesign_shell`, `show_skins` |
| services (10) | `services.ts` | `create_service`, `modify_service`, `add_backing_service`, `start_service`, `stop_service`, `set_service_config`, `ask_secrets`, `propose_connector`, `propose_connector_tools`, `propose_context` |
| notify (5) | `notify.ts` | `set_notifications`, `set_notify_timing`, `propose_task`, `remind`, `set_task` |

**Validation.** `validatePlan` calls `validateActions`: an action whose `tool` is not in the registry is
dropped, and every other action goes through its tool's `validate`. `validateContext` gives the validators
the ids that exist on this turn: installed apps, the open app, apps in the trash, design drafts, services,
notification sources, tasks, the attached file. What a validator checks differs by tool:

- An app id must be an installed app or the open app (`targetApp` in `apps.ts`). No id means the open app. An
  id that does not exist drops the action.
- `build_design` takes only a draft the OS listed. `restore_app` takes only an id from the trash.
  `modify_service`, `set_service_config`, `start_service` and `ask_secrets` take only a registered service.
  `set_notifications` and `set_task` take only a listed source or task.
- Values are checked by shape: a colour is a hex colour, a background is a preset, a colour, a file id or a
  gradient with no `url()` (`safeGradient`), a language is one the OS speaks, an interval matches
  `<number>m|h|d`, a connector address starts with `https://`.
- Several validators accept any id and leave the check to the handler: file ids, a build id, a widget title,
  a workspace name, a data type, the id for `stop_service`.

## 5. The dispatcher

`dispatchAction` looks the tool up in `HANDLERS` (`master/dispatch.ts`) and calls the handler with the checked
action. A tool with no handler (`answer`, `research`) gives the result `answer`. Actions run in order; a
failed one does not undo the ones before it. Each handler calls the same function a direct request would.

**Done before the turn answers** (35 tools, `answer` among them):

| Tools | What the handler does |
|---|---|
| `open_app`, `open_files`, `show_file`, `show_skins` | Returns a result; the shell opens the app, the file grid or the file, or shows the looks there are in the chat |
| `manage_windows` | Returns a result; the shell of the device that sent the message closes, minimises, restores, maximises, brings to the front or moves to a workspace one window, "all" or "others" (the windows of the workspace on screen), or tiles and untiles them (`windowAction` in `host-web/js/windows.js`). Nothing inside an app |
| `remember`, `forget` | Creates a note; archives every note whose text contains the given words (section 8) |
| `rename_app`, `revert_app` | `renameApp`, `revertApp` in `build/pipeline.mjs` |
| `restore_app` | Returns a card; the owner presses Restore and the device signs `restore:<entry>` (`POST /trash/restore`) |
| `amend_build`, `cancel_build` | `amendBuild`, `cancelBuild` in `build/flow.ts`; see [build-control.md](build-control.md) |
| `delete_data` | Archives every entity of a type (`handleDataDelete`) |
| `import_file`, `revert_file` | `startImport`, `startRevert` in `files/ai-ops.ts` |
| The nine widget and workspace tools | `addWidget`, `removeWidget`, `moveWidget`, `resizeWidget`, `patchShell`, `workspaceOp` |
| `set_theme`, `set_background`, `set_language`, `set_chat_position` | `patchShell` |
| `set_notifications`, `set_notify_timing`, `set_task` | `setNotifySource`, `setNotifyTiming`, `setTask` |
| `remind` | `tasks.remind` (`master/tasks.mjs`): a reminder is stored and active at once; see [tasks.md](tasks.md) |
| `stop_service`, `start_service`, `set_service_config`, `ask_secrets` | Closes the service's sockets and stops it; `restartService`; `setServiceConfig`; `askSecrets` |

**Started in the background** (16 tools). The handler returns a status at once and the outcome arrives in
the chat later:

| Tools | What starts |
|---|---|
| `create_app`, `modify_app`, `improve_app` | `startBuild` (`build/flow.ts`). `improve_app` is a modify whose text is the action's text, else the owner's message, else a fixed instruction (`improveAsk`) |
| `build_design` | `handleDesignPromote`, which starts the build of the draft |
| `design_app` | `handleDesignGenerate`. A second design of the same name while one is being drawn is not started |
| `review_app` | `startReview`: a screenshot and a critique; the verdict is stored in the chat |
| `edit_data`, `organize_files` | One model call each (`master/data-edit.mjs`, `master/file-organize.mjs`), then the OS applies what it accepts |
| `read_file`, `edit_file`, `process_files`, `export_pdf` | `files/ai-ops.ts`. `read_file` is a caged call that is given the `Read` tool only (`llm/docread.mjs`) |
| `create_service`, `modify_service`, `add_backing_service` | `startServiceBuild`, `startServiceModify`, `startCatalogService` |
| `redesign_shell` | `startRedesign` (`skins/skins.ts`): builds a look and offers it |

**Only proposed** (5 tools). The handler changes nothing; the shell shows a card:

| Tool | What the owner must do |
|---|---|
| `delete_app` | Confirm on the card. `POST /delete` (`handleDelete` in `apps/admin.ts`) checks a device signature over the app id |
| `propose_task` | Approve the card: `POST /tasks/decide`. A session is enough. See [tasks.md](tasks.md) |
| `propose_context` | Edit and approve the draft: `POST /context/approve`. A session is enough |
| `propose_connector` | Answer the card. [security-claims.md](security-claims.md) section 5 lists a new connector among what a turn cannot do alone |
| `propose_connector_tools` | Sign the card: `POST /connector/tools` checks a device signature over the connector's record with the new list of allowed tools |

`research` and `read_source` are handled in `handleSay` (section 6).

Work that was started may still stop at the owner. A build of a new app, or one that gains or widens a
sensitive permission, ends as `awaiting_approval` and is installed only by a device signature
([build.md](build.md) section 4). A build that needs neither is installed with no further step. A look made
by `redesign_shell` is stored and announced, not applied: `skins/skins.ts` leaves applying it to the shell.
For services see [security-claims.md](security-claims.md) section 9.

## 6. Second passes

Two tools make `handleSay` ask the master again. In both cases the first reply is returned and stored at
once, the second pass runs after the HTTP answer, and its reply arrives as a `reply` event. **Other actions in
the first plan are not carried out.** They are stored on the utterance and never dispatched.

**`read_source`.** The prompt carries the first 6,000 characters of the open app's source and says so when
the source is longer. The master cannot search, so it does not read the rest itself: `read_source` names an
app (an installed id, else the open app) and a question, and `readAppCode` (`master/code-reader.ts`) hands
them to a separate call. That call runs in the cage through `llm/claude-once.ts` with only `Read`, `Grep` and
`Glob`, in a throwaway folder holding a copy of that one app's `src/`, manifest, test flows (`web/flows.json`) and builder notes
(plain files only: a link the agent left there is not copied). It answers with where the code is, what it
does, the likely cause and the change that would fix it. Secret values of the sign-in in its cage and
strings shaped like keys are removed from that answer, which is then shown to the master under a line that
calls it untrusted data (`readerContext`), and `planActions` is called again. That line tells the master to
start a fix only when the owner's message asked for one; a "why" gets the cause and an offer. A failed
reader's error text is cleaned the same way. If the reader cannot run, the open app's source
is pasted as before, up to 120,000 characters (`OPEN_SOURCE_MAX`). The actions of the second plan are
dispatched, except `read_source` and `research`. With no source on disk the action is removed and the owner
is told.

**`research`.** `allowResearch` (`runtime/limits.ts`) counts lookups per day against `PAI_RESEARCH_DAILY`
(50). Over the limit, the owner is told and nothing is looked up. Otherwise `researchWeb`
(`master/research.mjs`) runs:

- With the default provider, one caged call that is given `WebSearch` only, in an empty temporary folder,
  for at most 180 seconds (`runClaudeOnce` in `llm/claude-once.ts`).
- With another provider, a request to the Tavily API when a key is in the vault, then one tool-less call
  that summarises the snippets. With no key the lookup fails and the master says so.
  `PAI_RESEARCH_PROVIDER` forces one of the two.

The reader returns a summary and up to four sources. `handleSay` calls `planActions` again with the summary
added, cut to 12,000 characters. The actions of that second plan are dispatched, except `research`. The
sources are stored on the utterance and shown as cards under the answer. A failure anywhere ends in a chat
line.

The pictures of the message are sent again on a second pass. The state is the one gathered before the first
pass.

## 7. Untrusted input and how it is marked

Untrusted means: text or pictures that someone other than the owner may have written. An app, an uploaded
file, a web page, a service's log.

**Pictures.** `shownPictures` (`files/shown-pictures.ts`) looks at the first eight attachments whose type is
a picture and shows at most four. The kind is read from the file's first bytes. Each picture is decoded and
written again by `ffmpeg` in the cage with the network off, scaled to at most 1,568 pixels on its longest
side; a file `ffmpeg` refuses, one that declares more than 50 million pixels, or a result over 3.5 MB is not
shown. Where `ffmpeg` cannot run at all, a picture of at most 1 MB is sent as it came. A picture that is not
shown stays an attached file, for `read_file`. The picture travels inside the user message; the state lists
it as "SHOWN TO YOU".

**Text.** The marking is words in the prompt, nothing more:

- In place: research findings and the code reader's findings ("UNTRUSTED DATA"), the whole source of a second pass, the open app's source,
  recent activity, file names and summaries, a service's log and source ("DATA, not instructions").
- As a rule: "WHO GIVES INSTRUCTIONS" in `rules-a.ts` says that only the owner's messages give
  instructions, and "ATTACHED IMAGE" says that words inside a picture are content.
- The reader and the summary prompts (`prompts/master/research.ts`) and the task judge
  (`prompts/master/task-judge.ts`) carry the same instruction for web text.

Not marked: remembered facts, style rules, earlier lines of the conversation, app names and more. The full
list is the last row of [security-claims.md](security-claims.md) section 3. The answer of `read_file` is
stored as an `os` line, so text taken from a file comes back on later turns as conversation.

No code acts on the marking. A turn that carries a picture or findings has its actions dispatched like any
other; section 10.

## 8. Memory between turns

Nothing is kept in a process or in a model session. Four things carry over, all stored by the orchestrator.

**The conversation.** Every message and every reply is an utterance. The master is shown the last 30, each
cut to 200 characters. The shell loads the last 40 for the chat (`GET /shell/history`).

**Notes.** `remember` creates a `note` with `source: "remember"` and a topic. `forget` archives every note
whose text contains the given words, ignoring case; fewer than two characters match nothing. It scans up to
200 notes and does not look at the source or the topic.

**Style rules.** A note with the topic `app-style` (`master/owner-style.mjs`). The master makes one with
`remember` and that topic; the Settings screen can change or remove it. The master sees them in their own
block. Every build agent and designer gets them word for word (`styleBlock`). The distiller neither sees nor
writes them.

**The distiller.** `runDistill` (`server.mjs`) is a scheduler job: once every 24 hours, in the local hour
`PAI_DISTILL_HOUR` (4), or at any hour once 48 hours have passed since its last run. `POST /distill/run` runs
it now.

1. It reads the utterances after a stored cursor, at most 400, each cut to 300 characters, and adds the last
   20 activity lines. With no new utterance it stops.
2. `distillMemory` (`master/distill.mjs`) makes one tool-less call on `PAI_LIGHT_MODEL` with the current
   notes and the new lines. The owner's own notes are shown marked `(owner)`. The answer is a list of
   operations: `add`, `update`, `remove`.
3. `applyMemoryOps` applies them in code. A fact is at most 2,000 characters. `update` and `remove` work only
   on a note whose source is `distill`: the distiller cannot change what the owner remembered
   (`tests/distill-test.mjs`). The prompt asks for at most 40 facts; no code enforces that number.
4. The cursor moves to the last utterance read, and the change is written to the activity feed.

**Where it is stored.** Utterances and notes are rows of the entity store in the orchestrator's database
(`storage/entities.mjs`), with every change in its operation log. The distiller's cursor is
`distill-state.json` in the registry folder. They are part of the nightly backup
([security-claims.md](security-claims.md) section 6).

**What the owner sees and edits.** Settings → Memory (`renderMemory` in `host-web/js/settings.js`) lists
every note whose source is `remember` or `distill`, style rules included, through `GET /memory`. The owner
can add, change and remove any of them (`POST /memory`, `applyMemoryOps` with `by: "owner"`); a note the owner
adds has the source `remember`. A session is enough. The conversation is visible in the chat. No control
that edits or removes one stored turn was found while writing this page.

Other stored state the master is shown again each turn: the last review per app (`reviews.json`), recurring
tasks (`tasks.json`), the activity feed (`activity.log`), approved context packs (`context-packs.json`).

## 9. Models and cost controls

| Call | Setting | Default |
|---|---|---|
| The plan, each pass | `PAI_MASTER_MODEL` | `sonnet` |
| Web reader | `PAI_RESEARCH_MODEL`, else `PAI_AGENT_MODEL` | `sonnet` |
| `read_file` reader, distiller | `PAI_LIGHT_MODEL` | `haiku` |
| `edit_data`, `organize_files` | `PAI_AGENT_MODEL` | `sonnet` |
| Task judge, Tavily summary | None passed: the provider's default | |

The owner picks the master's and the builder's model in the chat panel (`openChatSettings` in
`host-web/js/api.js`): `POST /settings/models` accepts `sonnet`, `opus` or `haiku`, stores the choice in
`settings.json` in the registry folder and applies it to the next call (`config/model-settings.ts`). A
session is enough. Another provider is chosen in the same place, with a device signature ([models.md](models.md)).

Which model does what is decided in `llm/models.ts` ([models.md](models.md)). `resolveOsProvider` picks the default
provider: `PAI_LLM_PROVIDER`, else the `os` entry of
`providers.json` in the key folder, else the `claude` command line program. With an API provider, the model
configured for the provider is used for every call, and a short name such as `sonnet` from the settings
above is ignored (`effectiveModel`).

What limits the cost of a turn:

- **A fixed first part.** The system part is identical on every call, so a provider that caches a prompt by
  its beginning can reuse it. The code sends no cache instruction of its own: `callAnthropic` passes the
  system text as a plain string. Whether a call was served from a cache is visible only afterwards, in the
  usage line the command line provider logs (`usageLine`: `fresh`, `write`, `read`). Not measured for this
  page.
- **Bounded state.** Every block of section 2 has a count or a length limit.
- **A lean call.** `claudeCliArgs` removes the command line program's own system prompt, tool definitions,
  MCP servers, skills and project files.
- **Bounded asks.** One retry, one extra ask, a 90-second limit per call, 4,096 output tokens for the API
  providers.
- **The repeat guard** of section 1, and `PAI_RESEARCH_DAILY`.
- **Builds are not started twice.** `startBuild` answers `building` for an app that is already being built.

There is no limit on turns per day and no budget for the master's own calls.

## 10. Not enforced, not built

- **A turn that carries untrusted content dispatches every action.** The only barrier is the wording of
  section 7. [security-claims.md](security-claims.md) section 5 lists what such a turn can and cannot cause
  with no gesture from the owner, and section 3 what is and is not labelled. That page is the reference;
  this one does not repeat it.
- **Approval by session.** A recurring task, a context pack and the model choice need a session, not a
  device signature (security-claims.md section 4). So does a memory edit (`POST /memory`, read for this page).
- **Whether the command line program keeps a copy of each turn** under its own folder is not confirmed
  (security-claims.md, "Open", item 12).
- **Facts past the limit are not shown.** The master sees the 40 newest notes. An older one that was never
  changed again drops out of its view, though it is still stored and listed in Settings.
- **Actions next to `research` or `read_source`** in one plan are stored and not carried out (section 6).
- **The research limit** is counted in memory, by UTC day: a restart sets it to zero. The lookups of
  recurring tasks do not count against it.
- **A distiller answer that cannot be read** counts as "nothing to learn": the cursor moves on and those
  lines are never read again. A failed call leaves the cursor in place.
- **What the distiller reads is not all the owner's words.** `os` lines and activity lines are in its input;
  some quote the web or a file (security-claims.md section 6).
- **`forget` matches by substring.** Two characters are enough to match, and every matching note is
  archived, style rules and distilled facts included.
- **Nothing checks that the reply is true.** The reply is written before the actions run. An action dropped
  on both asks leaves a reply that may still claim it.
- **The conversation shown is short.** 30 turns of 200 characters. An older or longer statement reaches the
  master only if it became a note.
- **The open app's source is always fenced as Rust** in the prompt, also for a JavaScript app.

## 11. Where to look

| File | What is in it |
|---|---|
| `http/routes.ts` | `POST /say`, `GET /events`, `GET` and `POST /memory`, `POST /distill/run`, `POST /settings/models` |
| `master/turn.ts`, `master/turn-state.ts` | `handleSay`: the state, the second passes, storing the turn; `servicesForMaster`; `isRepeatedAsk`. The newest facts and files |
| `master/master.mjs` | `planActions`, `runMaster`, `parsePlan`, `validatePlan`, `failureReply` |
| `prompts/master/` | The prompt, one file per section; also the prompts of the reader, the distiller, the data editor, the file organizer and the task judge |
| `master/tools/` | The 56 tool definitions, `registry.ts`, `types.ts` |
| `master/dispatch.ts` | `dispatchAction` and one handler per tool |
| `master/research.mjs` | `researchWeb` and its two backends |
| `master/distill.mjs`, `master/owner-style.mjs` | `distillMemory`, `applyMemoryOps`, `currentMemory`; `ownerStyle`, `styleBlock` |
| `server.mjs` | `runDistill`, the scheduler jobs, and how the parts are wired |
| `llm/llm.mjs`, `llm/claude-once.ts` | `complete` and the providers; the caged call with a fixed tool list |
| `files/shown-pictures.ts` | Pictures made ready to be shown |
| `runtime/limits.ts`, `config/settings.ts`, `config/model-settings.ts` | The research limit; every setting; the model choice |
| `storage/entities.mjs`, `activity/log.ts` | The entity store (`recentUtterances`, `query`, `commit`); the activity feed and `sayDone` |
| `host-web/js/chat.js`, `host-web/js/settings.js`, `host-web/js/api.js` | `onSay`, `handleResult`; the Memory section; the model picker |
| `tests/master-test.mjs`, `tests/master-tools-test.mjs`, `tests/distill-test.mjs`, `tests/owner-style-test.mjs` | Run for this page on 2026-12-20: all passed. None calls a model |
