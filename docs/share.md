# Dragging from one app into another

The user drags an item out of one app's window and drops it on another app's window. Two apps never talk to
each other: each runs in its own sandboxed frame, and a frame cannot follow the pointer once it has left it. The
shell is the only thing both windows share, so the shell carries the drag (`host-web/js/share-dnd.js`).

## The two sides

**Source.** A view node with a `drag` attribute whose value is a JSON string:

```json
{ "t": "div", "txt": "Buy milk", "a": { "drag": "{\"kind\":\"text\",\"text\":\"Buy milk\",\"name\":\"Buy milk\"}" } }
```

The fields are `kind`, `text`, `ref`, `name`, `mime`, `url`; at most 64 KB. No capability is needed to be a
source. A press that moves more than a few pixels starts the drag (`host-web/js/sdk.js`).

**Target.** The app declares the kinds it takes, `accepts = ["text"]` under `[capabilities]` in `manifest.toml`,
and handles the event `{source:"drop", kind, name, text, url, ref, mime}`. `accepts` is a declaration: it has no
import and is not a sensitive capability.

**Shell.** While dragging it draws what is carried, marks the open windows that accept the kind, and on release
sends the drop to the window under the pointer. A window that does not accept the kind gets nothing. The source
frame sends the pointer for as long as the grabbed element holds it; when it stops (the app drew a new view, or
the browser gives the pointer up at the frame's edge) the shell follows the pointer itself, so a drag always ends.
A new press in the source frame clears a drag that frame never saw the end of. The drag starts at once; the
address of a dragged image is asked for in the background, and a drop that comes first waits for it.

## The chat panel takes a drop too

The chat is a place of the shell, not an app, so nothing is built on its side and it needs no `accepts`. It is
offered as a place to drop whenever it is on screen:

- `text`: the string is added to the message being written (at most 20,000 characters).
- `image`: the picture is attached to the message being written, like a pasted screenshot. Here the bytes DO
  cross: the shell mints the address itself from the source app's own media key (`ref`) and fetches it. An
  address the app wrote into the payload is not used; the shell fetches nothing an app names.

Nothing is sent: the owner sees what landed and presses send. So "let me drag my notes into the chat" needs a
change to the source app only.

### What a drop on the chat becomes once it is sent

- **An image becomes a file in the shared folder.** On send it goes through the chat's own upload
  (`uploadFile` → `POST /upload`, signed by the device), which creates a `file` record: the master can read it,
  and so can an app that is granted files. It is a COPY: the original stays in the source app's private
  space, and deleting either leaves the other. Sent with no text, it is only stored and the master is not
  called. Removed from the message before sending, nothing is stored.
- **Text does not become a file.** It is part of the message: kept in the chat history and read by the master
  like anything the owner types. The data in the source app is unchanged and shared with no one else.

This is, today, the one way a picture gets from an app into the shared folder (besides the PDF export button),
and it always passes through the owner's hands: an app cannot do it by itself.

## What crosses today

| Kind | The target gets | Usable for |
|---|---|---|
| `text` | the string, whole | anything: it is the target's own from then on |
| `image` | an address to show the picture, minted by the OS from the source's media key; it expires | showing it now. Not saving, attaching or sending: the bytes do not come with it |
| anything else (`file`, a record id) | the fields as the source wrote them | nothing: a `ref` belongs to the source app and the target has no permission to open it |

So a record crosses as its text (the source puts the fields the other app needs into `text`), not as a
reference.

`kind` is a free string: the shell only compares it with the target's `accepts`. The drop gesture is the only
authorization, and what crosses is what the source app chose to put in the payload; the shell does not compare
it with what is on screen.

## Not built

A one-time permission for the target to read the dropped file or record (the original design: a typed
reference plus a grant that covers that one item, made on the gesture). Until it exists, "drag a photo into a
mail to attach it" cannot work.

## Who is told

- The build prompts, in both languages and for a change to a Rust view app: `dragDropRule` in
  `orchestrator/prompts/build/blocks.ts`. It names only `text` and `image`, and says what an image is good for.
- The master: a drag between two apps is two changes, one per app (`prompts/master/rules-b.ts`); it says what
  does not cross instead of promising it.

Test: `host-web/e2e/app-drag-test.mjs` (two JavaScript fixture apps, a real mouse drag between their windows
and onto the chat panel; for the image the orchestrator's two media answers are stood in for).
