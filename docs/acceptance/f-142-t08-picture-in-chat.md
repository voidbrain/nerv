# A picture in the chat with Misato (F-142-T08)

For the owner, about 15 minutes, after NERV is updated with this change. Everything here loads a local model, so do it when
nothing else needs the Mac. Use pictures you do not mind trying with: NERV keeps a copy for 7 days.

## On the Mac

1. Press **Cmd+Ctrl+Shift+4** and select a window with some words in it. The picture is now copied.
2. Open Home in NERV, click the message box and press **Cmd+V**.
   - The picture appears above the box and "Che cosa vedi qui?" is ready in it. Nothing has been sent.
3. Press **Invia**. The first answer needs up to about a minute, because the model is loaded.
   - Misato says in Italian what is in the window, and quotes its words correctly.
4. Drag a picture file from the Finder onto the chat. Press **Togli**: it goes away and nothing is sent.
5. Drag it again, write your own question and press **Invia**.
6. Ask "e che cosa c'era scritto in alto?" without a picture.
   - With Misato on Claude she must **not** know: NERV does not pass on what a picture said. It goes to Claude only if you paste it there, or approve a card that sends it, such as a coding job. Give the picture again to ask more.
   - With Misato on a local model she may answer from what she said before.

## On the phone

7. Open NERV, press **Aggiungi un'immagine**, take a photo of a label, and press **Invia**.
   - The photo stands upright and Misato reads the label.
8. On Telegram send a photo to the bot with the caption "cosa vedi?".
9. On Telegram send a screenshot **as a file**. Small text reads better this way, because Telegram makes a photo smaller.

## What to tell the agent

For each of 3, 5, 7, 8 and 9: right or wrong, and about how many seconds. To see where the pictures are:

```sh
ls -l ~/.nerv/chat-pictures
```

To keep them for fewer days, set `"chatPictureDays": 2` in `~/.nerv/config.json` and restart NERV.
