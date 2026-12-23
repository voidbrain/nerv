# Brief: host usage panel

## Target

𖣂 NERV Dashboard, a new panel in the right column directly above Models, the same place in every theme (agreed with the three-column work, B-405). Source: F-215-T03 and the owner's question of 2026-12-23 about local models.

## Design system

🧱 Bricks parts only, with NERV's [style guide](../../STYLE-GUIDE.md). Used here: `bx-card`, `bx-status-row`, `bx-meter`, `bx-sparkline`, `bx-empty-state`. A metric's row, bar and trend become one `bx-usage-meter` when bricks:F-057-T02 is built.

## Approved mocks nearby

None: `docs/design/` holds no approved Dashboard mock. The nearest look is the Dashboard as it is.

## Inspiration

None: the owner named none.

## Description

The owner sees at a glance what this Mac and each base use now, and which local AI models are in memory, how much they hold, until when, and what used them last. The panel only looks: it loads no model and keeps none alive.

## Must include

- One block per host, the Mac first: CPU, GPU, memory, each disk; a trend of the last 5 minutes for CPU, GPU and memory.
- One line per loaded model: name, memory held, "Unloads at 12:41", and what NERV last used it for, otherwise "loaded by another program".
- A model that holds much of the memory while pressure is warn or critical says so.
- Sample data shape (invented): `{ "name": "gemma4:12b", "bytes": 8900000000, "unloadsAt": "12:41", "lastUse": "chat with Misato" }`.

## Must avoid

An Unload button (proposed in the record, not part of this step); a value shown by colour alone; real figures or a user's name in a disk's path.

## Sizes, themes, languages, states

1440 and 390 px; Simple dark and Eva orange dark. The mock is in English; the built panel is in English and Italian. States: models loaded, nothing loaded, Ollama off, a base without a GPU.

## Accessibility

Each meter and trend has its own label and value in words.

## How it is judged

The metric rows, the model lines, the three states of the model list, and the panel's place above Models.
