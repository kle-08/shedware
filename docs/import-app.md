# Import an app from a folder

An app that was built somewhere else (another instance, a test box) can be brought in without building it
again. There is no button for it: it is a script, run on the machine the orchestrator runs on.

```
node tools/import-app.mjs <folder> [--widget]
```

The folder is what the OS keeps beside an installed version (`registry/<app>/<version>/`):

| File | |
|---|---|
| `manifest.toml` | required: id, name, version, `tier = "view"`, `lang = "js"`, capabilities, data types |
| `src/app.js` | required: the app |
| `flows.json` | optional: the app's own interaction tests |
| `icon.svg` | optional (the icon may also be in the manifest) |
| `pictures.json` | optional: the pictures the app asks the OS to make (`docs/graphics.md`); they are made on this machine, with the owner's key for the image model |
| `DEV_LOG.md` | optional: the notes of the builds that made it; a later change to the app reads them |

Nothing else in the folder is read, and a link is refused. `--widget` installs the app as a home tile only.

## What happens

The import is a build like any other, except that the step that writes the code copies the folder
(`orchestrator/build/import.ts`). The same gates run: the data contracts, packaging, the check that the code
imports only what the manifest declares, the pre-install run. Then the app waits in the chat for the owner's
approval, with every permission it asks for, as a new app does. Nothing is installed before that. It keeps the
folder's version number.

No model is called. A folder that fails a gate is refused with the reason; it is not sent to an agent to be
fixed. After the install the usual checks run (the trial run, the app's flows, the tile fit) and what they find
is reported in the chat, but the OS does not start changing the app by itself. Ask for a fix in the chat if you
want one; from then on it is an app like the others.

## After the approval: an app like the others

Once approved, nothing marks the app as imported any more. It is recorded and installed by the same code as a
built app (`publishBundle`), so:

- **The master sees it**: it is in the app list the master is given, with its name, its permissions and the
  data types it keeps, and can be talked about, opened, pinned, renamed, deleted or reverted like any app.
- **It can be changed**: a change request starts from the installed `src/app.js`, stays JavaScript, and is
  given the `DEV_LOG.md` that came with the folder. Versions continue from the folder's number (0.1.3 becomes
  0.1.4).
- **From its first change on, the OS repairs it by itself** after an install, as it does for an app it built.
  "Reported, not repaired" holds only for the install of the import itself.

One difference on the first change: the agent cannot continue the conversation that wrote the app (that session
stayed on the instance where it was built), so it starts from the code and the build notes alone.

Read from the code paths above; a change to an imported app has not yet been run with a real model.

## Limits

- JavaScript view apps only. A Rust app would have to be compiled, and compiling Rust runs code.
- Only an id that is not installed. Delete the installed app first, or change the id in `manifest.toml`.
- The folder is a path on the orchestrator's disk. With Docker, copy the folder into the container and run
  the script there.
- This is for an app the owner trusts (their own, from another instance). The gates were written for code an
  agent of this OS produced; they have not been reviewed against code written to get past them. The sandbox an
  app runs in and the approval of its permissions hold either way.

## Who may call it

`POST /import` takes no session and no device signature: a paired phone must not be able to name a folder on
the machine. The script shows the **local token**, which the orchestrator writes to its key folder at every
start (`local-token`, mode 600; `orchestrator/security/local-token.ts`). Reading it takes the same access as
reading the orchestrator's signing keys. The build cage hides the key folder from the build agent. `PORT` and
`PAI_KEY_DIR` are read by the script as the orchestrator reads them.
