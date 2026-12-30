# Ideas for a later interactive dashboard (F-130-T53)

The owner, 2026-12-29, about <https://www.ff.bio/ui/evangelion>: "some of its controls / metaphores are interesting. they can be mixed up for a high interactive nerv full dashboard future version". On 2026-12-30 he sent 18 screenshots of it: "some screenshots from https://www.ff.bio/ui/evangelion/ since you said cant visually see them". This is what they show. They are the site's pictures, so they are not in this repository.

Ideas only: no code, font, name or artwork is taken. Nothing here is decided; the clickable picture of F-130-T53 comes first.

| Seen there | What it does well | What it could say in NERV | 🧱 Bricks part to start from |
|---|---|---|---|
| System map | Nodes on thick lines; a failed node turns red, its lines break, and what hung on it goes hollow | Computers, their agents and jobs; a base that does not answer | `bx-topology-map` |
| Connectors | A wall of plugs: green when seated, red when pulled out, with the count | Every rule and role in every project: checked or not | New part |
| Offset strips | One thin strip a line with an allowed band, the value now and a word for its state; red outside the band | Jobs against their usual time; queues; limits | `bx-line-chart`, which has bands; `bx-sparkline` has none |
| Logic flow | Blocks fill cell by cell; red spreads from one system to the next | What a failed check blocks | `bx-river`, `bx-work-graph` |
| Countdown | Large segment digits, how fast it is used, internal or external power | Usage limits until the reset; plan or paid credit | `bx-usage-meter`; the digits are new |
| Bar chart | The same chart calm and in alarm; the words change too, not only the colour | Tokens by hour | `bx-bar-chart` |
| Line charts | A dashed limit, "near limit" written on the chart, plain steps | NERV's limits | `bx-line-chart` |
| Cards | Three judges as cards with cut corners, the vote in words | The three judges of a request | `bx-card`, `bx-approval-card` |
| Alerts | Green, orange, red; only the worst has stripes | Notices, by how much they matter | `bx-alert` |
| Hex field | Pressure shown as cells that light up in one place | Which project is under load | New part |
| Emergency | Fills the screen | Only a true stop: the service down, the disk full | New part, rarely used |
| Waveform | Two waves that drift apart | The plan against reality; decoration if it carries no reading | New part; `bx-heartbeat-trace` shows only whether beats arrive on time |
| Terrain maps | Layers lifted apart, switched one by one | Not for NERV's dashboard | None |

The names were looked up in the Bricks library on 2026-12-30; none was tried in this look.

## Rules for our picture

- Every light means one real thing.
- Words beside colour, always.
- An alarm look only for alarms.
- One or two large pieces a page.
- A calm form for reduced motion, and no flashing.
