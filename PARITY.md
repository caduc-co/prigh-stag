# Sigh parity with Prigh

This checklist began with a comparison of `0fcc6e6` against `../prigh` at `fbef0d78`. README line numbers refer to the reference. Reference module paths below are relative to its `backend/lib/` unless stated otherwise. Port paths are relative to this repo.

Each box tracks acceptance criteria for an area of the port. Evidence describes code inspected, including test fixtures. Run `make test` and `bash browser-tests/run.sh` for the current offline coverage. Keep behaviour in Stag and limit JavaScript to platform bindings.

## Stag migration

The browser target emits JavaScript. Track handwritten application code separately from compiler output, upstream libraries and test harnesses.

- [x] Share JSON handling and attachment validation in `wire/` across the agent, browser, ACP and server. Run the Stag boundary tests with `make test`.
- [x] Use Vision for reactive labels and suggestions. Use stag-web for HTTP, URL encoding, timers and the clipboard.
- [ ] Move the remaining direct DOM operations in `web/index.html` behind Stag library interfaces. Preserve file selection, paste, keyboard navigation, focus, scroll position and accessible transcript controls.
- [ ] Move remaining application decisions in Node bindings into Stag. This includes workspace access checks, job supervision, session storage and service transport. Keep the same filesystem, approval, cancellation and restart tests throughout the port.

## Recently implemented, with remaining checks

- [x] **Memory** (`memory/test.mjs`, `test/context.test.mjs`) — Workspace skills in `agent/skills.stag` cover instructions. For personal notes see `agent/memory.ml` and `agent/note_store.ml`. Save a note, restart, recall it in a fresh chat, forget it and verify it stays absent after restart.
- [x] **ACP history** (`acp/test.mjs`) — `acp/main.stag` has persisted sessions with list and load, text prompts and cancellation. Exercise README 1707–1709 with two sessions. List both, load one with ordered replay, resume without duplicate messages and close it without disturbing the other.
- [x] **Terminal streaming** (`test/terminal-stream.test.mjs`) — `agent/stream.stag` and `test/stream.test.mjs` cover provider deltas and fragmented tool calls. Delay the final SSE event and assert a PTY displays the first token before completion, the answer appears once and a truncated stream leaves history intact.
- [x] **Web per-session model settings** (`test/integration.test.mjs`, `browser-tests/main.stag`) — `agent/main.stag` reads environment defaults. Set different models in two chats, restart `server/main.stag`, reopen both in `web/main.stag` and check the actual model in each mock provider request (reference `frontend/web/lib/settings_view.ml`).

## High-impact gaps

- [ ] **Permissions and file tools** — `agent/main.stag` supports list, search, read and unique replacements with standalone ask mode. Write now creates new files. Atomic multi-edit patches and path rules are available. Browser and ACP approval prompts are implemented (README 3187, `agent/approval_rule.ml`). Reject a web patch and verify unchanged bytes. Allow a scoped edit, restart and verify a different path still prompts. Plan mode must block writes.
- [ ] **Shell and jobs** — `terminal/jobs.stag` implements user commands including job input and EOF. Add agent jobs (`tools/tool_bash.ml`, `tools/tool_jobs.ml`). Have a mock model start a command awaiting input, send a line, read its echo, cancel and verify the child exits and the session receives one completion.
- [ ] **Shared backend and tool hosts** — `server/main.stag` serves local HTTP and `terminal/web_client.stag` uses session endpoints. Add authenticated remote connections, namespaces and host routing (README 123, 273, `host/tool_host.ml`). Join one session from two clients, reconnect mid-turn and verify one final reply. Deny another user access by ID. Read a marker present only on the selected host.
- [ ] **Providers and login** — Faux, OpenAI Chat, Anthropic and DeepSeek paths exist in `agent/main.stag`. Responses is covered by `test/responses.test.mjs`. Add Codex OAuth. Custom chat and Responses profiles are available (`auth/oauth_openai_codex.ml`, `providers/openai_responses.ml`, README 1859). With mock endpoints, refresh an expired login, complete a tool round trip and switch to a custom endpoint without forwarding the first account’s token.
- [ ] **Long runs** — Automatic summaries are available with SIGH_COMPACT_BYTES. Standalone `/compact` is manual (`terminal/main.stag`, `test/compact.test.mjs`). Force masking and automatic compaction with large tool results, restart and verify the next request retains recent turns and valid tool pairs. Per-agent usage checks are available. Enforce a shared budget across child calls (README 2624, `agent/compaction.ml`).
- [x] **Session lifecycle** — Local save, rename, fork, stop, delete and export exist in `server/main.stag` and `export/main.stag`. Temporary sessions are available. Transcript search and pins are covered by the browser suite (`session/session_search.ml`, `session/pinned_messages.ml`, README 1010). Find a body-only match, reopen at a pin after restart and verify a discarded temporary chat stays out of history.
- [ ] **Git review and hosting** — `review/main.stag` runs status, diff and log. Local review comments are available. Worktree creation, forge queries, issue creation and opening pull requests are available. Add pull request review and merge actions (README 1035, 1172, 2884, `forge/`). In a fixture repo comment on a changed line, edit in a separate worktree and verify the original checkout stays clean. Open a mock PR and display its failing CI check.

## Clients and extensions

- [ ] **Terminal UI** — `terminal/main.stag` offers optional line editing and path completion via `--tui`. In a PTY, complete an @path, resize during a reply and cancel without losing the draft (README 1957, 1998, reference `frontend/tui/tmux-test/`).
- [ ] **Web workspace** — Vision renders starter prompts, connection state, settings, approval previews, search status, titles, errors and file previews. Migrate the remaining views and platform bindings. `web/main.stag` polls for previews and renders chat via `web/markdown.stag`. File selection, per-chat drafts and image attachments are implemented. Verify both against a live provider. Run a command in the embedded terminal and reconnect to it (reference `frontend/web/lib/files_view.ml`, `drops.ml`, `terminal_view.ml`).
- [ ] **ACP interaction** — Beyond history and edit permissions, selection and image input are tested. Observe tool updates, deny an editor permission request and verify no edit occurred (README 1710–1720, `acp/acp_tool_call.ml`).
- [ ] **Delegation** — Opt-in read-only children and batch tasks exist (`delegate/main.stag`, `test/extensions.test.mjs`). Fork a background child with prior context, steer it, inspect progress and cancel it while the parent continues (`tools/subagent_fork.ml`, `agent/subagent_inbox.ml`).
- [x] **Skills and MCP** (`test/skillpaths.test.mjs`, `mcp/test.mjs`) — Workspace skill discovery and explicit stdio MCP list/call exist (`agent/skills.stag`, `mcp/main.stag`). Test home, ancestor and project definitions with the same name. Verify nearest wins, manual skills stay hidden from the model and configured HTTP MCP servers can list and invoke tools (JSON transport is implemented) (README 3302–3348).
- [ ] **Desktop and computer use** — `desktop/main.stag` launches Chromium in app mode. Test native sidecar shutdown on quit and use the fake computer backend to verify no action before consent or after revocation (README 1251, 1626, `rpc/desktop_sidecar.ml`, `computer/computer_fake.ml`).
