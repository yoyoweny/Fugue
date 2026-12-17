**English** | [简体中文](./AUDIT-v0.4.1.zh-CN.md)

# Fugue v0.4.1 project audit

**Review date** 2026-12-16 · **Branch** `main` · **Commit** [`2c4b27d`](https://github.com/yoyoweny/Fugue/commit/2c4b27d7174a7fe27f14e762a23237b1bdf9d677)

This report describes the reviewed snapshot. Source links use repository-relative paths and line numbers from that commit. Findings and proposed release gates reflect the state at the time of review.

[Summary](#summary) · [Evidence](#evidence) · [Architecture and UX](#architecture) · [P0](#p0) · [P1](#p1) · [P2](#p2) · [P3](#p3) · [Contracts and recovery](#contracts) · [Roadmap](#roadmap) · [Limits and cleanup](#limits)

<a id="summary"></a>

## Executive summary

**Pause wider distribution until the data and credential risks are addressed.** Fugue has a capable native agent runtime, a clear first-run experience and a working local daemon. Its current maturity is closer to a feature-complete beta. In isolated tests, deleting an agent removed uncommitted work, saving credentials without the vault key overwrote the encrypted store, and reopening a legacy database lost an assistant reply. All 297 existing tests passed.

| Priority | Groups | Recommended decision |
|---|---:|---|
| P0 · Blocker | 5 | Protect existing work, history, credentials and project boundaries in the next patch |
| P1 · Major | 15 | Resolve before another major feature cycle, starting with task control |
| P2 · Important | 7 | Schedule across the next two iterations |
| P3 · Documentation | 1 | Align published claims with verified capabilities |
| **Total** | **28** | Track by the finding IDs below |

**Immediate precautions for v0.4.1 users**

- Before deleting an agent or project, preserve untracked files and uncommitted changes outside its worktree and retain a separate reference to unmerged commits.
- If saved credentials unexpectedly disappear, unlock the system keychain and retry before saving anything. Prefer explicit provider-specific credentials.
- Back up older session databases before first opening them in this version. Keep projects with incompatible confidentiality requirements in separate environments until sharing is explicitly scoped.
- Verify the target project before sending work and check running workers after using Stop All.

### Engineering assessment

The overall assessment of **approximately 6.9/10** is a judgment of readiness, implementation quality and recovery behavior. The scores are indicative and carry no certification.

| Dimension | /10 | Main observation |
|---|---:|---|
| Product positioning | 8.8 | Strong potential in transparent, collaborative development workflows |
| Architecture | 8.1 | Sound layers, several overloaded modules |
| Agent runtime | 7.8 | Capable native kernel with incomplete failure handling |
| User experience | 6.8 | Good primary flow, weak safeguards for consequential actions |
| UI design and consistency | 7.5 | Cohesive presentation, narrow-window conflicts |
| Multi-agent collaboration | 6.3 | Rich functionality, gaps in isolation and cancellation |
| Data security and privacy | 4.5 | Credential, history and cross-project exposure risks |
| Persistence and recovery | 5.8 | Normal restoration works, migrations and failures need attention |
| Maintainability | 6.4 | Strong TypeScript foundation, concentrated responsibilities |
| Performance and resources | 6.6 | Long-session costs still scale with history |
| Automated testing | 7.4 | Useful integration coverage, gaps in UI and adverse timing |
| Builds and delivery | 7.2 | Working release process, dependency and update risks |

<a id="evidence"></a>

## Scope and evidence

The repository contained 220 tracked files and approximately 121,400 lines across the main source and test file types. Review covered the Electron shell, preload, browser and terminal, React workbench, CLI, daemon, RPC and SSE, kernel, context management, model adapters, tools, permissions, SQLite, worktrees, Swarm, peer sessions, knowledge ingestion, bridges, tracing, evaluations and release workflows.

The isolated Linux copy matched the local hashes of 201 files including the application sources, lockfile and relevant build configuration. The remaining 19 tracked files included documentation, repository metadata and installer resources. The build used Node.js 22.23.5 and pnpm 10.34.10 with an offline frozen lockfile.

| Check | Result |
|---|---|
| Dependency installation, `pnpm build` and `pnpm typecheck` | Passed |
| Electron main, preload and `pnpm --filter @fugue/desktop bundle:daemon` | Passed |
| `pnpm test` | 22/22 files, 297/297 tests, 29.09 seconds |
| Live E2E regression suite | 31 tests included above, with a mock upstream |
| [GitHub CI](https://github.com/yoyoweny/Fugue/actions/runs/49742505251) | Passed, including hygiene checks |
| [Release workflow](https://github.com/yoyoweny/Fugue/actions/runs/49742511730) | macOS Apple Silicon signing, notarization, bundled dependency smoke checks and publication succeeded |

**Evidence labels.** Reproduced findings describe observed behavior with temporary repositories, databases, controlled delays, synthetic events or mock services as specified. Source findings describe reachable implementation paths and potential impact. Measurements are local to the stated environment. No user project data or real provider credentials were needed for the fixtures.

| Additional exercise | Observation |
|---|---|
| Blank profile → configure provider → fetch and enable model → chat → reload | Completed and restored the reply |
| Switch a dirty worktree to shared mode | Correctly blocked |
| Delete the same kind of workspace through agent or project deletion | Removed local work and the branch |
| Missing vault key, legacy database restart, CLI credential selection | Overwrite, missing reply and unintended fallback reproduced |
| Delayed worker creation, event-stream gap, repeated call IDs | Post-stop dispatch, missed completion and hidden interactions |
| Fork after a tool call, rewind followed by initialization failure | Missing final answer and missing retry prompt after restart |
| Settings keyboard focus and minimum window | Background submission and collapsed title |
| Unexpected response, stalled body and failed artifact persistence | False completion, ineffective cancellation and unreadable references |

<a id="architecture"></a>

## Architecture and user experience

### Primary flow

A new user sees guidance to connect a model. The browser exercise configured a loopback model endpoint, fetched and enabled a model, opened a chat, received a streamed reply through the bundled daemon and restored it after reload. The test used the production renderer with a simulated Electron handshake.

```text
Layer 1    Electron, React, CLI, browser, terminal
               │  IPC / RPC / SSE
Layer 2    Gateway, projects, agents, SessionHost, Swarm, worktrees, SQLite
               │  Runtime contracts
Layer 3    Kernel, context, providers, tools, knowledge, bridges, trace
               │
           Models and external runtimes

           Evals runs separately from the execution path.
```

Retain the three-layer architecture. The separate daemon supports longer tasks, provider adapters localize protocol differences and the native kernel makes tool execution observable. SQLite, file leases and worktrees fit local development. The Harness Inspector can help users connect tool execution to context usage and cost.

The biggest architectural weakness is overlapping ownership. Runtime status exists in the kernel, host, Swarm and UI. Streamed text, persisted messages, event history and merged bubbles represent the same conversation differently. Approvals, project selection and model identity also span multiple stores. The [contracts](#contracts) below identify where an authoritative record and reconciliation are needed.

### Interface assessment

At 1440 × 900, light and dark surfaces, task hierarchy and approval controls were generally coherent. The current implementation also provides per-agent main drafts, steerable active runs and a global subscription that survives project switches. The focus and small-window failures below remain significant.

| Dimension | /4 | Evidence |
|---|---:|---|
| Accessibility | 2 | Focus styles and labels exist, covered controls remain active |
| Frontend performance | 2 | Some memoization, large bundle and full history traversal |
| Theming | 3 | Consistent light and dark surfaces |
| Responsive layout | 2 | Visible collisions at the declared minimum size |
| Implementation consistency | 3 | Recognizable design language, inconsistent action safeguards |
| **Total** | **12/20** | **Usable, with significant improvements needed** |

This assessment used selected rendered states and source inspection. A full WCAG conformance assessment remains outstanding.

<a id="p0"></a>

## P0 · Release blockers

<a id="p0-01"></a>

### P0-01 Deleting an agent or project can erase worktree files

**Reproduced with Git and the real loopback gateway.** Each temporary worktree held an unmerged commit, a dirty tracked file and an untracked file. Switching to shared mode was blocked. In separate tests, both deletion methods returned success and removed the worktree and its branch. The primary checkout survived. Git may have no copy of the untracked work.

[Project deletion](../packages/orchestrator/src/gateway.ts#L919) and [agent deletion](../packages/orchestrator/src/gateway.ts#L1191) request [forced removal](../packages/orchestrator/src/worktree-manager.ts#L667) and tolerate cleanup errors. The [sidebar confirmation](../apps/desktop/src/components/Sidebar.tsx#L393) does not expose that scope.

**Acceptance.** Reuse the [mode-switch safety check](../packages/orchestrator/src/gateway.ts#L1103). Keep dirty, untracked, unmerged or uninspectable work by default. Show affected files and commits, separate discard from chat deletion, and keep references recoverable after partial cleanup.

<a id="p0-02"></a>

### P0-02 Saving while the vault is locked can overwrite encrypted credentials

**Reproduced with fake keys.** After saving A in an encrypted v2 vault, reopening without the master key and saving B wrote B in plaintext. Restoring the original key no longer recovered A. The [keychain integration](../apps/desktop/electron/keychain.ts#L23) can return no key. [Loading](../packages/orchestrator/src/provider-vault.ts#L405) then returns empty data, while [serialization](../packages/orchestrator/src/provider-vault.ts#L482) and [saving](../packages/orchestrator/src/provider-vault.ts#L1123) remain available.

**Acceptance.** Distinguish ready, uninitialized, locked and corrupt states. Only initialize with a usable key. Block writes while locked or corrupt, preserve the original bytes, offer unlock or recovery and verify A after a rejected save. Extend the [open-only regression](../packages/orchestrator/src/orchestrator.test.ts#L2166).

<a id="p0-03"></a>

### P0-03 CLI credential selection crosses provider boundaries

**Reproduced at key selection only.** With only a fake `OPENAI_API_KEY`, DeepSeek, Anthropic and Gemini dialects all selected it. No outbound request was made. [Candidate selection](../packages/cli/src/live-runtime.ts#L67) feeds [adapter creation](../packages/cli/src/live-runtime.ts#L210), and a [test](../packages/cli/src/cli.test.ts#L121) expects fallback.

**Acceptance.** Bind credentials to provider account, endpoint and permitted protocol. Require explicit selection for compatible custom endpoints. Missing credentials must yield a configuration error before any request.

<a id="p0-04"></a>

### P0-04 Peer tools conflict with project isolation

**Source and existing tests.** Native sessions mount [peer tools](../packages/orchestrator/src/session-host.ts#L3372). They can [enumerate projects and previews](../packages/orchestrator/src/peer-tools.ts#L158), [read history](../packages/orchestrator/src/peer-tools.ts#L244) and [message or wake peers](../packages/orchestrator/src/peer-tools.ts#L339) under [automatic permission](../packages/tools/src/permission-policy.ts#L964). [Tests](../packages/orchestrator/src/orchestrator.test.ts#L2883) permit cross-project and standalone communication. This conflicts with the [isolation promise](../README.md#L15) at the conversation layer. Filesystem isolation was not shown to fail.

**Acceptance.** Default visibility to the current project and authorized collaboration group. Require distinct, revocable grants for listing, previews, reading, messaging and waking outside it, including standalone chats. Test two projects and a standalone session before, during and after a grant.

<a id="p0-05"></a>

### P0-05 Startup cleanup can erase legacy assistant replies

**Reproduced with SQLite.** Project A had a question and one legacy answer delta. Project B held 1,000 deltas. At 1,001 globally, [startup](../packages/orchestrator/src/store.ts#L633) deleted all deltas. After reopening, A retained only the question. This affects [legacy reconstruction](../packages/orchestrator/src/store.ts#L2377) where canonical messages are absent.

**Acceptance.** Back up first. Reconstruct each legacy run, verify content and order, persist migration status transactionally and remove only verified redundant data. Test 1,000 and 1,001 deltas across projects and two consecutive restarts.

<a id="p1"></a>

## P1 · Major findings

<a id="p1-06"></a>

### P1-06 Enter can submit a covered draft from Settings

**Reproduced in the browser with the bundled daemon.** After a successful chat and reload, typing a draft, opening Settings with `Ctrl+,` and pressing Enter caused a second request to the mock model while Settings remained visible. The [settings region](../apps/desktop/src/components/SettingsDialog.tsx#L269) leaves the [underlying app](../apps/desktop/src/App.tsx#L295) and [composer shortcut](../apps/desktop/src/components/ChatStage.tsx#L1833) active.

**Acceptance.** Move focus into Settings, keep Tab within it, make the background inert and restore focus on Escape. Enter must cause zero chat submissions.

<a id="p1-07"></a>

### P1-07 First submission can target the wrong project

**Controlled timing test.** During a delayed Git check for A, selecting B caused the instrumented create and send functions to receive A’s text for B. No user repository was changed. See [draft state](../apps/desktop/src/state/workbench-store.ts#L4991) and [submission](../apps/desktop/src/state/workbench-store.ts#L5127).

**Acceptance.** Capture project, branch, model, permissions and prompt at submission. Send to the returned agent ID or cancel and preserve the draft when the selection changes.

<a id="p1-08"></a>

### P1-08 A conversation fork can omit the selected answer

**Reproduced with the kernel, workbench store, SQLite and a mock provider.** After reasoning, a tool call and a final answer, a fork at the visible final bubble omitted that answer. [Bubble merging](../apps/desktop/src/state/workbench-store.ts#L7605) retains an earlier turn ID that [forking](../packages/orchestrator/src/session-host.ts#L1630) interprets as the cutoff. [Forks also default to shared mode](../packages/orchestrator/src/session-host.ts#L1716).

**Acceptance.** Supply a canonical server-side cutoff. Forking before and after reload must retain identical answers and complete tool pairs. Preserve isolation or explain and confirm any workspace change.

<a id="p1-09"></a>

### P1-09 Rewind can overwrite drafts and hide failed retries

**Reproduced.** A browser rewind replaced an unsent draft. After rewinding to the first prompt, a simulated model initialization failure left the new question and failure in events but an empty history on restart. The [UI](../apps/desktop/src/components/ChatStage.tsx#L1181), [draft replacement](../apps/desktop/src/state/workbench-store.ts#L5356), [queue clearing](../packages/orchestrator/src/session-host.ts#L1495) and [history fallback](../packages/orchestrator/src/store.ts#L2308) lack a common recovery boundary. Existing file changes remain.

**Acceptance.** Validate before stopping work. Show affected messages and queued tasks, clarify file behavior, offer a fork or cancellation and save the draft. Restore failed prompts after the latest rewind without resurrecting earlier content.

<a id="p1-10"></a>

### P1-10 Reopening a terminal may terminate its shell

**Source.** [Drawer remounting](../apps/desktop/src/App.tsx#L1309) can [spawn a session again](../apps/desktop/src/components/TerminalPane.tsx#L245). The [PTY host](../apps/desktop/electron/pty-host.ts#L132) kills a session with the same ID first. Long builds or servers could stop.

**Acceptance.** Separate attachment from process creation. Preserve the process and scrollback across collapse, chat changes and language changes. Terminate only on explicit close or application shutdown.

<a id="p1-11"></a>

### P1-11 Reused tool IDs hide approvals and questions

**Reproduced with synthetic events in the actual store.** Two agents using `gemini_call_0` yielded one pending approval. A second question reusing an answered ID yielded zero pending questions. [Gemini fallback IDs](../packages/providers/src/gemini-adapter.ts#L709) can repeat across rounds. The [approval](../apps/desktop/src/state/workbench-store.ts#L7086) and [choice](../apps/desktop/src/state/workbench-store.ts#L7387) paths can conflate them.

**Acceptance.** Scope internal IDs by project, agent, run, turn and call. Preserve vendor IDs for protocol use. Concurrent and repeated interactions must stay independently answerable after reconnect.

<a id="p1-12"></a>

### P1-12 Stop All can permit a new worker assignment

**Controlled concurrency test.** With worktree creation paused, [Stop All](../packages/orchestrator/src/swarm-engine.ts#L386) returned `stopped`. Resuming [worker creation](../packages/orchestrator/src/swarm-engine.ts#L1132) delivered one assignment to a new worker outside the aborted set. A separate source path falls back to shared execution if isolated provisioning fails.

**Acceptance.** Close admission on cancellation, check the session generation after asynchronous boundaries and clean up unfinished provisioning. Repeated stops must leave no late assignments or members. Require consent before switching to shared execution.

<a id="p1-13"></a>

### P1-13 Global SSE reconnect misses durable events

**Reproduced with the real client and gateway.** After `run.started`, the client disconnected. A finish was persisted during the gap. Reconnecting with the last cursor delivered only the next start. [The global client](../apps/desktop/src/services/daemon-client.ts#L665) omits per-project cursors and [the gateway](../packages/orchestrator/src/gateway.ts#L3402) skips backlog replay. [UI status updates](../apps/desktop/src/state/workbench-store.ts#L7971) alone cannot restore pending approvals or missed text.

**Acceptance.** Replay by project cursor with deduplication and reconcile authoritative run, text and approval snapshots before reporting recovery.

<a id="p1-14"></a>

### P1-14 Truncated model responses can appear successful

**Reproduced with mock responses.** An HTTP 200 HTML page and a single text frame followed by early EOF both produced `done / end_turn` in the [OpenAI-compatible adapter](../packages/providers/src/openai-compat-adapter.ts#L660). The [kernel](../packages/core/src/kernel.ts#L1841) also needs reliable tool completion evidence.

**Acceptance.** Check protocol completion and distinguish completed, interrupted, invalid, rate-limited, cancelled and failed outcomes. Keep partial text with retry controls. No unconfirmed tool call may execute.

<a id="p1-15"></a>

### P1-15 Fetch cancellation can stop working after headers

**Reproduced with a blocked response body.** With a 50 ms timeout and cancellation at 15 ms, the request remained pending past 180 ms. Releasing the body manually produced success. [Request cleanup](../packages/tools/src/general-tools.ts#L591) occurs too early for [body reading](../packages/tools/src/general-tools.ts#L624).

**Acceptance.** Keep abort propagation and timeouts active through body consumption, parsing and resource release. Test timeout and cancellation independently after headers.

<a id="p1-16"></a>

### P1-16 Model identity and trust can carry across endpoints

**Source.** [Configuration](../packages/orchestrator/src/runtime-config.ts#L859) and [registry entries](../packages/providers/src/model-registry.ts#L652) use model IDs. [Manual setup](../apps/desktop/src/components/settings/ProvidersSettingsPanel.tsx#L447) may inherit trust from a same-named entry. Switching trust domains recalculates [retrieval permission](../packages/orchestrator/src/session-host.ts#L2623), yet [existing messages](../packages/orchestrator/src/session-host.ts#L2738) may still include [tool output](../packages/providers/src/openai-compat-adapter.ts#L212). No actual disclosure was observed.

**Acceptance.** Key models by account, endpoint and name. Recheck historical text, summaries, recalled content and tool results before each outbound request. Test a high-to-low trust switch within one conversation.

<a id="p1-17"></a>

### P1-17 Codex bridge capabilities can differ from UI policy

**Source.** The [bridge defaults](../packages/bridges/src/codex-bridge.ts#L88) and [command construction](../packages/bridges/src/codex-bridge.ts#L541) use workspace write access, approval policy `never` and ephemeral execution. [Dispatch](../packages/orchestrator/src/session-host.ts#L3052) passes the current prompt and selected runtime parameters. UI approval modes and history continuity may therefore differ from actual behavior.

**Acceptance.** Declare runtime capabilities for history, approvals, cancellation, usage, tool visibility and model switching. Map each supported mode explicitly and disable unsupported promises. Verify with a real CLI.

<a id="p1-18"></a>

### P1-18 Desktop revisions can leave two active knowledge versions

**Source.** [Timestamp-based lineage IDs](../apps/desktop/src/components/KnowledgeManagerView.tsx#L159) and [today’s UTC date](../apps/desktop/src/components/KnowledgeManagerView.tsx#L610) are assigned during import. The [knowledge store](../packages/knowledge/src/store.ts#L1149) supersedes only documents in the same lineage. A revised policy can coexist with its predecessor.

**Acceptance.** Offer new document and revision flows, stable lineage selection, effective dates and digest-based retry deduplication. Import v1, revise to v2 and retry v2 through the UI. Only v2 should be current and historical queries should still find v1.

<a id="p1-19"></a>

### P1-19 Archival failures can leave unreadable references

**Reproduced.** A non-directory destination and a 2 KiB payload under a 1 KiB budget both returned IDs with no readable file. The [artifact store](../packages/core/src/context/artifact-store.ts#L174) can leave the [kernel](../packages/core/src/kernel.ts#L1326) with an unusable replacement for the original content.

**Acceptance.** Confirm readability before substitution. Preserve the canonical source on failure, show a warning and allow recovery after freeing space.

<a id="p1-20"></a>

### P1-20 Electron 35 is outside its support period

**Configuration and official schedule.** [Desktop packaging](../apps/desktop/electron-builder.yml#L4) pins 35.7.5. [Electron’s release schedule](https://releases.electronjs.org/schedule) lists 2025-09-02 as the end of support for Electron 35. No specific vulnerability was tested.

**Acceptance.** Move to a supported stable series before wider distribution. Verify Chromium views, preload and IPC, keychain, Node, SQLite, PTY, signing, notarization and updating on supported systems.

<a id="p2"></a>

## P2 · Important improvements

<a id="p2-21"></a>

### P2-21 The minimum window obscures project identity

**Browser measurement.** At the [declared 1024 × 680 minimum](../apps/desktop/electron/main.ts#L106), the 232 px sidebar and [520 px file panel](../apps/desktop/src/state/workbench-store.ts#L275) left 272 px for chat. The [header title](../apps/desktop/src/App.tsx#L919) measured zero width, and project text collided with the pending approval control.

**Acceptance.** Reserve space for the project, agent, status and approval controls. Try full three-column layout from 1440 px, narrower panels at 1280–1439 px, a compact sidebar at 1120–1279 px and an overlay drawer at 1024–1119 px. Check keyboard navigation and long labels at each transition.

<a id="p2-22"></a>

### P2-22 Updating one message still scales with full history

**Measured on Linux with SQLite.** Each message contained about 1 KiB. Only the last message changed. Each group used five warmups and 20 measured samples.

| Messages | Median | P95 |
|---:|---:|---:|
| 100 | 0.48 ms | 0.66 ms |
| 1,000 | 3.28 ms | 3.85 ms |
| 5,000 | 21.34 ms | 24.14 ms |

[Incremental SQL writes](../packages/orchestrator/src/store.ts#L1697) still traverse and serialize history synchronously. At 5,000 messages the median was roughly 44 times the 100-message result. These timings cover the storage method alone. Concurrent sessions could compound delay in the daemon.

**Acceptance.** Persist explicit append, update and truncate ranges. Reserve full reconciliation for history repair, rewinds or forks. Benchmark 10,000 messages and concurrent agents alongside the 5,000-message target below.

<a id="p2-23"></a>

### P2-23 Trace writes can delay streamed responses

**Source.** [Event recording](../packages/core/src/kernel.ts#L899) on the [stream path](../packages/core/src/kernel.ts#L1632) can wait for [directory creation and JSONL appends](../packages/trace/src/jsonl-trace-recorder.ts#L155). Slow storage may delay concurrent runs.

**Acceptance.** Use a bounded queue and batch ordinary text deltas. Preserve durable approvals, tool events, errors and terminal state. Test slow storage, full disks and abrupt shutdown with explicit flush and loss reporting.

<a id="p2-24"></a>

### P2-24 Main bundle and long histories need targeted optimization

**Build and source.** The main JavaScript bundle reached 1,680.89 kB, 447.75 kB gzipped, triggering a chunk warning. The daemon measured about 1,197.7 KiB, Electron main 51.0 KiB and preload 3.2 KiB. [Chat rendering](../apps/desktop/src/components/ChatStage.tsx#L2281) still maps all messages. Local delivery reduces transfer costs while parsing, layout and memory costs remain.

**Acceptance.** Profile startup. Consider lazy loading knowledge, inspector, terminal, browser controls, Swarm graphs, advanced model settings and large previews. Virtualize variable-height history, isolate the streaming tail and preserve scroll anchors during pagination.

<a id="p2-25"></a>

### P2-25 Large modules concentrate change risk

**Source inventory.** These six files totaled 23,660 lines. Shared state and mixed responsibilities make concurrent changes hard to verify. Keep public contracts stable and extract one tested responsibility at a time.

| Module | Lines | Suggested boundaries |
|---|---:|---|
| [WorkbenchStore](../apps/desktop/src/state/workbench-store.ts) | 8,108 | Projects, sessions, drafts, approvals, settings, events, layout |
| [SessionHost](../packages/orchestrator/src/session-host.ts) | 3,652 | Lifecycle, queues, history, bridges, peer routing |
| [Gateway](../packages/orchestrator/src/gateway.ts) | 3,459 | Domain RPC handlers and event subscriptions |
| [ChatStage](../apps/desktop/src/components/ChatStage.tsx) | 3,028 | List, bubbles, composer, approvals, tool details |
| [Kernel](../packages/core/src/kernel.ts) | 2,769 | State machine, inference, tools, context budget, termination |
| [OrchestratorStore](../packages/orchestrator/src/store.ts) | 2,644 | Project, session and event storage, migrations |

**Acceptance.** Treat cleanup failures separately from cancellations, permission denials, configuration failures, transient network faults and integrity errors. Preserve diagnostic context with project, agent, run and request IDs while redacting credentials. Never silently discard a failed destructive operation.

<a id="p2-26"></a>

### P2-26 macOS architectures can overwrite the same update manifest

**Source.** [Separate matrix jobs](../.github/workflows/release.yml#L49) each [generate](../.github/workflows/release.yml#L282) and [upload](../.github/workflows/release.yml#L428) `latest-mac.yml` with replacement enabled. The last job may omit the other architecture. The inspected release ran Apple Silicon only.

**Acceptance.** Collect platform artifacts first. Use a single publishing job to verify hashes, combine metadata and publish one manifest. Verify upgrade selection on Intel and Apple Silicon.

<a id="p2-27"></a>

### P2-27 Green tests leave gaps in desktop and failure behavior

**Test inventory and supplementary exercises.** The [Vitest environment](../vitest.config.ts#L4) is Node. Real gateway, SQLite and mocked provider tests are valuable, yet they do not exercise native focus, window layout or PTY lifetime. Existing coverage often stops at successful open, dispatch, switch or reconnect.

**Acceptance.** Maintain five layers of checks.

1. Unit checks for state transitions, tools and error classification.
2. Contract checks for RPC, event ordering, provider termination and permissions.
3. Integration checks with real Git, SQLite, daemon, fault injection and historical database fixtures.
4. Browser tests for focus, approval, scrolling, resizing, fork, rewind and recovery.
5. Signed installer smoke checks for launch, native dependencies, upgrade, restart and recovery.

Add the adverse sequences from this report to release gates, including save-after-lock, delete-with-changes, late workers, missed events, duplicate IDs and failure after rewind.

<a id="p3"></a>

## P3 · Documentation

<a id="p3-28"></a>

### P3-28 Published capabilities and implementation have diverged

**Source.** Parts of the [roadmap](../ROADMAP.md#L70) and [contribution guide](./CONTRIBUTING.md) retain Tauri references. The [README](../README.md#L19) describes an evaluation suite, while the [evaluation entry point](../packages/evals/src/index.ts) contains type declarations. There was no complete runnable benchmark suite there.

**Acceptance.** Synchronize both languages and distinguish verified, implemented but partially tested, experimental and planned capabilities. Support claims about isolation, unlimited history, zero drift and responsiveness with reproducible measurements.

<a id="contracts"></a>

## Core contracts and recovery matrix

| Contract | Required behavior |
|---|---|
| Workspace | Every file, message, knowledge and peer operation has an explicit project and permitted scope |
| Run lifecycle | Each run has a unique identity and terminal outcome. Cancellation closes child admission |
| Message history | Visible bubbles map to durable messages, turns and valid fork boundaries |
| Event synchronization | Project cursors support replay, deduplication and snapshot reconciliation |
| Model and credentials | Account, destination, model, trust and credential remain bound |
| Data changes | Deletion, rewind, migration and archiving have preflight checks and recovery paths |

A [peer waiting for a reply](../packages/orchestrator/src/session-host.ts#L1771) currently observes target-wide completion and collects later assistant text. Concurrent senders could receive mixed results. Correlate each request, response, completion and cancellation by request ID and test two simultaneous senders.

### Proposed state model

```text
Created → Preparing → Running ⇄ Waiting for approval / tool / model
              │           ├──→ Completed
              │           ├──→ Failed
              └──→ Failed └──→ Stopping → Stopped
```

Completed, failed and stopped are terminal. Every pending approval needs an actionable record. Failed runs retain input and diagnostics. Duplicate events must not repeat side effects. Reconnect restores authoritative state.

| Failure or interruption | System response | User recovery |
|---|---|---|
| No model | Prevent dispatch | Configure a model |
| Invalid key | Keep input, stop retries | Correct credentials and retry |
| Locked keychain | Block vault writes | Unlock and retry |
| Model disconnect | Retain partial text | Continue or retry |
| Invalid response | Fail safely, suppress incomplete tools | Inspect cause or switch service |
| Daemon exit | Reconnect and reconcile runs | Show recovery progress |
| SSE gap | Replay cursor and reconcile snapshot | Auto-recover or refresh |
| Migration failure | Roll back and preserve source | Retry or restore backup |
| Dirty worktree | Block implicit cleanup | Keep, merge or explicitly discard |
| Worktree creation failure | Pause isolated work | Retry or consent to sharing |
| Concurrent file edits | Enforce leases and conflict checks | Identify and resolve conflicts |
| Duplicate call IDs | Allocate distinct internal identities | Answer each item independently |
| Stop All | Close dispatch and await cancellation | Show stopping progress and remaining work |
| Rewind with a draft | Save the draft | Restore it or fork |
| Repeated knowledge import | Check lineage and digest | Revise or create |
| Disk full | Do not substitute invalid references | Free space and retry |
| Terminal hidden | Keep PTY alive | Reattach |
| Update failure | Preserve working version | Retry or install manually |

<a id="roadmap"></a>

## Suggested roadmap and measurable gates

Version numbers below are planning suggestions. Start Electron compatibility work immediately and verify a supported runtime before expanding distribution.

| Proposed phase | Work | Exit condition |
|---|---|---|
| v0.4.2 · Data and control | P0-01–05, P1-06–07 and P1-12 | Data-loss fixtures pass, no background or wrong-project submissions, no late assignments |
| v0.4.3 · Runtime reliability | Fork, rewind, IDs, SSE, streams, cancellation, trust, bridge capabilities, archive integrity and peer correlation | Fault, concurrency, restart and repeated cancellation checks pass |
| v0.5.0 · UX and engineering | Layout, PTY, knowledge revisions, history costs, trace, bundles, module extraction, UI tests, updates and bilingual docs | Native lifecycle, performance, upgrade and recovery gates pass |

### Proposed performance targets

These are future acceptance criteria. The review measured only the specific baselines reported above.

| Measure | Target |
|---|---|
| Cold start to interaction on a reference device | ≤ 2 s |
| Switching loaded sessions | P95 ≤ 100 ms |
| Last-message update at 5,000 messages | P95 ≤ 5 ms |
| Input response | P95 ≤ 50 ms |
| Visible state update after stopping | ≤ 300 ms |
| State reconciliation after reconnect | ≤ 2 s |
| Ten concurrent agents | No missing approvals, misrouting or uncontrolled work |
| Repeated long-history navigation | No sustained monotonic memory growth |
| 120 Hz interactions | Approximately 8.33 ms per frame on relevant hardware |

### Investment priorities

Prioritize the native kernel, Harness Inspector, reliable provider integration, authorized multi-agent work and recoverable worktrees. Next, benchmark context fidelity and cost, improve versioned knowledge and finish browser and terminal lifecycle testing. Add more visualizations and model brands when they solve observed user needs.

<a id="limits"></a>

## Review limits and cleanup

The Linux Chromium session used a production renderer, simulated Electron handshake, actual bundled daemon and local mock upstream. Native macOS installer interactions, Intel Mac and Windows behavior, real keychain locking, paid providers, live Codex and OpenCode bridges, 120 Hz native resizing and multi-day memory or stress behavior remain unverified. CI and release results cover only their executed jobs.

During the original read-only review, all 220 tracked file hashes matched before and after. Four pre-existing documentation changes were preserved. The temporary browser, preview server, mock services, databases, Git repositories and approximately 908 MB of temporary review files were cleaned up. The bilingual audit documents were added separately after the review at the user’s request.
