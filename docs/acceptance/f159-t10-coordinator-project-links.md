# Let Misato read how the projects use each other (F-159-T10)

About 5 minutes, on NERV-01. It lets Misato use one more read tool of 🚦 Coordinator, `project_links`: what one project
gives to the others and takes from them, and which links do not work yet. It changes nothing.

Do it after 🚦 Coordinator's change that adds the tool is merged and its service was restarted.

## 1. Allow the tool

On the Mac that is NERV-01, in Terminal, paste:

```bash
nerv tools grant coordinator/project_links
```

Expected: one line that starts with `coordinator.project_links granted as a read (Pattern Green), EVA-00.` No restart
is needed.

If it says `coordinator has no tool project_links`, the running Coordinator is still the older one: stop and send that
line.

## 2. Ask

In the dashboard chat, start a new conversation (one that already read a tool's result does not run this tool) and
paste:

```text
Se cambio i Bricks, quali progetti li usano?
```

Expected: no approval card, and an answer that names the projects that use 🧱 Bricks.

## Undo

```bash
nerv tools revoke coordinator/project_links
```
