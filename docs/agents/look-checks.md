# Look checks

How an agent closes, or reopens, an `implemented` step whose last open point is how it looks (F-247). Read when a batch checks steps of the *Agent screenshot* list in [the sorted list](../evaluations/2026-12-27-implemented-steps.md).

**Not here.** A step that needs a device, a printer, the owner's word, the live service or a real session, or that has work left, is refused and stays as it is: name it and who has it. Whoever built a step does not check it.

**Where.** An agent session outside a NERV job: a job's sandbox has no browser. A job can judge only pictures a CI run left as its artifacts, and names that run.

**How, for each step:**

1. Read its acceptance, its latest dated line and the approved picture in `docs/design/`, if there is one. Write down what the picture must show before you look.
2. Build main (`npm run build`). Open the view with invented data, or data copied and made neutral, in a headless Chrome with a profile of its own (`CHROME_BIN`), never the owner's browser or the live service. The step's own `test/*.browser.mjs` is the quickest way to the view: take its pictures while it runs, and see it pass.
3. Take the view at 1440 px and 1600 px, and at each width, theme and language that the acceptance names.
4. Open the pictures and compare each point. A passing test does not replace the look, nor the look a number: measure what the acceptance gives as one (cards per row, contrast).

**What it comes to:**

- **All seen**: `closed`, with a dated line: the commit, the picture's place, what was compared.
- **Something differs**: `planned` again, with a dated line that says what differs and in which picture.
- **Right, and only taste is left**: stays `implemented`. The question and its picture go on the batch's one page for the owner.
- **The case cannot be shown** with invented data: stays `implemented`, with what was tried.

Pictures go to `docs/evaluations/<date>-look-checks/`, small and without personal data. The batch's report beside them counts closed, reopened, for the owner and not shown.
