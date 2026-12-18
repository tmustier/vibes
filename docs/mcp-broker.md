# MCP broker

Pi starts every enabled MCP server in `mcp.json` when a session opens, one copy per Pi process, whether or not the
session ever calls it. Background subagents are Pi processes too. On one Mac on 14 December 2026, ten Pi windows
used about 2.8 GB in local MCP servers, and each background worker started about 310 MB of them.

The broker runs local (stdio) servers for every Pi process on the Mac instead:

- **Started on first call.** Tool lists and server instructions come from a cache on disk, so the model sees every
  tool while nothing runs. A server with no cache yet is started once to read its tools, then stopped.
- **Per-session or shared.** By default each Pi process gets its own copy, started on its first call there and
  stopped when that process exits, so a server's state never leaks between sessions. A server marked `shared` is
  one copy for every Pi process with the same launch settings. LinkedIn is shared by default: it already drives one
  browser for all its clients behind its own lock.
- **Stopped when idle.** Shared servers stop after 10 idle minutes (agent default, not requested; the common
  default in fx, pi-mcp-adapter and mcp-ondemand, none of which say why). Per-session servers keep running while
  their Pi process lives, because they may hold state. Set `broker.idleSeconds` per server to change either. The
  broker records the gaps between calls (`vibes mcp-broker status`) so idle times can be chosen from evidence.

Remote (URL) servers such as Notion or Slack start no process on the Mac and stay in `mcp.json`.

Pi's maintainers declined lazy MCP connections in [earendil-works/pi#10253](https://github.com/earendil-works/pi/issues/10253)
because a broken server is only noticed once work has started; `vibes mcp-broker status` and `/mcp` show a server
that failed its last start, with its error.

## Who has it

- **New setups**: `/onboard` runs `vibes mcp-broker on` once the connectors work.
- **Existing setups**: off unless the person turned it on. Each nightly update moves local servers added since to
  the broker (`vibes mcp-broker sync`), only while the feature is on.

## Turn it on

1. `vibes mcp-broker on` turns the `mcp-broker` feature on in `~/.pi/agent/vibes.json` and moves local servers from
   `~/.pi/agent/mcp.json` to `~/.pi/agent/mcp-broker/servers.json`, backing up both files first. It leaves two kinds
   of server in `mcp.json` and says why:
   - servers that need macOS permissions: ui-harness, computer-use, messages, imessage, vibes-computer-use, and any
     whose `env` sets `BH_COMPUTER_USE_COMMAND`;
   - servers whose command, arguments, `cwd` or `env` name a shell variable (`$NAME` or `${NAME}`).

   Name servers to move exactly those, kept-out ones included: `vibes mcp-broker on linkedin colab-mcp`.
2. Restart Pi or `/reload`.

`vibes mcp-broker off` moves them back. `vibes mcp-broker list` shows the brokered servers and their cached tools
without starting anything; `pi mcp list` cannot show them, because shell commands do not load extensions.
`vibes mcp-broker status` shows the running broker, its Pi processes, and each server's memory, calls and starts.

In `servers.json`, each entry has the `mcp.json` shape plus an optional `broker` object:

```json
{ "mcpServers": {
  "linkedin": { "command": "~/.local/bin/linkedin-scraper-mcp", "broker": { "mode": "shared" } },
  "colab-mcp": { "command": "~/.local/bin/colab-mcp", "broker": { "idleSeconds": 900 } }
} }
```

## How it works

- `extensions/mcp-broker.ts` finds or starts the broker and registers each brokered server with
  `pi.registerMcpServer` as a streamable HTTP server at `http://127.0.0.1:<port>/mcp/<name>`. Servers keep their
  names, so tools stay `mcp__<server>__<tool>` and codemode namespaces are unchanged.
- `lib/mcp-broker/server.mjs` is the broker: one detached process per user and broker version
  (`lib/mcp-broker/version.mjs`), so closing a Pi does not take it from the others. It listens on 127.0.0.1 only,
  requires a random token from `broker-<version>.json` (mode 0600), and rejects any other `Host`. Each Pi process
  identifies itself with its pid and a random client id. Every 15 seconds the broker stops the per-session servers
  of Pi processes that have exited, and it exits a minute after its last Pi process and server have gone. These and
  the other timings in `lib/mcp-broker/` are agent defaults, labelled where they are defined.
- `lib/mcp-broker/backend.mjs` runs one server with Pi's own MCP client (`@earendil-works/pi-mcp`), which handles
  both protocol revisions and stops whole process trees. Starts are single-flight. A call to a server that fails to
  start gets the server's own error, and the next call tries again. A call to a server that dies mid-call fails with
  "the tool may have run" and is never retried. Progress and cancellation pass through.
- Each Pi process talks to the broker through a small relay of its own on 127.0.0.1. When the broker has gone
  (crashed, or exited just as the process connected), the relay starts a new one and sends the request again; a
  refused connection means the request never ran. Pi then opens a new MCP session and repeats the call, as it
  does for any server that restarts.
- A new broker version starts beside the old one; the old one leaves when its Pi processes have.

## Limits

- Keep macOS permission servers in `mcp.json`; `vibes mcp-broker on` and `sync` do. Tested on 18 December 2026
  with ui-harness in its default mode, where its helper borrows the terminal's Accessibility and Screen Recording
  access, by calling it through a scratch broker from a terminal that has both:
  - Broker started from that terminal: works, as when called directly.
  - Broker started by launchd with the terminal's full environment: macOS reports neither permission. macOS credits
    access to whatever started the broker, not to the Pi calling it. A broker lives on between sessions, so one
    first started by a background Pi (a nightly job, or a Pi in a tmux server started outside a terminal) would
    break every later session's calls.
  - Broker started from that terminal with launchd's sparse environment: ui-harness refuses desktop actions ("needs
    the screen lease") even after taking the lease. Servers that read the environment break this way too.

  The startup check (`vibes check`, also run by the nightly update) starts Pi without the user's terminal, so the
  broker extension does nothing there, and a broker is always started by an interactive Pi.
- Resources and prompts are not passed through, only tools. Pi's resource tools do not reach brokered servers.
- Servers that ask for roots get none; Pi does not support elicitation or sampling, so nothing else changes.
- A local server gets the environment of the Pi that started the broker. One that reads a shell variable without
  naming it in its settings (an SDK reading `AWS_PROFILE`, say) can see a stale or different value, and the check
  above cannot see that.

