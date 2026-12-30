# `@sullux/event-engine-telegram-plugin` — Spec: Pairing, Managed Bots & Supergroup Topics

Package: `packages/event-engine-telegram-plugin`

## 1. Bot Config Extensions (`lib/config.js`)

Add optional per-bot fields in `normalizedBot`:

- `canManageBots: boolean` (default `false`) — when `true`, include `can_manage_bots: true` in `setMySettings` on plugin start.
- `allowPairing: boolean` (default `false`) — enables `/pair <code>` / `/start pair_<code>` detection from un-allowlisted users.
- `ignoreGroupInbound: boolean` (default `false`) — when `true`, silently drop inbound updates where `chat.id < 0` (prevents N duplicate `coms.interaction.emitted` events when N agent bots share one Supergroup alongside a single listener/manager bot).
- `allowedGroupChatIds: number[]` (optional) — when non-empty and `chat.id < 0`, only accept group updates whose `chat.id` is in the allowlist.

## 2. Telegram Client (`lib/client.js`)

Add:

- `getManagedBotToken({ user_id }, opts)` -> `callJson('getManagedBotToken', { user_id }, opts)` (returns string token).
- Ensure `setMySettings` passes `can_manage_bots` cleanly and `sendMessage` / media methods support `message_thread_id` + `reply_markup` with `request_managed_bot` (`KeyboardButtonRequestManagedBot`).

## 3. Pairing Event (`src/telegram.pairing.requested@1.0.0.yaml` + `lib/inbound.js`)

When `bot.allowPairing === true` and an inbound private DM (`chat.id > 0`, `!from.is_bot`) from a user **not** in `allowedUserIds` matches `/^\/(?:pair|start)\s+(?:pair_)?([A-Za-z0-9_-]{4,32})$/`:

- Emit `telegram.pairing.requested` (`1.0.0`):
  `{ botId, chatId, fromUserId, username?, displayName, code, updateId }`
- Advance `telegram.poll.checkpointed` and return (do NOT emit `coms.interaction.emitted`).
- Also ignore any update where `from.is_bot === true` without emitting `telegram.unauthorized.ignored`.

## 4. Managed Bots (`src/telegram.managed_bot.updated@1.0.0.yaml` + `lib/inbound.js`)

Handle `update.managed_bot` (`ManagedBotUpdated`) and `msg.managed_bot_created` (`ManagedBotCreated`):

- Read `managedUser = update.managed_bot?.bot || msg?.managed_bot_created?.bot` and `ownerUser = update.managed_bot?.user || msg?.from`.
- Verify `ownerUser.id` is in `bot.allowedUserIds` (or `bot.allowedUserIds.size === 0` during initial owner setup).
- Call `await client.getManagedBotToken({ user_id: managedUser.id })` (best-effort; also support tokenless fallback if API returns error and include `error`).
- Emit `telegram.managed_bot.updated` (`1.0.0`):
  `{ botId, managedBotUserId, username?, name?, ownerUserId, token?, updateId? }`
- Checkpoint `update.update_id`.

## 5. Supergroup Topic Passthrough (`lib/outbound.js`)

Fix two Supergroup (`chatId < 0`) behaviors in `createDispatchHandler` & `createTopicEnsureHandler`:

1. In `createDispatchHandler`: if `tgMeta.chatId != null && Number(tgMeta.messageThreadId) > 0` and `!hasTopicRow`, **do NOT call `createForumTopic`**—send directly to `{ chat_id: chatId, message_thread_id: tgMeta.messageThreadId }` (and optionally emit `telegram.topic.synced`).
2. When `chatId < 0` (Supergroup/Group) in `createTopicEnsureHandler` or `createDispatchHandler`, **do NOT call `client.setMySettings({ has_topics_enabled: true })`** (that setting is for bot PMs only and is irrelevant/errors on Supergroups).
3. In `createTopicEnsureHandler` (`telegram.topic.ensure.requested`): allow creating a topic in a Supergroup (`chatId < 0`) when `topic.messageThreadId` doesn't exist yet, emitting `telegram.topic.created`.
