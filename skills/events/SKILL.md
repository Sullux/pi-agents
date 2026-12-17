---
name: events
description: Profile-scoped event bus daemon, SSE subscription router, and inter-agent event CLI backed by @sullux/event-engine-daemon and @sullux/event-engine-api-plugin. Use when emitting events, querying event history, subscribing agents to live streams, or bridging remote event engines.
---

# Events Skill

Provides a profile-scoped (or remote) event bus over Unix Domain Sockets (UDS) and HTTP/SSE using `@sullux/event-engine-daemon` and `@sullux/event-engine-api-plugin`.

## Quick Start

```bash
EVENTS="node ~/.agents/skills/events/scripts/events.js"

# Manage the profile-scoped daemon (auto-starts on local emit/query/subscribe)
$EVENTS daemon start
$EVENTS daemon status

# Emit a structured event (e.g., peer-agent message)
$EVENTS emit message.sent@1.0.0 --data from=Beta --data to=Alpha --data kind=handoff --data body="PR ready"

# Query historical events without triggering agent turns
$EVENTS query --type "message.*" --where to=Alpha --limit 20

# Stream live events to an agent via structured YAML envelopes (from=now by default)
$EVENTS subscribe --id alpha-inbox --type message.sent@1.0.0 --where to=Alpha --follow Alpha

# Or persist durable hooks in subscriptions.yaml and run the router
$EVENTS hooks add --id alpha-inbox --type message.sent@1.0.0 --where to=Alpha --follow Alpha --context "Inbox"
$EVENTS router start
```

## Remote Engines & Cross-Engine Forwarding

Point any command at a remote `@sullux/event-engine-api-plugin` endpoint (or override via `PAGE_EVENTS_URL` / `PAGE_EVENTS_TOKEN`):

```bash
# Expose local daemon on TCP with Bearer auth
$EVENTS daemon start --host 0.0.0.0 --port 4100 --token "$MY_TOKEN"

# Query or forward events to another engine
$EVENTS query --endpoint http://10.0.0.5:4100 --token "$MY_TOKEN" --type "email.*"
$EVENTS hooks add --id sync-hq --type "email.allowed" --forward https://hq.example.com --forward-token "$HQ_TOKEN"
```
