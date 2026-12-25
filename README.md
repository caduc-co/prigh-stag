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

Run `./prigh` for an interactive terminal conversation or pass a prompt for one turn. Use `./prigh --tui` for line editing, command history and Tab completion of slash commands and workspace `@paths`. Standalone terminal history is in memory. With the server running, use `./prigh --sessions` to list chats, `./prigh --session new` to start one, or `./prigh --session ID` to continue it. These commands require curl and use the server’s workspace and provider settings. Use `/quit` in either terminal mode. The standalone prompt also supports `/new`, `/status`, `/diff` and `/log`. The Git views also work as standalone commands, e.g. `./prigh -cwd /path/to/project diff`. Configure an ACP editor to launch the absolute path to `prigh` with argument `acp`.

## Working with sessions

Switching chats keeps up to ten unsent drafts and their attachments in the current tab. Reloading the page clears them.

In the browser, filter sessions by title or reopen a chat with its `?session=ID` URL. Fork a session to explore another approach with a separate history. Both chats still use the same files. Stop cancels a running turn and drops its pending message. It cannot undo file changes already made.

| Task | Command |
| --- | --- |
| Rename a shared chat | `/rename Fix parser` |
| Continue on a separate copy | `/fork` |
| Reload the shared transcript | `/refresh` |
| Cancel from another terminal | `./prigh --session ID /stop` |
| Export from the running server | `./prigh export ID markdown > chat.md` or `./prigh export ID json > chat.json` |

In a **standalone** interactive terminal, `/compact` asks the configured provider for a summary with workspace tools disabled. The summary replaces the in-memory conversation on success. A failed request leaves the conversation intact. This command requires a real provider.

Use `/bg COMMAND` to run a Bash command in the workspace, `/jobs` to list jobs, `/output ID` to see recent output and `/kill ID` to stop one. These commands execute with your own account permissions, independently of the model’s access mode. The model cannot invoke them. Jobs belong to the current terminal. For an interactive command use `/bg -i COMMAND`, then `/input ID TEXT` to send a line and `/eof ID` to close input.

ACP editors can use `session/load` to replay saved history, `session/resume` to continue without replay, and `session/close` to cancel a pending prompt and release the session while keeping its saved transcript.

## Providers and tools

Set OPENAI_API_KEY for OpenAI, or PRIGH_PROVIDER=anthropic and ANTHROPIC_API_KEY for Anthropic. PRIGH_PROVIDER selects `openai`, `responses` (OpenAI Responses), `anthropic` or `deepseek` (DEEPSEEK_API_KEY and optional DEEPSEEK_BASE_URL). PRIGH_MODEL overrides the model. OPENAI_BASE_URL and ANTHROPIC_BASE_URL accept API roots including the version segment. Use `-faux` for offline testing. Try `list`, `read README.md`, `search example`, `diff` or `status` in faux mode. Git tools require the workspace to be the root of a repository.

The workspace defaults to the calling directory. Use `-cwd DIR` to select another. Read access can send file contents to the chosen provider. Choose a trusted workspace without secrets. PRIGH_MODE selects `plan` (read-only, default), `chat` (no workspace tools), `ask` (prompt on the controlling terminal before each edit) or `auto-edit` (create a file or replace a unique string without confirmation). Use `PRIGH_MODE=ask ./prigh` in an interactive standalone terminal. In web and ACP, ask mode requests permission from the connected client. Review each preview before allowing it. A missing response, stale identifier or changed file prevents the edit. Any client with access to the local web service can answer a pending request. One-shot requests cannot approve edits. PRIGH_ALLOW_EDIT=1 selects auto-edit when PRIGH_MODE is unset. Except in chat mode, online requests include the workspace’s root AGENTS.md if readable. Only enable edits in a trusted checkout. The file checks do not isolate the agent from concurrent filesystem changes.

For a custom OpenAI-compatible endpoint, set PRIGH_PROVIDERS to an absolute path to trusted JSON, PRIGH_PROVIDER to its name, and PRIGH_MODEL to the model identifier. For example, this profile uses MY_PROXY_API_KEY if set.

```json
{"providers":{"my-proxy":{"base_url":"http://127.0.0.1:11434/v1","api":"chat","headers":{"X-Team":"docs"}}}}
```

Custom profiles accept `chat` or `responses`, with HTTPS or loopback HTTP. Choose a lowercase name containing letters, digits and hyphens. Keep the configuration outside the workspace.

## Live replies and desktop

Web and interactive terminal sessions display partial text as it arrives for OpenAI Chat and Anthropic streams. Use PRIGH_STREAM=0 to request complete replies. Responses uses a non-streaming request. The browser polls the loopback service during generation. Only finished replies enter saved history.

Run `./prigh desktop` with Chromium on PATH or set PRIGH_BROWSER to a Chromium executable. It starts a loopback service on a free port and opens an app window with a temporary browser profile. Regular conversations persist in the same location as web sessions. A temporary chat stays in server memory until the service exits and skips memory notes.

## Files and images

Use the browser’s file picker to include selected lines of a workspace text file. Web servers in chat-only mode disable workspace browsing. Check the text before sending it to a provider.

For a terminal prompt, run `./prigh --image screenshot.png "Explain this error"`. Relative paths are resolved from the workspace. Each message can include up to three PNG or JPEG images with a combined size of 3 MiB. Browser sessions and ACP history can retain copies, and JSON exports contain the full attachment data. OpenAI Chat, Responses and Anthropic receive native image blocks. DeepSeek receives a text notice that images were omitted.

## Skills, notes and context

Use `/skills` or `/skill:NAME arguments` in a workspace-enabled online conversation. The loader checks `.prigh/skills`, `.claude/skills` and `.agents/skills` in that order under the working directory. It supports single-line frontmatter values for name, description and disable-model-invocation. Set PRIGH_INHERIT_SKILLS=1 to include manual skills from parent directories and HOME. Workspace definitions win, followed by the nearest ancestor, then HOME. Discovery is bounded to 128 directories and four levels below each skills root.

```sh
./prigh memory set style 'Use Australian English'
./prigh memory list
./prigh memory on
./prigh memory off
./prigh memory forget style
```

Memory starts disabled. When enabled, saved notes under PRIGH_HOME travel to the selected provider with online prompts, including across workspaces. Set PRIGH_MEMORY=0 to suppress them for one launch. Delegated tasks skip notes.

Set PRIGH_COMPACT_BYTES to a positive byte threshold for automatic context summaries. Above that threshold, a separate tool-free provider call summarises older messages when at least seven are available. The five most recent messages and system context are retained. The full transcript remains available, so later turns may summarise it again and incur additional charges.

## Delegation and MCP

```sh
printf '%s\\n' '{"tasks":["Check the tests","Review the README"]}' | ./prigh delegate
./prigh mcp list
printf '%s\\n' '{"query":"example"}' | ./prigh mcp call local search
```

The delegate command runs up to six read-only tasks concurrently and returns replies in input order. Set PRIGH_DELEGATE=1 to let the model request individual read-only subagents. Each starts with a new conversation and cannot delegate again. Provider usage is billed separately for each task.

Set PRIGH_MCP_CONFIG to the absolute path of a trusted JSON file containing `{"mcpServers":{"local":{"command":"/absolute/path/to/server","args":[],"env":{}}}}`. Each command starts a fresh stdio server. It receives PATH and explicitly configured environment variables. Model calls require both PRIGH_ALLOW_MCP=1 and PRIGH_MODE=auto-edit. MCP servers can run arbitrary programs with your account permissions.

## Review, approvals and long runs

- Run `./prigh trees list` or `./prigh trees create BRANCH`. Creation prints a new checkout path under `$PRIGH_HOME/worktrees`. A new branch starts at HEAD. Existing local branches keep their history.
- Run `./prigh forge issues OWNER/REPO`, `./prigh forge pulls OWNER/REPO 42` or `./prigh forge runs OWNER/REPO` for read-only JSON. GitHub is the default. For Forgejo set PRIGH_FORGE_KIND=forgejo and PRIGH_FORGE_URL to the trusted instance URL. PRIGH_FORGE_TOKEN is optional. List commands return one page.
- With PRIGH_FORGE_TOKEN set, `./prigh forge create-issue OWNER/REPO TITLE BODY` and `./prigh forge create-pull OWNER/REPO HEAD BASE TITLE BODY` publish immediately. Quote arguments containing spaces.
- Set PRIGH_MASK_BYTES to a positive byte threshold to omit larger tool results from earlier rounds in the same turn. The latest round stays visible to the model.
- Set PRIGH_USAGE=1 for cumulative token counts on agent stderr. PRIGH_TOKEN_BUDGET sets a per-agent limit on reported input and output tokens. The current request can exceed it. The agent checks before starting a tool round or another request. Each delegated agent and goal continuation has its own limit. Both settings disable streaming. A budget also disables automatic summarisation.
- Search the transcript in the browser, pin important messages and jump back to them. Forked conversations inherit pins.
- Use `./prigh comment PATH LINE "review text"`, `./prigh comments` and `./prigh resolve ID` to track local review comments. Comments follow the repository and branch and show when the file changes.
- In a standalone terminal, `/goal TEXT` runs until the model calls goal_complete or reaches the limit of 20 automatic continuations. Use `/goal` to inspect it and `/goal resume` to restart a stopped goal. Each continuation can incur provider charges. Use `/remind stop 2 TEXT` or `/remind every 3 TEXT` for repeated instructions. These settings are in memory.
- Set PRIGH_RULES to an absolute JSON file outside the workspace. For example, `{"deny":["private/**"],"ask":["src/**"],"allow":["docs/**"]}` applies to workspace edits, patches and file creation. Deny takes priority over ask, and allow never grants access beyond the selected mode. These rules do not constrain shell commands or MCP servers.
- To let the model propose foreground commands, start `PRIGH_SHELL=1 PRIGH_MODE=ask ./prigh` in an interactive terminal. Each command requires confirmation and runs with your account permissions for up to 60 seconds. Output goes to the provider. This requires GNU timeout.
- HTTP MCP servers can use a URL and headers instead of a command. Use HTTPS for remote services. Plain HTTP is restricted to loopback.

## Verification and scope

Run `make test` for offline tests, then `bash browser-tests/run.sh` with Nix for the Chromium smoke test.

This port does not yet reproduce the full Prigh application. See [the parity checklist](PARITY.md) for remaining work, including full TUI behaviour, OAuth, model-initiated shell jobs, remote tool hosts, multi-user access, additional Git hosting actions and desktop computer use.
