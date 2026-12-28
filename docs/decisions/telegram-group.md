# One Telegram group for all bases

Assessment date: 2026-12-28. Scope: F-255-T01 design. Status: **proposed**, not built; F-255-T02 to T07 build and check it. Read from `src/telegram.ts` (`TelegramChannel`, `OneChannel`, `startChats`) and [Telegram notice levels](../design/telegram-notice-levels.md) (F-249).

## Today

- Each base has its own bot token. Where the bases share a coordinator (F-016-T19), only the active one polls and calls the Bot API: every call of another base's bot is refused before it is sent (`guardedApi`, `src/telegram.ts`), and messages to that bot wait at Telegram. Only a base with no coordinator state still polls for itself. A base answers exactly one chat: the owner's private chat, found by `/start` (`startChats`) and kept as `chatId`.
- The one-channel rule (F-036 phase 2): while the main base is online, every other base's bot is quiet and what it would send is relayed to the main base's bot (`OneChannel.quiet`, `relay`); a failed relay falls back to the base's own bot. Cards keep their own approvals.
- So the owner has one private chat per bot, no shared place and no way to mute one kind of notice. F-249 gave each notice a level (important, info, debug; urgent for what may come at night) and the quiet hours; it does not give the owner a place to mute by kind.

## Decision (proposed)

### Group, not channel

One private **supergroup with forum topics on**, the owner and every base's bot as members. A broadcast channel has no conversation (the owner cannot write to it, no buttons answer into it), so it cannot be the main surface. Considered for notices only, it would duplicate the topics a group already gives and be a second surface to gate. Rejected.

### Topics

A topic per kind, a level inside it; the owner mutes a topic in Telegram, NERV only chooses where a notice goes. Names are proposals (owner question 1).

| Topic | What goes there | F-249 level and rule |
|---|---|---|
| **Important** | Cards with buttons, reminders and timers, attacks, serious alarms, "NERV is down", update available, job failed (started by hand) | `important` and `urgent`; at the times F-249 already decides (quiet hours unchanged) |
| **Chat** | The owner's conversation with Misato: plain messages and their answers | The answer to what the owner wrote |
| **Queues** | Queue and coding-job notices, landings, idle notices | `info` and `debug` where the setting lets them out |
| **Alerts** | Alerts from registered producers (for example Grover) that are not urgent | `info`; urgent ones go to Important |
| **Digest** | The daily digest and the end-of-quiet-hours summary | The digest as F-249 sends it |

The level and the quiet hours stay exactly as F-249 decide: the group changes only the **destination** of a message that is already allowed out. Muting a topic is the owner's, in Telegram. The notice's kind to topic map is one table in `src/` with a test that every notice kind of the F-249 list has a topic; an unmapped kind goes to Important, never dropped. The owner creates the five topics (F-255-T03), so no bot needs to be an administrator. A topic is linked by the owner's own `/topic NAME` inside it, taken by the base holding the authority through the gate below, and its `message_thread_id` is kept in the replicated Telegram state (F-016-T19 `TelegramContinuity`), so a handover keeps it. If the group is not a forum, or topics were deleted, messages go to the group's main thread and the doctor says so.

### Which base answers

Sending keeps the existing rule: the **main base** (the base holding the one-channel authority) is the only one that answers a plain message and the only one that sends notices into the group at first; other bases relay to it as today.

Reading changes, and only for the group. For a mention or a reply to reach a base that is not the main one, that base's bot must poll. So a base without authority may, once the group is set up, call exactly these: `getUpdates`, `getMe`, and `sendMessage` into the group as the answer to a message that addressed it; everything else stays refused by `guardedApi`. It handles only group messages that address it. Reading on confirms what came before, so a private message or a tap that it reads meanwhile is handed to the main base through the relay before the next read, never dropped; while no base can take it, the bot does not read on. Two bases never poll with the same token.

Every bot reads every message of the group (privacy mode off), so the others must stay silent by rule, not by luck:

- A **plain message** in a topic: answered only by the authority base.
- A **reply to a bot's message**, or an **@mention** of a bot (`@name_bot`, matched against `getMe`), addresses the base that bot belongs to, whichever it is, and that base answers even when it is not the authority. Its answer goes into the same topic, as a reply.
- When the authority base is offline, a base that is addressed still answers, and a plain message is answered by the base the owner last addressed in the group, else by none until another base takes over (owner question 2). It answers questions only: an action that needs the main base says so and is not run. Never two answers to one message: each bot answers only a message it was chosen for, and the rule is one pure function in `src/` with a test per case.
- A message from a bot is ignored whoever sent it (`from.is_bot`), so the bases cannot talk to each other through the group whatever Telegram allows; relays between bases keep their existing path (`OneChannel.relay`).
- Card buttons stay bound to the base that made the card: Telegram gives a tap only to the bot that sent the card, and the card is decided where it was made (`RemoteDecide`).

### The gate

Only **one group id** (saved by the owner at setup) and **the owner's Telegram user id** are accepted:

- A message is acted on only if `chat.id` is the saved group id **and** `from.id` is the owner's user id. A callback (button tap) the same: `callback_query.from.id` and the chat of its message.
- The owner must not write as an anonymous administrator: Telegram then gives the group's own id as the sender, and the gate ignores it. The doctor's words say so when it counts such a message.
- A forwarded message is ignored, as F-255-T04 asks.
- Anything else is ignored without an answer, and counted for the doctor (no text kept): a message from another member, a bot, another group, a forwarded or channel-sender message (`sender_chat`), an edited message of someone else. The bot answers no one else and leaves any other group it is added to (`leaveChat`), so adding a bot to a stranger's group opens nothing.
- The group id is pinned to a **supergroup** id; a group migrated to a supergroup changes its id (`migrate_to_chat_id`), and the saved id is changed only by the owner's setup step, never from an incoming message.
- Telegram is not end-to-end encrypted in groups or private chats; the group is **private** (no public link, join by invitation only) and holds only the owner and the bots. Anyone the owner adds as a member could read it: the setup warns, and the doctor lists the members it can see (`getChatAdministrators`, `getChatMemberCount`) and fails if the count is more than the owner plus the bots.
- Text from the group is untrusted input like any chat text; the existing taint rules apply unchanged.

### Privacy mode off

With privacy mode on, a bot in a group sees only commands, replies to itself and @mentions, so it cannot read a plain message. The owner turns it **off** per bot in BotFather (`/setprivacy`, Disable) **before** adding the bot to the group (Telegram applies the change only to a group joined after it, otherwise remove and add again). This is an owner step the doctor checks: `getMe` answers `can_read_all_group_messages`; false means a named error and the group is not used for that bot. The gate above is what makes reading everything safe.

### Migration and the private chat

- Opt-in, off by default: the owner runs a setup step (F-255-T02/T03) that records the group id and the owner's user id after the owner's own message in the group. No base switches by itself.
- The **private chat keeps working as the fallback**: while the group is configured and healthy, notices and answers go to the group; when sending to the group fails (bot removed, topic gone, group id unreachable) a base falls back to the private chat for what it must deliver, and the private chat still answers the owner's messages at all times. No message is delivered twice (one destination per notice).
- Removing the group setting returns everything to the private chats with no loss. Existing `chatId`, state and cards are untouched.

## Alternatives rejected

- **A broadcast channel as the surface**: no conversation, no buttons into it.
- **One shared bot for every base**: one token read by several bases is the failure `diagnoseNoStart` already names; per-base bots keep identity and the handover.
- **Every base answers in the group**: N answers to one message.
- **Accepting any group member**: the gate would be the group's membership, which the owner can change by an invitation.

## Owner questions

1. Topic names and the map above: is Important, Chat, Queues, Alerts, Digest right?
2. When the authority base is offline, is "the base the owner last addressed, else none" the right plain-message rule?

F-255-T02 asks both; F-255-T03 and T04 wait for it.

## Test plan for the later steps

One test across the join, with the Bot API stub of `test/telegram.test.ts`: a group update stream → the real channel → the real store. Cases: plain message answered once (authority only); reply and @mention to a non-authority bot answered by it only; a message from another user id, another group, a `sender_chat` and a callback from another user ignored; a notice per F-249 kind lands in its topic and an unmapped kind in Important; group send failure falls back to the private chat once; handover keeps the topic ids; a base without authority sends nothing but the answer to a message that addressed it, and loses no private message; `can_read_all_group_messages` false is named by the doctor.

## Review

Reviewed in a fresh context, 2026-12-28, against `src/telegram.ts` and `src/coordinator-serve.ts`. Written in: a base without authority neither polls nor sends today, so a mention could not have reached it (what it may call is now listed); who creates the topics (the note and F-255-T03 disagreed); bots' messages ignored by our own rule; the anonymous administrator; forwarded messages.

## Reconsider when

The owner wants a second person in the group; Telegram changes bot privacy or topic behaviour; F-249 changes the levels; F-124 fuses Telegram and the PWA conversation.
