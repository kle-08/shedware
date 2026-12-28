# Services: containers an app talks to

A service is a server that runs in a container on the owner's machine and keeps running when no device is
open. The OS either builds it (a build agent writes the code) or starts a known image as a database. A
service holds nothing by default: no internet, no secret, no access to the owner's data. What it may reach is
a short list, the **envelope**, which the owner signs. The orchestrator then gives the container exactly that
list, through sockets and environment variables it controls.

Read against the code on 2026-12-20. No container was run for this page. All paths are under
`orchestrator/` unless they start with another folder. Terms used below:

- **custom service**: one whose code a build agent wrote. Its image is named `localhost/pai-<id>:<version>`.
- **catalog service**: a fixed image from `SERVICE_CATALOG` (`runtime/services.mjs`): `redis` or `postgres`.
- **envelope**: what the service may reach: data types, secret names, outside hosts, a bucket, a connector
  name, settings. Parsed from the service's `service.toml` by `parseEnvelope` (`build/service-build.mjs`).
- **registry row**: the service's entry in `services.json` in the registry folder: image, ports, limits,
  `enabled`, the approved envelope, the owner's settings.
- **probe**: a throwaway container named `pai-svc-<id>--probe`, used to check a build before approval.
- **vault**: the file of secrets in the key folder, outside the repository (`security/vault.ts`).

## 1. What a service is

| | Custom service | Catalog service |
|---|---|---|
| Asked for with | `create_service`, later `modify_service` | `add_backing_service` |
| Code | Written by a build agent from `template/service-template` (Node, `service.toml`). The Dockerfile is the OS's | None. `docker.io/library/redis:7-alpine` or `docker.io/library/postgres:16-alpine` |
| Built | `podman build`, then a probe run | Not built |
| Envelope | Whatever its `service.toml` declares | No data, no hosts. Postgres: the secret `POSTGRES_PASSWORD` and the plain settings `POSTGRES_USER=pai`, `POSTGRES_DB=pai`. Redis: nothing, and no password |
| First launch | After the owner's signature | After the owner's signature |
| Source kept | `services-src/<id>/` in the registry folder (`saveServiceSource`) | None |

Each service has one container (`pai-svc-<id>`), one named volume (`pai-svc-<id>-data`) and one registry
row. The master's rules (`prompts/master/rules-a.ts`) tell it to use `create_service` only when an app in the
browser will not do (a custom API, server-side work, a self-hosted tool), to propose a short spec first when
the request is vague, and to use `add_backing_service` only when a service needs a database or a cache.

## 2. The master's tools

The master returns a plan; each action is checked by its validator (`master/tools/services.ts`) and carried
out by `dispatchAction` (`master/dispatch.ts`). "Known id" means the id of a row in `services.json`
(`knownSvc`, built from the services the master was shown).

| Tool | The validator keeps it when | Handler (`services/services.ts`) | What happens | Owner's signature |
|---|---|---|---|---|
| `create_service` | `text` is not empty | `startServiceBuild` | The id is `slugify` of the name, or of the first 30 characters of the text. The build runs in the background (section 3) | Always, before the launch |
| `modify_service` | known id, `text` not empty | `startServiceModify` | Refused for a catalog service. The build starts from the stored source | Only when the new envelope reaches more (section 4) |
| `add_backing_service` | `kind` is not empty | `startCatalogService` | `kind` must be in the catalog. A missing `POSTGRES_PASSWORD` is generated and stored in the vault (`ensureVaultSecret`). Nothing is started | Always |
| `set_service_config` | known id, at least one `KEY: value` with an upper-case key and a string, number or boolean | `setServiceConfig` | Only keys the envelope lists under `config`, and never a secret's name. A value is cut at 2000 characters and stored on the registry row. A running service is restarted | None |
| `ask_secrets` | known id | `askSecrets` | The shell shows a form for the names that are missing (section 7) | Each value is signed |
| `start_service` | known id | `restartService` | Launches with the stored envelope. Refused when the row has none | None |
| `stop_service` | `id` is a non-empty string | in `dispatch.ts`, then `stopService` (`runtime/services.mjs`) | The three sockets are closed, the container is removed, the row is marked not enabled | None |

`create_service` does not check whether the id is taken: a create with the id of an existing service builds
its next version and, once approved, replaces it. One build per service id runs at a time (`svcBuilding`). A
service build has a record in the build ledger, so `cancel_build` and `amend_build` apply to it: see
[build-control.md](build-control.md).

No tool and no route deletes a service. After `stop_service` the volume, the image, the registry row and the
stored source remain.

## 3. How a custom service is built

`runServiceBuild` (`services/services.ts`) runs the steps below in the background and reports in the chat.

1. **Container runtime.** `podmanReady` runs `podman info` and accepts only a rootless `podman`. Otherwise
   the chat says there is no container runtime and nothing is built. Only `podman` is ever called; Docker is
   not used. The Docker image of the OS has no `podman`
   ([docker/README.md](../docker/README.md)), so no service can be built there. `add_backing_service` and
   `start_service` do not ask `podmanReady`: without podman the approval card is still shown (and a Postgres
   password still generated), and the launch then fails in `ensureNetwork` with "couldn't create the isolated
   network".
2. **Worktree.** `copyTemplate` (`build/service-build.mjs`) makes `workspace/svc-<id>` from the template, or
   for a modify from the stored source (`ensureServiceSource`; a service built before the source store
   existed is copied out of its image once).
3. **Agent pass.** `runAgentPrompt` (`build/agent-runner.ts`) runs the build agent with the tools
   `Read,Write,Edit,Bash(node:*)` and the prompt `serviceBuildPrompt` (`prompts/build/service.ts`). The agent
   always runs in the build cage, with the network on; when no cage can be made the run is rejected.
   [security-claims.md](security-claims.md) section 2 lists what the cage holds. An agent run that fails is
   ignored here: the checks below run on whatever is in the worktree.
4. **Rounds.** Up to `PAI_SVC_ROUNDS` (3) rounds. Each round runs the checks in order; the first that fails
   sends the agent back with the error, and the last round has no fix pass.

| # | Check | Function | On failure the agent gets |
|---|---|---|---|
| 1 | The envelope holds nothing the owner should never be asked to approve | `envelopeProblems` | The list of problems |
| 2 | The packages are locked and the image builds (below): `podman build --memory 2g --pull=newer`, at most `PAI_SVC_BUILD_MS` (10 minutes) | `buildImage` in `runtime/services.mjs` | The end of the build log |
| 3 | The probe container starts | `startService` with `persist: false` | The start error |
| 4 | After 3.5 seconds the container is running, `GET /healthz` answers with a status from 200 to 499, and `GET /readyz` does not answer 404 or 405 | `statusService`, `getHealth`, `serviceReadiness` | The status and the last 50 log lines |

**What is installed.** The OS writes the Dockerfile (`runtime/service-packages.ts`, on `node:24-alpine`); one in
the source is not read. The agent names what it needs:

- npm packages in `package.json`. `buildImage` first resolves them into `package-lock.json`, in a container that
  holds only those two files; versions already in the lock file are kept while they satisfy `package.json`. Each package must
  then name exactly the address the registry serves that name and version at, with a sha512 hash, or the build is
  refused: the lock file can come from the agent, and npm installs what the address says. Then
  `npm ci --ignore-scripts` installs exactly that. The lock file is stored with the source.
- system programs by their Alpine package name: `[image]` `packages = ["ffmpeg"]` in `service.toml`. Their
  versions are not pinned.

The service's own files are copied in last and nothing runs after that, so no code of the agent's or of an npm
package runs during the build. A package that compiles or downloads something in an install script does not
work; the agent is told which ones have such a script when its service does not start. With nothing to install,
the build has no network. The service is started with `node server.js`, with `PORT` set from `service.toml`.

`envelopeProblems` refuses: a host that is not a plain host name or looks like a placeholder (`example`,
`replace`, `your-`, `changeme`, …); a bucket grant with no prefix; a bucket grant together with a secret
named `R2_…`, `S3_…` or `AWS_…`; a secret name that is not upper-case letters, digits and underscores; a
setting whose name starts with `PAI_` or equals a secret's name.

The probe runs the new image with no secret, no socket and no settings, on the same container network as
running services, with its own volume. `removeProbe` deletes the container and that volume after the check.
The running version of the service is not touched.

When a round passes, `saveServiceSource` replaces the stored source with the worktree (without
`node_modules` and `.git`) and the build returns the image tag, the port and the envelope. This happens
before the owner has approved anything. When the rounds run out, the chat gets the last error. The worktree
is removed in both cases.

## 4. The envelope and the approval

`parseEnvelope` reads `service.toml` in the worktree:

| Field | In `service.toml` | Given to the container as |
|---|---|---|
| `data` | `[capabilities.data]` `read`, `write`, `subscribe` (lists of data types) | The data socket (section 6) |
| `secrets` | `[capabilities.secrets]` `env = [names]` | Environment variables, read from the vault (section 7) |
| `net` | `[capabilities.net]` `hosts = [...]` | The net socket, HTTPS |
| `ws` | `[capabilities.net]` `ws = [...]` | The net socket, one WebSocket exchange per call |
| `bucket` | `[capabilities.bucket]` `name`, `read`, `write` (key prefixes) | The bucket socket |
| `connector` | `[connector]` `name` | Nothing. It is the name apps call the service by (section 8) |
| `config` | `[config]` `KEY = "default"` | Plain environment variables the owner can change |

A catalog service's envelope is written by `startCatalogService`: no data, no hosts, the catalog's secret
names, and the fields `baseEnv`, `catalog` and `image`.

**What is signed.** `runServiceBuild` and `startCatalogService` store a pending entry in `ctx.pending`
(kept on disk by `build/pending-store.mjs`, so it survives a restart) with a request id `svc_<ulid>` and
`bundleHash`, the SHA-256 of the JSON text of `{id, envelope, image}` (a catalog service: `{id, envelope}`, the
image is in the envelope). The hash covers the service id, the envelope and the tag of the image that was
built; each build gets a tag of its own (`nextVersion` counts the builds that wait). It does not cover the port. The shell draws the card from the envelope
(`serviceApprovalCard` in `host-web/js/cards.js`): one line per data list, the secret names, the hosts, the
WebSocket hosts, the bucket prefixes, the connector name, the setting names and the packages with their
versions (`envelope.packages`, so what is signed covers them). `GET /pending` lists what
waits, so the card is drawn again after a reload. A pending entry does not expire.

**The approval.** The device signs `<request id>:<bundleHash>:<decision>` and posts it to `/approvals`.
`handleApproval` (`approvals/approvals.ts`), in its service branch:

1. refuses when there is no such pending entry or no paired device;
2. checks the signature with `verifyDevice` (`security/devices.ts`): made by a paired device, at most five
   minutes old, accepted once. A bad signature leaves the entry waiting;
3. deletes the pending entry;
4. on any decision other than `approve`, writes "rejected" to the activity feed and stops;
5. on `approve`, calls `launchApprovedService` with the id, image, port and envelope of the pending entry,
   waits 2.5 seconds, and writes the service's state to the chat (section 9).

**What runs before the signature.** The agent's code runs twice before any signature: on the agent's own
`node` in the cage, and in the probe container. Neither has a secret or a socket. Nothing is launched with
the envelope's grants before step 5.

**A modify that reaches nothing new is not signed.** `envelopeBroadened` compares the approved envelope
with the new one. The owner signs again when the new one has a secret name, a host or WebSocket host (one
not equal to, or under, an approved host), a data type in `read`, `write` or `subscribe`, a connector name,
another bucket, a bucket prefix the approved ones do not cover, or a package (npm or system) the approved
version did not have, by name: the card then says which are new. A service built before the OS wrote the
Dockerfile is signed again at its first change, unless its own Dockerfile was the starter's: the card says that
its runtime is replaced. Its old Dockerfile stays in the stored source, unread.

A build of a service takes back the requests of its earlier builds that still wait (`waitingRequestsOf`; the shell
removes their cards on `approval-gone`): it started from the source they left, and answering an old one later
would put the service back on an older image. A new version of a package it had does not
count. Otherwise `runServiceBuild` launches the
new image at once with the new envelope and reports "updated". A change of settings names or defaults does
not count.

**A restart uses the stored envelope.** `launchApprovedService` hands the envelope to `startService`, which
saves it on the registry row. Every later start reads it from there and takes nothing from the request:
`start_service` and `POST /service/start` (by id only), the restart after `set_service_config`, the restart
after a secret was set, and `resumeAllServices` when the orchestrator starts. `resumeAllServices` runs only
when `podmanReady` is true and `PAI_NO_SERVICES` is not `1`; a row from before envelopes existed is started
with its data grants only.

## 5. A running service

`launchApprovedService` builds the environment and the mounts, and `startService` runs:

```
podman run -d --name pai-svc-<id> --memory 512m --pids-limit 256 --cpus 1
  --network <PAI_SVC_NETWORK> -p 127.0.0.1:<hostPort>:<port>
  -v pai-svc-<id>-data:<dataPath> [-v <socket file>:/run/pai/<name>.sock ...]
  --restart on-failure:3 [-e NAME ...] <image>
```

| | What the code does |
|---|---|
| Network | `ensureNetwork` creates the network `PAI_SVC_NETWORK` (default `pai-internal`) with `--internal` when no network of that name exists. An existing network of that name is used as it is |
| Inbound | One port, published on `127.0.0.1` only. `hostPort` is a free port picked at the first start and kept on the registry row |
| Mounts | The service's own named volume at `dataPath` (`/data`; for a catalog image the path that image stores its data at), and at most three socket files. No host folder is mounted: not the repository, the registry, the key folder or the vault |
| Environment | `baseEnv`, then the envelope's `config` defaults, then the owner's settings from the row; `PAI_DATA_SOCK`, `PAI_SERVICE_ID`, `PAI_NET_SOCK`, `PAI_BUCKET_SOCK` for the sockets that exist; then the secrets. `containerEnv` passes names only (`-e NAME`) and puts the values in podman's own environment, so no value is on a command line. A name that is not a plain identifier is dropped |
| Limits | 512 MB of memory, 1 CPU, 256 processes. `launchApprovedService` passes no other values, so every service gets these |
| Restart | podman restarts the container up to 3 times after a failure |
| User | No `--user` is passed: the image decides. `podmanReady` requires rootless podman |

Not set by the code: no disk limit, no read-only filesystem, no dropped capabilities, no security options.

Starting a service first removes any container of the same name; the named volume stays. `stopService`
removes the container, then asks podman whether it still exists, and reports success when it is gone.

## 6. The three sockets

A socket is a unix socket served by the orchestrator (`services/sockets.ts`), one file per service and
kind, in `$XDG_RUNTIME_DIR/pai-svc` (or `/tmp/pai-svc-<uid>`; `privateDir` requires a real folder owned by
this user and sets it to mode 0700). The file is mounted into that service's container only. There is no
token: whoever can write to the socket is that service. Each socket exists only when the envelope asks for
it; a launch whose envelope does not ask closes it.

The grant is kept in memory next to the socket and read on every request (`openDataSocket`,
`openNetSocket`, `openBucketSocket`). A relaunch replaces it. The sockets belong to the orchestrator
process, which is why services are launched again when it starts.

| Socket | In the container | Requests (all `POST`, JSON) | Checked against |
|---|---|---|---|
| Data | `PAI_DATA_SOCK` = `/run/pai/data.sock` | `/data/query`, `/data/get`, `/data/commit` | The envelope's `data` lists |
| Net | `PAI_NET_SOCK` = `/run/pai/net.sock` | `/net/get`, `/net/post`, `/net/ws` | `net` for the first two, `ws` for the third |
| Bucket | `PAI_BUCKET_SOCK` = `/run/pai/bucket.sock` | `/bucket/list`, `/bucket/head`, `/bucket/get`, `/bucket/put` | The envelope's `bucket` prefixes |

**Data.** The request goes to `handleData` (`data/app-data.ts`) with the actor `service:<id>` and the
envelope's lists as grants, never an id from the request body. `storage/entities.mjs` refuses a query or a
read of a type that is not in `read`, and a write to a type that is not in `write`; a record is at most
`PAI_ENTITY_MAX` bytes of JSON (65536), and a service cannot purge a record. As for an app, the owner's own
types (memory, chat, files, the shell: `RESERVED_DATA_TYPES`) are never served: `envelopeProblems` refuses
an envelope that names one, and `openDataSocket` takes them out of the grants (`withoutReservedTypes`).
Two differences from an app's data capability: commits are not rate-limited, and the request body has no
size limit of its own. The `subscribe` list is shown on the approval card and compared by `envelopeBroadened`, but the socket
has no request that uses it.

**Net.** `/net/get` and `/net/post` call `get` and `post` in `integrations/net.mjs`, the same guard an
app's `net` capability uses ([capabilities.md](capabilities.md)): `https` only; the host must be public, and
so must every address it resolves to; the host must equal, or be a name under, a host in the envelope; at
most 5 redirects, each checked the same way. A key for the host is added from the vault by `injectAuth`; the
service never holds it and cannot set request headers through this socket, only the body, its content type
and the method (POST, PUT, PATCH, DELETE). Limits (`SVC_NET_LIMITS`): 64 MiB each way and 300 seconds; a
request over 96 MiB as JSON is answered 413. A body can travel as base64 in both directions. `/net/ws` calls
`wsExchange`: `wss` only, a host from the `ws` list, one exchange (connect, send, collect until a marker,
the remote close, the time limit or the size limit), 1 MiB sent, 64 MiB received, 300 seconds. Every request
writes one line to the activity feed: the method, the address without its query, and the status or the
reason it was refused.

**Bucket.** `createBucketSocketServer` and `serviceBucketOp` (`runtime/service-bucket.mjs`). The bucket is
one the owner registered; its credentials are read from the vault per request and never returned. A list or
a read needs a `read` prefix that covers the key, a write a `write` prefix; an empty list grants nothing. A
`put` refuses to replace an existing object unless the request says `overwrite: true`, refuses an empty
object, and checks the stored size afterwards. An object is at most 64 MiB to write and 1 MiB to read as
text. There is no delete. `tests/service-tier-test.mjs` covers these rules against a fake bucket, over a
real unix socket (run for this page: 42 of 42 checks passed).

## 7. Secrets

- **Where.** In the vault, one JSON file in the key folder. `readVaultSecret` reads one name;
  `updateVault` writes through a temporary file and refuses to write over a vault it cannot read.
- **How a service gets one.** At every launch `launchApprovedService` reads each name in the envelope's
  `secrets` from the vault and sets it as an environment variable of the container. A name with no value is
  left out and reported as missing. Nothing is written into the image or the source.
- **Generated.** `ensureVaultSecret` writes 24 random bytes (base64url) for a catalog secret that is not in
  the vault yet. A custom service that declares the same name gets the same value. The Settings page shows
  such a name as locked (`vaultCatalog` in `security/vault-catalog.mjs`).
- **How the owner sets one.** `ask_secrets`, an approval, and a start each send the shell the missing
  names (`offerSecrets`). The form (`secretsCard` in `cards.js`) posts each value to `/secret/set` with a
  device signature over `secret-set:<name>:<sha256 of the value>`. `handleSecretSet` accepts only a name
  that something declares and that is not locked (`vaultItems`), at most 8192 characters. (Settings → Keys
  also adds a key under a new name: `"new": true`, signed as `secret-new:<name>:<sha256>`, checked by
  `newNameProblem`.) For a service
  those names are its envelope's secrets and the key of a known provider among its hosts
  (`serviceSecretNames`). Every enabled service that uses the name is then restarted.
- **What the model sees.** `serviceState` and the master's `SERVICES` block (`prompts/master/services.ts`)
  carry secret names and whether each is missing, never a value. The master's rules tell it not to ask for
  a key in the chat. The probe has no secret. What the build agent's cage shows is in
  [security-claims.md](security-claims.md) section 2; section 8 there has the claim for every model call.
- **Settings are not secrets.** A `config` value is stored on the registry row in plain text, is set by
  the master, and is shown to the master on every turn.

## 8. How an app reaches a service

Through the `connector` capability: see [capabilities.md](capabilities.md). A service that declares
`[connector] name = "x"` has that name stored on its registry row. An app whose manifest has
`[capabilities.connector] name = "x"` calls `request("x", op)`; holding a connector is a sensitive
capability, so the app needs the owner's signature for it.

`handleConnectorOp` (`integrations/connectors.ts`) checks the app's grant, then looks the name up as an MCP
connector, then as an HTTP connector, and last as a service: the first enabled service whose connector name
matches. `callLocalService` sends one HTTP request to `127.0.0.1:<hostPort>`: method GET, POST, PUT, PATCH
or DELETE, the path and body from `op`, at most 110 seconds. The app gets `{status, body}`; the body is
text, and what lies past 1 MiB is dropped. A status outside 200 to 299 is `ok: false`.

There is a second door, for a browser: `/svc/<id>/…` on the orchestrator is proxied to the same port
(`proxyToService` in `http/routes.ts`). It is behind the origin check and the session like every route. The
session token and cookie are removed from what the service receives (`forwardedHeaders`), and a response
cannot set a cookie named like the session (`serviceResponseHeaders`). A page served this way is sandboxed
by a header the proxy adds (`Content-Security-Policy: sandbox`, without `allow-same-origin`): it has an origin
of its own, not the API's, so it cannot read an API answer it opens in a frame or a popup, and it cannot
register a service worker. Its scripts therefore cannot call the service through `/svc/` with the owner's
session either: such a page shows what the service renders, and its links and plain page loads work. A
request it does make to the API is refused as before (`fromOwnPage` in `http/origin.ts`). The shell's own
code does not use this route; an app in a frame cannot make requests at all.

## 9. Readiness, logs, failures

**Two endpoints.** The build prompt asks every custom service for `GET /healthz` (the process is up) and
`GET /readyz` (it can do its job now: 200 `{"ok":true}`, or 503 `{"ok":false,"missing":[names]}`).

**State.** `serviceState` (`services/services.ts`) puts together: whether the container is running
(`statusService`, from `podman inspect`); the answer of `/readyz` (`serviceReadiness`); the envelope's secret
names with no value in the vault; known providers among its hosts with no key in the vault
(`missingProviderKeys`); and whether its bucket is registered and has its keys. A custom service is `ready`
when it runs, `/readyz` answers ready, and nothing is missing. A catalog service is `ready` when it runs
and nothing is missing. `serviceReport` turns the state into one line: not running, not ready and why,
unknown (an old build with no `/readyz`), or ready.

| When | What the owner gets |
|---|---|
| A build starts, fails, is cancelled | A chat line (`svc.build.start`, `svc.build.failed` with the last error, cut at 160 characters) and an activity line |
| A build needs approval | The approval card, kept until answered |
| After an approval, a start, a settings change, a swapped-in modify | The `serviceReport` line in the chat, and the secrets form when names are missing |
| A launch fails after an approval or a swapped-in modify | A chat line with podman's error, cut at 140 characters |
| `start_service` or a settings change cannot launch | The error is in the action's result only; `restartService` writes no chat line for it |
| The orchestrator starts | One activity line per enabled service: started, or the error |
| A service is running | Activity lines for its outside requests and bucket writes (section 6) |

Every chat line passes through `broadcast` (`server.mjs`), which hands it to `chatNotice`
(`notify/notifications.ts`): when the owner is not watching a page of the OS, it is also sent as a
notification.

**Nothing watches a running service.** No job polls it. podman restarts it up to 3 times; after that it
stays down until something starts it. Its state is measured when asked for: `GET /service/state`, and on
every chat turn, where `servicesForMaster` (`master/turn.ts`) gives the master the state of every enabled
or custom service.

**Logs.** `serviceLogs` reads `podman logs`. No route returns them. For the one service in focus (named in
the last messages, behind the open app's connector, or the only enabled custom one when the talk is about
services) the master is shown the last 20 lines, cut to 1500 characters, and up to 24000 characters of the
stored source (`readServiceSource`), both labelled as data, and both with the service's approved secret
values removed by exact match (`lib/redact.ts`): a service that prints a secret would otherwise put it in
front of the model. During a build the agent gets the probe's last
50 lines.

Routes for a session holder ([routes.md](routes.md)): `POST /service/start`, `POST /service/stop`,
`GET /service/status`, `GET /service/list`, `GET /service/state`. `POST /service/stop` removes the container
and does not close the service's sockets; `stop_service` does both.

## 10. What is enforced and what is not

[security-claims.md](security-claims.md) section 9 is the list of claims, one row each with its basis. Its
headline rows, as that page states them:

| Claim | There |
|---|---|
| A service has no raw internet | Enforced (read). Hole: an existing network of that name that is not internal is accepted |
| It reaches outside only through the OS, to approved hosts | Enforced (read). An approved host includes the names under it; a bucket socket is a second approved way out |
| Services cannot reach each other | Not enforced. Containers on the internal network reach one another by name; the catalog's Redis has no password |
| It gets only the secrets the owner approved, by name | Enforced (read). A service may ask for any vault name; the owner's reading of the card is the gate |
| It does not run before the owner signs its envelope | Partly. With its grants: true. The code runs before, in the probe, and a modify that reaches nothing new replaces the code with no signature |
| Only images from the catalog are run | Partly: the catalog's, or one built by the OS's Dockerfile. A service built before 2026-12-27 runs the image its own Dockerfile made until it is changed |
| A service's resources are bounded | Partly. Memory, CPU and processes; no disk limit, capabilities not dropped, filesystem not read-only |
| Its page cannot call the API | Enforced (section 7 of that page) |

Also not built or not checked, from the sections above:

- The signature names the image by its tag, not by its content: whoever can run `podman` on the machine can put
  another image under that tag.
- The stored source is replaced when a build passes, before the owner answers the approval.
- `/healthz` passes the build check with any status below 500.
- The `subscribe` data list does nothing. Reserved data types are not removed from a service's data lists.
- The data socket has no rate limit and no request size limit of its own.
- Nothing deletes a service, its volume or its images.
- Nothing notifies the owner when a running service stops.
- No container was run to write this page, and the fast test set (`test-all.mjs`) starts none.
  `service-tier-test` covers the manifest parser, the envelope checks, the bucket rules, the source store and
  the validators, and is in the fast set; `service-e2e-test` needs a model and podman.

## 11. Where to look

| File | What is in it |
|---|---|
| `master/tools/services.ts` | The seven service tools: the line the master reads and the validator of each |
| `master/dispatch.ts` | Which handler each tool calls; `stop_service` |
| `master/turn.ts` | `servicesForMaster`: the state, logs and source the master is shown |
| `prompts/master/services.ts`, `prompts/master/rules-a.ts` | The `SERVICES` block and the rules about services |
| `services/services.ts` | `launchApprovedService`, `serviceState`, `serviceReport`, `runServiceBuild`, `envelopeBroadened`, `restartService`, `setServiceConfig`, `startCatalogService`, `resumeAllServices`, and the secret routes' handlers |
| `services/sockets.ts` | The data, net and bucket sockets |
| `runtime/services.mjs` | The `podman` calls: `ensureNetwork`, `buildImage`, `startService`, `stopService`, `statusService`, `serviceLogs`; `SERVICE_CATALOG`; the registry row; the source store |
| `runtime/service-packages.ts` | The Dockerfile of a custom service, the checks on its lock file, the list of packages |
| `runtime/service-bucket.mjs` | The bucket rules behind the bucket socket |
| `build/service-build.mjs` | `buildServiceApp`, `parseEnvelope`, `envelopeProblems`, `serviceReadiness` |
| `prompts/build/service.ts` | What the build agent is told |
| `template/service-template/` | What a new service starts from |
| `approvals/approvals.ts` | `handleApproval`, service branch; `pendingList` |
| `integrations/net.mjs` | The network guard behind the net socket; `injectAuth` |
| `integrations/connectors.ts` | `handleConnectorOp`, `callLocalService`: an app's call to a service |
| `http/routes.ts`, `http/origin.ts` | The `/service/*` and `/secret/*` routes, the `/svc/` proxy, `fromOwnPage` |
| `security/vault.ts`, `security/vault-catalog.mjs` | Reading and writing the vault; which names the owner may set |
| `host-web/js/cards.js` | `serviceApprovalCard`, `secretsCard` |
| `tests/service-tier-test.mjs` | The tests named in section 10 |
| [design/service-tier.md](design/service-tier.md), [design/service-data.md](design/service-data.md) | The design notes. Not a description of the code today |
