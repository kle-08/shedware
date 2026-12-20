# Security

Shedware lets a model write and run code on the machine it is installed on. What the project claims about
that is in [`docs/security-claims.md`](docs/security-claims.md): one row per claim, each marked enforced,
partly enforced with a stated hole, or not enforced. That page is the reference for everything below.

## If you run it

Read the claims page first, the "not enforced" rows above all. Do not expose the ports (8787 for the shell,
8790 for the orchestrator) to the internet; reach them over a private network. Until the first device is
paired the API is open to whoever reaches the port, so open the shell yourself before anything else can. Do
not run it as root, and do not set `PAI_AUTH=off` on an install you use.

## What counts as a vulnerability

The project means to hold against three attackers, named under "Who this protects against" on the claims
page: a model that writes an app and is steered by text it was shown; an app or a service the owner
installed; a web page the owner opens in the same browser.

A vulnerability is either of:

- a way for one of those three to get past a row marked enforced (or, for a partly enforced row, past it by
  a route other than the hole the row already states);
- a row marked enforced that is not.

Not a vulnerability, because the page says the project does not protect against it:

- software that already runs under the owner's account;
- whoever reaches the port before the first device is paired;
- anything that depends on `PAI_AUTH=off`;
- a row already marked "not enforced", or the stated hole of a partly enforced row. A report that one of
  these is not enforced tells me what the page already says. It is welcome as a discussion or as a pull
  request that makes the row enforced, in public.

## Reporting

Use GitHub's private vulnerability reporting on this repository: the Security tab, "Report a
vulnerability". Do not open a public issue or pull request for a hole that is not fixed.

A useful report names the row of the claims page it is about, the attacker (which of the three), and the
steps or code that show it, against a commit of `main`.

## What to expect

One maintainer, no bounty, best effort. I do not promise a response time.

A fix lands with a test that fails without it and with an update to `docs/security-claims.md` in the same
commit. If you want credit, the commit message names you; say so in the report.

## Supported versions

Only the current `main`. There are no releases yet.
