# F-152-T10: the phone push line with a subscribed phone

Owner check, about 5 minutes. The agent check F-152-T07 saw this line only with no phone subscribed.

1. On the phone, open the NERV app from the Home Screen, then Settings → Notifications.
   Expected: "On: this device is subscribed". If not, tap **Enable notifications** and **Allow**.
2. On the Mac running NERV, paste:
   ```zsh
   nerv remind "Push line test" "$(date -v+1M +%Y-%m-%dT%H:%M:00%z | sed -E 's/([0-9]{2})([0-9]{2})$/\1:\2/')"
   ```
   Expected: within two minutes the notification arrives on the phone. Tap it.
3. On the phone, open `/dashboard/` of NERV-01 and scroll to the NERV-01 base card.
   Expected: under the Telegram lines, "Phone push · 1 device" (or your count) with the last delivery's result and time, and the last opened time (the tap in step 2).

Reply in chat:

```text
F-152 ok
```

or say what the line shows instead.
