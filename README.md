# pi-compaction-autocontinue

A small extension for the [Pi coding agent](https://pi.dev) that automatically continues the current task after
threshold context compaction.

## Why

Pi has two automatic compaction paths:

- **Overflow compaction** retries an interrupted model request automatically.
- **Threshold compaction** runs after a completed low-level agent run and normally settles without another model call.

For long autonomous coding tasks, threshold compaction can therefore leave Pi waiting even though the compacted
checkpoint still has unfinished next steps. This extension queues one continuation after that checkpoint is saved.

## Behavior

The extension listens for `session_compact` and acts only when:

```text
reason === "threshold" && willRetry === false
```

It queues a hidden custom follow-up message asking Pi to continue the current request. The message participates in model
context but does not appear as a user-authored prompt. If another steering or follow-up message is already queued, the
extension does nothing because Pi will continue naturally.

It deliberately does not act after:

- manual `/compact`
- overflow recovery, which Pi already retries
- threshold compaction with an existing queued continuation

An informational notification is shown in TUI and RPC modes when an automatic continuation is queued.

## Install

```bash
pi install git:github.com/alexei-ciobanu/pi-compaction-autocontinue
```

Run `/reload` in an existing Pi session, or start a new session.

To disable it, use `pi config` to disable the package extension or remove it:

```bash
pi remove git:github.com/alexei-ciobanu/pi-compaction-autocontinue
```

## Development

```bash
bun install
bun run check
```

## License

MIT
