# Let Misato read what a build still lacks (F-159-T08)

About 5 minutes, on NERV-01. It lets Misato use one more read tool of 🏗️ Blueprints, `bom_check`: it compares a
design's bought parts with 🚁 FPVBuddy's spares and changes neither.

## 1. Allow the tool

On the Mac that is NERV-01, in Terminal, paste:

```bash
nerv tools grant blueprints/bom_check
```

Expected: one line that starts with `blueprints.bom_check granted as a read (Pattern Green), EVA-00.` No restart is
needed.

If it says `No MCP server blueprints`, or that the tool is not there, stop and send that line: the server is not set
up on this Mac, or runs an older copy.

## 2. Ask

In the dashboard chat, start a new conversation (one that already read a tool's result does not run this tool) and
paste:

```text
Cosa manca ancora per completare l'AOS 5 v5.1?
```

Expected: no approval card. Misato names each missing part with how many are needed and how many you have, or says
nothing is missing. When something is missing, the inbox gets one item that lists the same parts.

If the reply says FPVBuddy's address is not set or it cannot be reached, send that reply: the parts were not checked.

## Undo

```bash
nerv tools revoke blueprints/bom_check
```
