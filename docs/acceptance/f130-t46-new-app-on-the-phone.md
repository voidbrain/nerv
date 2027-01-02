# F-130-T46: the new app on the phone

> **Do not follow this page.** On 2026-12-30 the owner chose one app: the one made for the Mosaico takes NERV's pages in ([one iPhone app](../decisions/one-iphone-app.md)). These steps install the web app as a second icon; they are written again when the one app is there. They still describe the web app on another device.

Owner steps for [F-130](../work/records/F-130.md) (step F-130-T46), about 15 minutes. The old app stays on the phone until step 6 has worked. You need the Mac NERV runs on and the iPhone on the same tailnet.

## 1. Mac: show the QR

```bash
nerv open --phone --qr
```

Expected: a QR and a code, good for 10 minutes.

## 2. iPhone: install the new app

Scan the QR with the camera and tap the link. Safari shows the same code and how many minutes are left. Then Share, Add to Home Screen, Add.

If the page says that the code ran out, run step 1 again and scan the new QR.

## 3. iPhone: sign in

Open the new NERV icon, type the code, Sign in. Expected: Home shows.

## 4. iPhone: notifications

Turn on **Notifications on this device** (in Italian: **Notifiche su questo dispositivo**), then Allow.

## 5. iPhone: ask for a reminder

In the new app's chat write:

```text
ricordami tra 2 minuti: prova
```

Close the app and wait.

## 6. iPhone: the notification

Expected: it comes after about 2 minutes, and a tap on it opens the new app. While both apps are on the phone it may come twice, once from each. After 15 minutes nothing has come on Telegram.

## 7. iPhone: delete the old app

Only when step 6 worked: delete the old NERV icon.

Tell the agent "ok", or which step went wrong and what you saw. Your words and the day are recorded in F-130-T46.
