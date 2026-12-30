# The apps that come with the code

A new install is not empty. Six apps are in the repository, as source, and a new install packages and
installs them by itself at its first start:

| App | Kind | What it keeps |
|---|---|---|
| `calendar` | widget (a home tile) | nothing |
| `units` | widget | its own storage |
| `clock` | widget | nothing |
| `notes` | app | its own storage, and the shared data type `markdown_note`, so the assistant can read and write notes |
| `dev-tools` | app | its own storage |
| `dino-dev` | graphics app (a game) | its own storage |

The three widgets are put on the home board. Nothing is said in the chat and nothing is asked: the owner finds
them there, and each is one line in the activity list.

## Where they are

`starter-apps/<id>/`: `manifest.toml`, the files under `src/` (`.js`, or `.mjs` for a graphics app), and
optionally `flows.json` and `icon.svg`. Nothing else may be in a folder, and a link is refused. The list is in
`orchestrator/apps/starter.ts` (`STARTER_APPS`), each entry with the hash of its folder (`starterHash`).

They are source, not built bundles: a bundle is signed with the keys of the machine that built it, so every
install builds its own.

## How they are installed

Each one goes through the build like an imported app (`docs/import-app.md`): the step that writes the code
copies the folder, the same checks run (data contracts, packaging, the check that the code imports only what
the manifest declares, the pre-install run), and no model is called. Two things differ from an import:

- **No approval.** A new app otherwise always waits for the owner's signature. A starter app is installed
  without it. This is the one such install, and `docs/security-claims.md` says what it rests on: the folder
  must be the one the code names (its hash), and it may hold only what stays on the machine: own storage,
  shared local data, scratch, a canvas, the player. The network, a model, a connector, a bucket, the owner's
  files, notifications, the position, a background run and the context pack are refused
  (`offMachineCaps`), whatever the folder's manifest says.
- **No checks after the install.** The flows of a starter app are run by the repository's own tests, not on
  the owner's machine at its first start.

## Once

The shell settings of a new install carry `starter: "pending"`; when the attempt ends it is set to `done`
(`orchestrator/server.mjs`). An app that could not be installed (the machine was not ready to build yet) is
owed: the mark then lists it, the next start tries it again and nothing else, and after three starts it is
`done` whatever is left. So:

- An install that was in use before this existed has no such mark and is given nothing.
- An app the owner deletes does not come back at a later start.
- A newer copy in the repository never replaces an installed app. There is no update path: after the first
  start they are the owner's apps, changed by the assistant like any other, and a change that asks for a
  new sensitive permission needs the owner's signature as always.
- A start that was cut short tries again at the next one; an id that is installed, being built or waiting
  for approval is left alone.

`PAI_STARTER_APPS=off` gives a new install none. The test boxes and the playthrough's box set it.

Each app has one name, the same in English and Vietnamese: the registry, the assistant's list and the tile
then all say the same.

## Changing one

Edit the folder, set its `sha256` in `STARTER_APPS` to the hash `readStarter` reports, and run
`orchestrator/tests/starter-apps-test.mjs` and `host-web/e2e/starter-apps.mjs`. A starter app may never name
the people who wrote it or hold data of theirs.
