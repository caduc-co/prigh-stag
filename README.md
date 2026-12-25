# Prigh in Stag

A partial rewrite of Prigh for Linux using [Stag 2](https://github.com/evan-a-w/stag2). Stag targets Node.js for the agent, terminal, ACP, Git review and local HTTP service, and the browser for the web client. Host bindings use JavaScript. No OCaml Prigh installation is needed.

## Build and run

Use Git, GNU Make, Bash, curl and Node.js 24. The edit approval tests use `script` from util-linux. For Nix, enter `nix shell nixpkgs#nodejs_24 nixpkgs#gnumake nixpkgs#curl nixpkgs#util-linux` first.

```sh
git clone --recurse-submodules https://github.com/caduc-co/prigh-stag.git
cd prigh-stag
make
./prigh -faux 'read README.md'
./prigh -faux -web
```

The first build bootstraps the full compiler. For a quicker start, `make SEED=1` uses Stag’s checked-in bootstrap compiler directly. This uses the JS target for both browser and Node bundles. The regular build uses Stag’s dedicated browser target.

Open http://127.0.0.1:7790/ for web chat. Set PORT to change the port. Web sessions are stored in plaintext under `~/.prigh-stag/sessions` (override the parent directory with PRIGH_HOME). Only run on a trusted, single-user machine. Local processes can access the service. Keep it on loopback.

Run `./prigh` for an interactive terminal conversation or pass a prompt for one turn. Standalone terminal history is in memory. With the server running, use `./prigh --sessions` to list chats, `./prigh --session new` to start one, or `./prigh --session ID` to continue it. These commands require curl and use the server’s workspace and provider settings. Use `/quit` in either terminal mode. The standalone prompt also supports `/new`, `/status`, `/diff` and `/log`. The Git views also work as standalone commands, e.g. `./prigh -cwd /path/to/project diff`. Configure an ACP editor to launch the absolute path to `prigh` with argument `acp`.

## Working with sessions

In the browser, filter sessions by title or reopen a chat with its `?session=ID` URL. Fork a session to explore another approach with a separate history. Both chats still use the same files. Stop cancels a running turn and drops its pending message. It cannot undo file changes already made.

| Task | Command |
| --- | --- |
| Rename a shared chat | `/rename Fix parser` |
| Continue on a separate copy | `/fork` |
| Reload the shared transcript | `/refresh` |
| Cancel from another terminal | `./prigh --session ID /stop` |
| Export from the running server | `./prigh export ID markdown > chat.md` or `./prigh export ID json > chat.json` |

In a **standalone** interactive terminal, `/compact` asks the configured provider for a summary with workspace tools disabled. The summary replaces the in-memory conversation on success. A failed request leaves the conversation intact. This command requires a real provider.

Use `/bg COMMAND` to run a Bash command in the workspace, `/jobs` to list jobs, `/output ID` to see recent output and `/kill ID` to stop one. These commands execute with your own account permissions, independently of the model’s access mode. The model cannot invoke them. Jobs belong to the current terminal.

## Providers and tools

Set OPENAI_API_KEY for OpenAI, or PRIGH_PROVIDER=anthropic and ANTHROPIC_API_KEY for Anthropic. PRIGH_PROVIDER selects `openai` or `anthropic`. PRIGH_MODEL overrides the model. OPENAI_BASE_URL and ANTHROPIC_BASE_URL accept API roots including the version segment. Use `-faux` for offline testing. Try `list`, `read README.md`, `search example`, `diff` or `status` in faux mode. Git tools require the workspace to be the root of a repository.

The workspace defaults to the calling directory. Use `-cwd DIR` to select another. Read access can send file contents to the chosen provider. Choose a trusted workspace without secrets. PRIGH_MODE selects `plan` (read-only, default), `chat` (no workspace tools), `ask` (prompt on the controlling terminal before each edit) or `auto-edit` (replace a unique string in an existing file without confirmation). Use `PRIGH_MODE=ask ./prigh` in an interactive standalone terminal. In other clients and one-shot requests, ask mode denies edits. PRIGH_ALLOW_EDIT=1 selects auto-edit when PRIGH_MODE is unset. Except in chat mode, online requests include the workspace’s root AGENTS.md if readable. Only enable edits in a trusted checkout. The file checks do not isolate the agent from concurrent filesystem changes.

## Verification and scope

Run `make test` for offline tests, then `bash browser-tests/run.sh` with Nix for the Chromium smoke test.

This port does not yet reproduce the full Prigh application. Missing areas include the desktop shell, full TUI, OAuth, streaming, model-initiated shell jobs, remote tool hosts, subagents, MCP, multi-user access, saved approval rules, automatic compaction and Git hosting integrations.
