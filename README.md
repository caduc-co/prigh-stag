# Prigh in Stag

A partial rewrite of Prigh for Linux using [Stag 2](https://github.com/evan-a-w/stag2). Stag targets Node.js for the agent, terminal, ACP, Git review and local HTTP service, and the browser for the web client. Host bindings use JavaScript. No OCaml Prigh installation is needed.

## Build and run

Use Git, GNU Make and Node.js 24. For Nix, enter `nix shell nixpkgs#nodejs_24 nixpkgs#gnumake` first.

```sh
git clone --recurse-submodules https://github.com/caduc-co/prigh-stag.git
cd prigh-stag
make
./prigh -faux 'read README.md'
./prigh -faux -web
```

Open http://127.0.0.1:7790/ for web chat. Set PORT to change the port. Web sessions are stored in plaintext under `~/.prigh-stag/sessions` (override the parent directory with PRIGH_HOME). Only run on a trusted, single-user machine. Local processes can access the service. Keep it on loopback.

Run `./prigh` for an interactive terminal conversation or pass a prompt for one turn. Standalone terminal history is in memory. With the server running, use `./prigh --sessions` to list chats, `./prigh --session new` to start one, or `./prigh --session ID` to continue it. These commands require curl and use the server’s workspace and provider settings. Use `/new`, `/quit`, `/status`, `/diff` or `/log`. The Git views also work as standalone commands, e.g. `./prigh -cwd /path/to/project diff`. Configure an ACP editor to launch the absolute path to `prigh` with argument `acp`.

## Providers and tools

Set OPENAI_API_KEY for OpenAI, or PRIGH_PROVIDER=anthropic and ANTHROPIC_API_KEY for Anthropic. PRIGH_PROVIDER selects `openai` or `anthropic`. PRIGH_MODEL overrides the model. OPENAI_BASE_URL and ANTHROPIC_BASE_URL accept API roots including the version segment. Use `-faux` for offline testing. Try `list`, `read README.md` or `search example` in faux mode.

The workspace defaults to the calling directory. Use `-cwd DIR` to select another. Workspace tools rely on Linux /proc. Read access can send file contents to the chosen provider. Choose a trusted workspace without secrets. Editing is opt-in via PRIGH_ALLOW_EDIT=1 and can replace a unique string in an existing file without further confirmation.

## Verification and scope

Run `make test` for offline tests, then `bash browser-tests/run.sh` with Nix for the Chromium smoke test.

This port does not yet reproduce the full Prigh application. Missing areas include the desktop shell, full TUI, OAuth, streaming, shell jobs, remote tool hosts, subagents, MCP, multi-user access, approval rules, compaction and Git hosting integrations.
