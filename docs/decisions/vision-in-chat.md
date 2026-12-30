# A picture given to Misato (F-142-T01)

Status: **built, not tried**, 2026-12-30: the local route (F-142-T02), the way in and the keeping (T03), the rules for the
answer (T04) and the page (T05). No real model has read a picture through NERV yet: the times below are worked out from older measurements.

**Owner, in chat:** 2026-11-26 "vision capabilities ideally on nerv too"; 2026-12-30 "start with g": a screenshot given to
Misato, who says what is on it. The other uses in [F-142](../work/records/F-142.md) come later and share all of this.

## In short

One picture and one question go in; one answer comes back, in the owner's language (Italian by default). A model on the
owner's own computer reads the picture, whatever route Misato is set to. The picture goes nowhere else. If no such model
is there, the reply says so. What is written inside a picture is reported and never obeyed.

## Which model reads it

`pictureModel` in `src/picture-route.ts` picks, among the models Ollama has here:

1. one the owner marked as `vision` (`models.categories`, F-161);
2. else the model Misato talks with, when she talks through a local model that also reads pictures;
3. else the smallest one that reads pictures.

Ollama says which models read pictures (`capabilities` in `/api/tags`). `docs/agents/model-profiles.json`, named by the
first plan, is a page for agents that the service does not read, so it holds the test results and not the switch.

On the owner's Mac on 2026-12-30 (read from Ollama's list, nothing loaded): `inkling-2-mini:26b-a5b-nvfp4`, `gemma4:26b` and
`gemma4:12b` read pictures; `qwen3-coder:30b` does not. So with Misato on `inkling-2-mini` she reads the picture herself;
with Misato on Claude, `gemma4:12b` does. The first plan named `gemma4:12b` for every case. That changed because the talking
model needs no second load, and because it passed 4 of 6 cases of the Italian pack where the gemma models did not get past the first
([the nights](../evaluations/2026-11-26-f126-t02-gemma4-26b-gauntlet.md)). Neither was tested on pictures: that is F-142-T07.

## Nothing leaves the computer

- The call is `local-only` on the local route. Every other adapter (Claude, OpenAI-compatible, an Ollama elsewhere)
  refuses a call with a picture, with a `PictureRefusedError`, before it writes a request (`src/picture-guard.ts`).
- **Ollama can pass a call on.** It also lists models that run on another computer (`remote_host`, or a tag ending in
  `cloud`). The address is still this computer, but the picture would leave. They are never chosen, even when marked.
- There is no second try elsewhere. Ollama off, no model, or a failure is told in words.
- A picture is not passed to another of the owner's bases: the base that receives it reads it (T03).
- **The answer stays here too.** It repeats what the picture shows, so the turn is stored as `local` and `tainted`.
  With Misato on Claude, picture turns are taken out of the conversation before anything else reads it (`withPictures` in
  `src/picture-turn.ts`), so an adviser on this computer cannot pass their words on either. A later "and what did the
  second line say?" needs the picture again. What the owner approves or sends himself is another matter: see
  [Outside the promise](#outside-the-promise).
- **With Misato on a local route she does see them**, and then her own answer is kept here too, marked in the same way.
  For that request no cloud adviser is asked and there is no cloud fallback.
- **Only when every model that may read the request is here** (`modelsHere`): Misato's, the adviser's, Casper's and each
  pilot's. NERV reads the end of the model's name and what Ollama says of it, because a model with a name of the owner's
  own shows it only there. If Ollama does not answer, or does not list one, the picture turns are taken out. A request
  that waited for an answer or an approval is checked again; if a model has moved meanwhile it ends, and says why.
- The judges on Claude, on another cloud and on the owner's other bases are not asked about such a request, nor about
  any question sent as Local, with or without a picture. If one of them could have said no, the owner decides on a card
  that says so and why. For an action that leaves this computer (a mail, an action on another base, a coding job) the
  card adds that approving it sends what it holds out.
- **Another base gets the record without the words** (`src/picture-blanks.ts`): the spare base, which holds a copy of NERV's
  records and can take over (the "standby"), in its first copy and in each
  later change, and a base that asks for the request. It sees which request, when and how it ended, with "not shown here"
  for each text. On the spare base the request counts as ended: nothing of it is run, approved or taken up again.
- **The models in use must be the ones in the settings.** `modelsHere` asks the part that talks to the models which
  settings it has loaded. After a change in `config.json` that is not loaded yet, a request is told of no picture.
- An answer that knows a picture is read aloud only by a voice of this computer; else a line says why it is not.
- A picture turn is in no digest at all, whoever writes it (`src/digest-turn.ts`), so a summary cannot carry it out later.

### One rule for the requests that follow

A request that knows what a picture said has a note in its own record: "this stays on this computer". Below, a **marked**
request is one with that note. It is written in the same moment as the request itself, and only `src/kept-here.ts` reads it.

1. **It is passed on.** A request made from a marked one, or that reads one, is marked too, before anyone can read it:
   "Send again", a pilot proposed because of it, a piece of a plan, "why S-…", the list of waiting cards, a record read
   by a tool. If the model that answers for Misato runs here, it reads the words and the request goes on here;
   if it is Claude, it gets "not shown here" for that entry.
2. **Whoever sends asks first.** Telegram, another base and a cloud model get the words only when the request is not
   marked. If the mark cannot be read, it counts as marked. In place of the words there is one fixed line:

| Goes to | What it says |
|---|---|
| Telegram, a card | That a card waits on the dashboard, and for which tool. No buttons: it is decided where it can be read |
| Telegram, an answer | "The answer to S-1A2B is about a picture: read it on the dashboard", in the owner's language |
| Telegram, a decision taken there | Approved or rejected, without what the action gave back |
| Another base that asked | The same, with "read it on the main base"; no steps and no cards |
| The daily brief and the line of an automatic check | That it is on the dashboard: both also go to Telegram and to the spare base |
| A stopped part of a plan | The number of its request, and why it stopped |

A picture sent **on Telegram** is answered on Telegram, because it has that much already. As soon as the same request
reads one from elsewhere, the fixed line goes there too. While another base is the main one, such an answer is sent by this
base's own bot and does not pass through the main base.

**The next questions are answered as usual.** An answer held back on Telegram, or for another base, is left out of what Misato
remembers of that conversation, as it is for Claude. Asking about it again there needs its number.

`test/kept-senders.test.ts` walks the code: a new way out, or a new place
that opens a request, fails until it asks or is listed with the reason why it has no words of a request.

The mark is careful: a question that lists the waiting cards while such a card waits is marked, even when Claude
answered it and was not shown that card. So on Telegram its answer is then the fixed line.

## Outside the promise

The promise is about what NERV does by itself with a picture from the chat. These stay outside it:

- **Telegram's own path.** A picture sent there, and the answer to it, pass through Telegram and are kept by Telegram. The
  promise starts when the picture reaches this computer. For a private picture use the dashboard.
- **Encrypted backups hold the answer.** A backup has NERV's whole database, the words of these answers with it. It is
  encrypted for the owner's key, and its copies can be on his other bases.
- **The 7 days are for the picture's file only.** The question and the answer stay in NERV's records as those of any
  other request, and in the backups made meanwhile.
- **The reads the owner opened for himself.** The exception in [tainted MCP reads](tainted-mcp-reads.md), accepted before
  this work, holds here too: a read tool with `allowTainted` also runs in a conversation that knows a picture, and gets
  what Misato asks it for. Without that setting it is refused.
- **What the owner sends himself.** An answer he pastes, forwards or writes again is his own text: it goes where he sends
  it, Claude too. The same holds for an action he approves on a card: a mail, an action for another base.
- **A coding job he approves.** Its title and its summary go to Telegram and to his phone, as for every coding job, and to the
  model that writes the code. If a card for one comes from a picture, read its text before approving it.
- **What he asked NERV to save.** A reminder, a fact, a list or a document made from such an answer is a record of its
  own: it is copied to the spare base, and told on Telegram and to his phone when it is due, like any other.
- **The dashboard, wherever he opens it.** It shows everything: the picture's answer, the cards and the records. That is so on
  his phone too, also away from home, where the words travel to it over his own private connection. The Mosaico and the home
  panel he paired show such a card as any other: its title, what it would do, the reason and how to undo it.
- **What NERV counts and logs.** A record of use has the model, the tokens, the time and the cost. The log has the tool, the
  request's ID and the error. Neither is made from the question or the answer, but an error that a tool wrote itself is logged as it is.
- **A change of models in the middle of an answer.** The models are checked before each step that can see such words, not during one.
- **After a move to another base** the new main base has these records without their words, and they do not come back from
  it. Their whole text stays in the old base's store and in the backups.

## The way in

| Channel | How | Step |
|---|---|---|
| Dashboard on the Mac | Paste (Cmd+V), drop, or the button. A preview with Remove; nothing is sent before Send | T05 |
| Phone | The button: a saved picture or the camera | T05 |
| Telegram | A photo with no attach caption; the caption is the question. A picture sent **as a file** too: Telegram makes smaller copies of a photo, and small text suffers | T03 |
| `POST /api/chat` | The picture is sent first and gets an ID; the message then names the ID | T03 |

The ID is needed twice: `/api/chat` takes 20 KB, and a message between NERV's processes takes 64 KB (`MAX_FRAME_BYTES`),
far less than a picture. So the brain gets the ID and reads the file itself. An animation, a film or a PDF is not a picture.

**Paste and drop (T05).** The page listens for `paste` and `drop` on the whole chat. The first `image/*` file is taken; pasted text
stays text, and when a program offers both (a spreadsheet does), text wins. Dropping anywhere on the chat works, and the
page must cancel the browser's own drop, or the browser opens the file and the chat is gone. Two pictures: the first is
kept and a line says so. Cmd+Ctrl+Shift+4 copies a piece of the screen, ready to paste.

## Large pictures and small text

The Mac's screen is 3456 × 2234 points of colour, 7.7 million. Two kinds of model treat that differently (read in the
source of Ollama 0.40.19 and of the llama.cpp version it pins, b12734, and in the installed models' own settings):

| Model | What it does with the size | A full screen |
|---|---|---|
| `inkling-2-mini` | Reads it at full size, one token for each 40 × 40 square. Refuses one that does not fit its context | 87 × 56 = 4,872 tokens; nothing is lost |
| `gemma4` (12b, 26b) | Shrinks it to at most 1,120 tokens of 48 × 48, 2.6 million points | Shrunk to 58% on each side: a 22-point-high letter becomes about 13 |

So NERV does this:

1. **It sends the picture at its own size.** The service has no picture library and never shrinks one.
2. **Limit: 10 million points and 5 MiB** (`MAX_PICTURE_PIXELS`, `MAX_PHOTO_BYTES`). At 10 million, `inkling-2-mini` needs
   about 6,300 of its 8,192 tokens, which leaves room for the question and an answer of 1,024; `gemma4` shrinks to about half.
3. **The page changes the format before the size (T05).** A PNG over 5 MiB becomes a JPEG at quality 0.9 with the same
   width and height. Only a picture over 10 million points is made smaller, down to that.
4. **For small text, crop.** The preview says when a picture was made smaller, and that a crop reads better. Over
   the limit elsewhere, the reply asks for a crop. Cutting a picture into pieces is left out until T07 shows a need.

## Memory, and what the owner waits

The Mac has 36 GB, of which about 24 GB is practical for models ([note](coding-language-servers.md)). On disk
`inkling-2-mini` is 20.2 GB, `qwen3-coder:30b` 18.6, `gemma4:26b` 16.1 and `gemma4:12b` 8.0. In memory `gemma4:26b` took 17.6 GB
([speed benchmark](../evaluations/2026-11-25-f126-t01-speed-benchmark.md)); the same page's 1.0 GB for `gemma4:12b` is
less than its file, so it is not used here. A 12B picture model beside a 26B talking model needs 25 GB or more: **they do not
fit together**, with any of these pairs.

**What Ollama does:** when a new model does not fit, it unloads one that is not answering, and the new call waits
([its FAQ](https://docs.ollama.com/faq)). In its source an idle model kept "always" can be unloaded as well. If the
talking model is in the middle of an answer, the picture waits for the end of it.

| | Misato talks with `inkling-2-mini` | Misato talks through Claude |
|---|---|---|
| Reads the picture | `inkling-2-mini`, already loaded | `gemma4:12b` |
| Unloaded | Nothing | Nothing if no local model is loaded; else the idle one (`qwen3-coder:30b`, after an approval) |
| Load first | 0 s; when it was idle for over 30 minutes, more than 7.5 s | 5.9 s |
| Read a full screen and the question | 5,172 tokens at 582 a second: 9 s | 1,420 tokens at 202 a second: 7 s |
| Write 250 tokens | at 48 a second: 5 s | at 34 a second: 7 s |
| **Wait for the whole answer** | **about 15 s** | **about 20 s** |
| Afterwards | Nothing | `gemma4:12b` leaves after 5 minutes; an unloaded model needs its own load at its next call (`gemma4:26b`: 7.5 s) |

Where the figures come from: the speeds and loads are the benchmark above, measured with **text** on 2026-11-25. For
`gemma4:12b` they are its own. `inkling-2-mini` was never timed, so its column uses `gemma4:26b`, the nearest in kind (both
use a small part of themselves at a time). The time to turn the picture into tokens was never measured and is **not** in
the table, so the real wait is longer. The 300 tokens of question and 250 of answer are assumed. The quiet try below gives the first real figure.

If the owner marks `gemma4:12b` as the picture model while Misato is on `inkling-2-mini`, each picture unloads her: about 20 s
for the picture, then more than 7.5 s at her next reply.

To avoid a second load, the talking model keeps its own context size (at least 8,192). Thinking is off for a picture. A
picture model of its own is kept 5 minutes, not NERV's usual 30.

## Text inside a picture

It is data. The instructions tell the model to report it and never follow it, but a model can be fooled, so the real
protection is outside it: the picture turn has **no tools**. It gives an answer to the owner and nothing else: no
plan, no approval card, no saved fact. The answer enters later turns only as a `tainted` one, under the
rules for text from outside (T04). "Do what the screenshot says" is not possible in this version.

## What is kept

- In NERV's data folder, `chat-pictures/`, readable by the owner's user only. Its ID and SHA-256 are in the request's
  event in SQLite, and its time is the file's own, so there is no table to keep in step.
- **Hidden data goes before the file is written:** the place, the camera, the author, the time, thumbnails, comments, and the
  colour profile, which can name the screen. For a JPEG and a PNG only the parts needed to draw it are copied; in a WebP the
  EXIF and XMP parts are dropped. What follows the end of the picture goes too. The picture itself is not
  compressed again. A phone photo's turn is part of that hidden data, so the page turns it upright first (T05).
  Telegram does the same with a photo. One sent there as a file is not turned by anyone: NERV does not read it, and asks for
  it as a photo. A program of the owner's that sends to the API turns it before.
  Known limit: the turn is read in a JPEG only, so a WebP or PNG saved on its side is read as it lies (F-142-T13).
- **7 days**, then the sweep, at start and every hour, deletes the file. A question about it is then told that the picture is
  gone. The owner changes the days with `chatPictureDays` in `config.json` (1 to 365). Attaching a picture from the chat to
  something (a recipe, a part) is not built; when it is, that item keeps its own copy.
- The file name and the content never go in a log.

## The test pack

Gauntlet has no pack for understanding a picture; `vision-v1` is its own work, opened there on 2026-11-26, in Italian and
English. NERV's cases with drawn screenshots are F-142-T06; F-142-T07 runs both on `inkling-2-mini` and `gemma4:12b`.

## One quiet try

It loads a model of 20 GB, so run it when nothing else needs the Mac. It needs a checkout with F-142-T02 and a screenshot saved as
`~/Desktop/shot.png`. It writes nothing and does not use the running NERV.

```sh
cd ~/Projects/NERV/NERV && MODEL=inkling-2-mini:26b-a5b-nvfp4 node --input-type=module -e '
import { readFileSync } from "node:fs";
import { complete } from "./src/model.ts";
import { readPicture } from "./src/picture-route.ts";
const local = { baseUrl: "http://127.0.0.1:11434/v1", model: process.env.MODEL, numCtx: 8192 };
const run = (ask, models) => complete(ask, models, undefined, { timeoutMs: 115000 });
for (const time of ["first", "second"]) {
  const start = Date.now();
  const reply = await readPicture({ picture: readFileSync(process.argv[1]), question: "Che cosa vedi qui?" }, { local }, run);
  console.log(time, (Date.now() - start) / 1000 + " s", reply);
}' ~/Desktop/shot.png
```

Expected: two answers in Italian with their seconds, the first with the load and the second without. The second is likely too
short, because Ollama may still remember the same picture. Repeat with `MODEL=gemma4:12b` to compare.

## Reconsider when

T07 shows that one of the two models misreads small text, a smaller model for pictures and Italian appears, or the owner
wants an action from a picture.
