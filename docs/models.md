# Which model does what

Checked against the code on 2026-12-28. The work to make every feature run on any provider is issue #185; this page
says what holds today.

## Changing it

In the chat, the button with the model's name opens the picker. It takes the provider (Claude's program, Anthropic,
OpenAI, or any server with OpenAI's interface), the model and the key; every kind of work below then follows, from the
next call on.

- **Try it** asks the model a few short questions and changes nothing: does it answer, can it call tools (builds and the
  assistant's browser need that), can it see pictures, and is the program that builds installed. It says what a model
  can do, not how well.
- Another provider, or a new key, is confirmed and signed by the device. The key goes to the vault under the name of its
  server (`MODEL_KEY.<host>.<mark of the address>`), and is sent to that server alone.
- "More options" takes another model for pictures (what the owner attaches, screenshots, the assistant's browser), and
  the size of a model with a small window: long builds and browser tasks are then shortened in time.
- What was chosen for the provider before is kept in the file and comes back with it, with the lines of `work` that ran
  on its server: those that name a model alone, and those that name the same provider and no other address.
- Where the provider is set in the environment (`PAI_LLM_PROVIDER`), the picker shows it and cannot change it.

The choice is kept as `os` in `providers.json`, which may also be written by hand.

## One place decides

`orchestrator/llm/models.ts` decides which provider and model does each **kind of work**. Code that needs a model
names the kind (`chat`, `vision`, `light`, …), never a provider, a program or a model. `tests/architecture-test.mjs`
fails when another module names one.

The default provider is the first of:

1. `PAI_LLM_PROVIDER`, with `PAI_LLM_MODEL`, `PAI_LLM_BASE_URL` and `PAI_LLM_KEY_NAME`;
2. `os` in `providers.json`, in the key folder (`~/.config/pai-os`);
3. the Claude CLI.

```json
{
  "os": { "provider": "openai", "model": "some-model", "base_url": "http://127.0.0.1:11434/v1" },
  "work": {
    "vision": { "model": "a-model-that-sees" },
    "light": { "provider": "anthropic", "model": "a-small-model" }
  }
}
```

`provider` is `claude-cli`, `anthropic` or `openai` (any server with OpenAI's interface, a local one too). A kind with
no line in `work` follows the default. A line that names another provider or another `base_url`
stands alone: it gets neither the default's model nor its key, and with an address of its own and no `key_name`, no
key is sent. Keys are in the vault, never in this file; `key_name` says which.

Two things to know when writing the file by hand:

- A default with a `base_url` and no `key_name` is sent OpenAI's key, if the vault has one: that is how a router is set
  up with one variable (`docker/README.md`). For a server that must not get it, name its own key, or write
  `"key_name": null`.
- A line of `tiers` with an address of its own and no `key_name` is sent no key (until 2026-12-29 it was sent OpenAI's);
  on the default's own server it gets the default's. An empty `key_name` means no key.
- A line with only a `model` belongs to the default provider of that moment. The picker sets these lines aside when the
  provider changes. After changing the default by hand, look at them too: another provider does not know the name.

With the Claude CLI, the model of a kind with no line is a setting:

| Kind of work | Setting | Used for |
|---|---|---|
| `chat`, `edit` | `PAI_MASTER_MODEL` | the plan of a turn; changing one of the owner's files |
| `build`, `design`, `vision`, `browse`, `code`, `data` | `PAI_AGENT_MODEL` | building; design mocks; judging a screenshot; the assistant's browser; reading an app's code; edits of records, organizing files, exports |
| `build-hard` | `PAI_AGENT_MODEL_HARD` | the last try of a build that keeps failing |
| `light` | `PAI_LIGHT_MODEL` | reading an uploaded file; distilling memory |
| `docs` | `PAI_DOCS_MODEL` | looking up an API's documentation |
| `research` | `PAI_RESEARCH_MODEL` | web research |
| `app-fast`, `app-smart` | `haiku`, `sonnet` | the `ai` capability's tiers; `tiers` in `providers.json` still wins |

## What follows the choice today

| | Another provider |
|---|---|
| The chat, memory, edits of records, organizing files, exports, `ai` in apps | follows |
| Web research | follows, with a Tavily key |
| Building apps, services and skins | follows, with `opencode` installed and a model that can call tools (below) |
| Design, judging screenshots, reading and editing files, writing a script over files, reading an app's code | follows (below) |
| API documentation, before a build and after a failed call | follows, with a Tavily key (`llm/ask-web.ts`); without one the build goes on without it |
| The assistant's browser | follows, with a model that can call tools (below) |

## Building, without the Claude CLI

Building needs a program that reads, writes and runs commands in the app's folder. With the Claude CLI that is
`claude`. With any other provider it is [`opencode`](https://github.com/anomalyco/opencode) (MIT), which belongs to
none of them. Install the version it was tried with; its interface changes between versions:

```bash
npm install -g @opencode/cli@2.6.7        # in Docker: --build-arg INSTALL_OPENCODE=true
```

- An OS that runs as a service finds it after `tools/install-service.sh install` is run once more.
- It runs in the same cage as `claude`, with a throwaway home, and may use only the tools a build is given.
- It never holds the provider's key. It reaches the model through an address on 127.0.0.1 that is open for this run
  only and asks for this run's token; the orchestrator adds the key and offers the model only the
  tools of this build (`llm/model-door.ts`).
- It is given the app's API reference (the worktree's `CLAUDE.md`) as its own instructions.
- A command the agent starts and leaves running (a server, to try it) is waited for by the program: such a run ends
  as silent after five minutes, and counts as failed. Not solved yet (issue #202).
- A follow-up change starts a new conversation (`claude` can continue the last one), and what the owner adds while it
  works waits until the run is over.
- `PAI_BUILD_AGENT` (`claude`, `opencode`, `aider`) overrides the choice. `aider` is older support for Rust apps only:
  it takes its model from `PAI_BUILD_MODEL`, and is given the key.

## The assistant's browser, without a program that drives it

The Claude CLI asks for tools and runs them until the task is done. For another provider the OS does it
(`llm/tool-loop.ts`): the model is sent the task and the browser's tools, each tool it asks for runs, and its answer
goes back, until the model answers in words. They are the same tools and the same instructions as with Claude, and no
others.

- The model has to be able to call tools, and to see: some of the tools answer with a picture. A server that takes no
  tools says so, and the task ends with its words.
- A server that sends nothing for 5 minutes is given up; the whole task may take an hour. A server that only says that
  it is still there counts as sending. A model that asks for tools 400 times is ended.
- Old answers, pictures and the texts of files it wrote are left out when the conversation grows long. When the
  provider refuses a request, it is asked once more with less; a very small context window may still not be enough.

## Files, without a program that opens them

The Claude CLI opens files itself. Another provider is sent them in the request (`llm/ask-files.ts`): a picture as a
picture (made ready by `fitPicture`), a text as text up to 200,000 characters, a PDF as the text of its first 200
pages and, when it has next to none, its first 8 pages as pictures. What is left out is said to the model. For the
summary of an upload the first 20,000 characters are enough. A PDF needs `pdftotext` and `pdftoppm` (`poppler-utils`), run in the cage with the
network off; neither the Docker image nor the installer brings them. Any other format is refused with an error.

- A picture needs a model that sees. Reading an uploaded picture goes to the `vision` kind, not to `light`. A design
  with a reference picture goes to `design`: choose a model that sees for it too.
- A file is edited by an answer (`storage/answer-edit.ts`): the places to change, each found exactly once, or the whole
  new text. The OS makes the change. Only UTF-8 text can be edited so. An answer that was cut off changes nothing.
- An app's source is given to the `code` kind with its lines numbered, up to 200,000 characters (`sourceGiven` in
  `master/code-reader.ts`), the file it begins in first; what is left out is named, to the model and to the assistant.
- These answers are taken as they are written and stopped for silence, not for their length.
