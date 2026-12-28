# One Telegram group for all bases

Assessment date: 2026-12-28. Scope: F-255-T01 design. Status: **proposed**, not built; F-255-T02 to T07 build and check it. Read from `src/telegram.ts` (`TelegramChannel`, `OneChannel`, `startChats`) and [Telegram notice levels](../design/telegram-notice-levels.md) (F-249).

## Today

- Each base has its own bot token and its own long poll. A base answers exactly one chat: the owner's private chat, found by `/start` (`startChats`) and kept as `chatId`.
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

The level and the quiet hours stay exactly as F-249 decide: the group changes only the **destination** of a message that is already allowed out. Muting a topic is the owner's, in Telegram. The notice's kind to topic map is one table in `src/` with a test that every notice kind of the F-249 list has a topic; an unmapped kind goes to Important, never dropped. A topic is created once by the base holding the authority (`createForumTopic`) and its `message_thread_id` is kept in the replicated Telegram state (F-016-T19 `TelegramContinuity`), so a handover does not create it again. If the group is not a forum, or topics were deleted, messages go to the group's main thread and the doctor says so.

### Which base answers

Authority is the existing one-channel rule, unchanged: the **main base** (the base holding the one-channel authority) is the only one that answers a plain message and the only one that sends notices into the group at first; other bases relay to it as today. Every bot reads every message of the group (privacy mode off), so the others must stay silent by rule, not by luck:

- A **plain message** in a topic: answered only by the authority base.
- A **reply to a bot's message**, or an **@mention** of a bot (`@name_bot`, matched against `getMe`), addresses the base that bot belongs to, whichever it is, and that base answers even when it is not the authority. Its answer goes into the same topic, as a reply.
- When the authority base is offline, the existing fallback applies: a base's own bot sends for itself (as `OneChannel` does), and a plain message is answered by the base the owner last addressed, else by none (a short line in Chat names who is online). Never two answers to one message: each bot answers only a message it was chosen for, and the rule is one pure function in `src/` with a test per case.
- A bot never receives another bot's messages in a group (Telegram rule), so the bases cannot talk to each other through the group; relays between bases keep their existing path (`OneChannel.relay`).
- Card buttons stay bound to the base that made the card: the callback is decided by that base (or relayed to the main base as `RemoteDecide` does), never by whichever bot saw the tap.

### The gate

Only **one group id** (saved by the owner at setup) and **the owner's Telegram user id** are accepted:

- A message is acted on only if `chat.id` is the saved group id **and** `from.id` is the owner's user id. A callback (button tap) the same: `callback_query.from.id` and the chat of its message.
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

Until answered, the proposal above is what T02 builds on; changing a name is a one-line change.

## Test plan for the later steps

One test across the join, with the Bot API stub of `test/telegram.test.ts`: a group update stream → the real channel → the real store. Cases: plain message answered once (authority only); reply and @mention to a non-authority bot answered by it only; a message from another user id, another group, a `sender_chat` and a callback from another user ignored; a notice per F-249 kind lands in its topic and an unmapped kind in Important; group send failure falls back to the private chat once; handover keeps the topic ids; `can_read_all_group_messages` false is named by the doctor.

## Reconsider when

The owner wants a second person in the group; Telegram changes bot privacy or topic behaviour; F-249 changes the levels; F-124 fuses Telegram and the PWA conversation.
