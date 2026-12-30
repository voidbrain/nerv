# One NERV app on the iPhone (F-130)

Status: **proposed**, 2026-12-30. Nothing is built. One question to the owner is open: [the seven days](#question-for-the-owner-the-seven-days).

The owner, 2026-12-30, on "The new NERV app" of his [list](../acceptance/owner-list-2026-12-30.md#sitting-phone): "The new NERV app. no we added another app for mosaico, that can incorportate the iphone pwa app so we have only one."

So NERV's web app is not installed on his iPhone as a second icon. The iPhone app made for the Mosaico (repository nerv-mosaico, private; Capacitor 9) shows NERV's pages too. Other phones, tablets and browsers keep the web app as it is, with its own installation and its notifications.

## In plain words

- One icon, NERV: your pages, and the Mosaico's page beside them.
- The pages still come from the Mac, so an update of NERV needs no new app.
- You type the code once. The sign-in stays on the phone and can be withdrawn in Settings, as today.
- With the app closed, NERV's alerts come on Telegram, as today. A Mosaico nearby can also make the phone speak.

## How the pages get in

- **A second view inside the app, not the app's own page.** Capacitor can load an outside address as its own page, but its documentation says of `server.url` and of `server.allowNavigation`: "This is not intended for use in production" [1]. Such a page would also reach the app's Bluetooth and position. NERV's pages get a plain view of their own, with no way to either.
- **One address only:** NERV's name on the owner's private network (Tailscale), with its real certificate, at home and away. NERV itself goes on listening only to its own Mac. A way in over the home network without Tailscale would be a new door with its own security review; it is not proposed. Any other link opens in Safari.
- **Sign-in that lasts:** the view uses the persistent store, which keeps its data on disk [2]. WebKit deletes what a page keeps after seven days without a touch on that site [3]; whether that reaches this view is not known, so it is tried. If it does, the credential moves to the iPhone's Keychain.
- **When NERV does not answer** the app says it in its own words: the Mac is asleep or off, or Tailscale is off. The Mosaico's page goes on working.

## What a page inside an app cannot do

| Today in the web app | Inside the app | What takes its place |
|---|---|---|
| Notifications with the app closed | No. Apple names web push for web apps on the Home Screen and for Safari on the Mac, not for a view inside an app [4] | Telegram, as today when no device is subscribed (F-004-T09). Nothing to build |
| An app's own push, in its place | Not with a free account: Apple's table gives Push notifications to paid members only [5], and Capacitor's guide says the same [6] | Only with the paid programme |
| Opening without a connection (F-254) | Not at first: the page's worker needs an extra setting in the app, which also limits what Capacitor may do [1][7] | The app says that NERV is not there. Tried later, if it is missed |
| Add to Home Screen, Notifications on this device | Have no meaning there | The page knows that it is in the app and hides them |

## Alerts while the app is closed

1. **Telegram**, as today: it needs nothing from the phone's app and works everywhere. It stays the one that must arrive.
2. **Through the Mosaico**, when it is on and near. It already asks NERV for its state and is already connected to the app over Bluetooth. When something new waits it tells the app; iOS wakes the app for about ten seconds [8], and the app shows a notification of its own. That needs no push and no paid account: background Bluetooth is open to free accounts [5].
   - iOS starts the app again when it was removed from memory or crashed, not when the owner closed it by swiping it away [9]. So it is a help, never the only way.
   - The notification says "Something waits in NERV", never what.
3. An alert seen on one way is not repeated on the other where NERV can know it.

## The seven days

With a free account an app installed from Xcode stops opening seven days after it was signed: "Provisioning profiles that enable apps to be installed on a device will expire 7 days from issuance. You'll need to rebuild and reinstall your app to your device after expiration" [10]. With one app for everything, that day the radar in the field stops too, not only NERV's pages.

**Renewing by itself.** Xcode's own command can renew the signature without its window (`xcodebuild -allowProvisioningUpdates`; it needs the account signed in to Xcode [11]) and `xcrun devicectl device install app` puts the app on a paired iPhone. A job on the Mac could do both every second day when the phone is near. Not tried yet: that it works over Wi-Fi, with the phone locked, and with a free account for weeks. The app shows the days that are left, and says so two days before the end.

## Question for the owner: the seven days

How does the one app stay alive?

| | What it means | Cost |
|---|---|---|
| **A. Free, renewed by the Mac** | Works while the phone meets the Mac at least once a week. After a longer trip the app does not open until it does | About 3 hours of an agent's work; nothing else |
| **B. Apple's paid programme** | No seven days, and NERV can send real notifications to the closed app | 99 USD a year [12], and about 4 hours for the notifications |
| **C. By hand** | You install it again from Xcode each week | Nothing, and it will be forgotten |

**Recommended: A first**, because it costs nothing and is easy to leave. Go to B the first time the app is dead when you need it, or before a trip of more than five days. The work for A on the page and the sign-in is not lost with B.

## Security review (F-130-T54)

Reviewed 2026-12-30 by a reviewer in a fresh context, not the page's author, on the four points of the step. Verdict: **the plan holds, with the eight findings below, each answered in the page**. The answers become acceptance for F-130-T55 to F-130-T58.

| # | Point | Finding | Answer |
|---|---|---|---|
| 1 | Inner view | A second view is only separate if the app's bridge is not put into it | The NERV view is a plain web view: no Capacitor bridge, no script handler, no plugin. A page in it has no call into the app at all, so Bluetooth and position are out of reach by construction. A test loads a page in the view and asserts that no bridge object exists |
| 2 | Inner view | A page may open a window, or follow a redirect, to another site and then sit inside the app | The view's navigation check allows only the one address (point 3); every other address, in the same view or a new window, goes to Safari. No file, `data:` or `javascript:` address is loaded. Camera, microphone and position requests from the page are refused |
| 3 | One address | A name on the private network can still be answered by another machine if the name or its certificate is wrong | The view accepts the name with its certificate checked by the system, and never a bypass for an invalid one. Plain HTTP is refused. The name is fixed in the app's build, not typed or fetched. NERV keeps listening only to its own Mac |
| 4 | Kept sign-in | A lost or stolen phone keeps its sign-in until someone withdraws it | Withdrawing in Settings ends the sign-in on the Mac (the server forgets it), so it fails at once on the phone as well. The app then also empties the view's stored data. The page says that withdrawing is the way to lock out a lost phone |
| 5 | Kept sign-in | If the credential moves to the Keychain (the seven days) it could be read by another app or backed up | The item is kept for this device only, readable after the first unlock, never in a backup, and in no shared group. The Mosaico's page cannot read it |
| 6 | The Mosaico's words | Any Bluetooth device in range can imitate the Mosaico | The Bluetooth message is only a wake-up: it carries no address, text or command. The app reacts by asking NERV itself, over the one address, and shows a notification with fixed words only. A forged message can cost a fake "Something waits", nothing more. It is rate-limited to one notification in a few minutes |
| 7 | The Mosaico's words | The Mosaico's page runs in the app with the app's powers, beside NERV's | The two views share nothing: no common message channel, no common storage. The app never passes the Mosaico's data into the NERV view, nor the other way |
| 8 | Alerts | A notification on a locked phone shows its words to anyone | "Something waits in NERV" is the only text, as the page already says; the app's preview on the lock screen shows nothing else. The view's picture in the app switcher is hidden when the app goes to the background |

What this review did not cover: the code, which does not exist; the seven-day renewal job (it needs the account signed in on the Mac: its own review before it is built if the owner chooses A); Apple's behaviour, which is taken from the sources below.

## Steps

In NERV: F-130-T54 to F-130-T58, then the owner's try, F-130-T46. In nerv-mosaico: docs/PLAN.md, "One NERV app". The app's part comes to about 8.5 hours without the renewal.

## Sources

Read on 2026-12-30. [1] [Capacitor, configuration](https://capacitorjs.com/docs/config). [2] [WKWebsiteDataStore.default()](https://developer.apple.com/documentation/webkit/wkwebsitedatastore/default()). [3] [WebKit, tracking prevention](https://webkit.org/tracking-prevention/), "7-Day Cap on All Script-Writeable Storage". [4] [Apple, web push](https://developer.apple.com/documentation/usernotifications/sending-web-push-notifications-in-web-apps-and-browsers). [5] [Apple, supported capabilities on iOS](https://developer.apple.com/help/account/reference/supported-capabilities-ios/). [6] [Capacitor, push notifications](https://capacitorjs.com/docs/guides/push-notifications-firebase). [7] [WebKit, app-bound domains](https://webkit.org/blog/10882/app-bound-domains/). [8] [Apple, Core Bluetooth in the background](https://developer.apple.com/library/archive/documentation/NetworkingInternetWeb/Conceptual/CoreBluetooth_concepts/CoreBluetoothBackgroundProcessingForIOSApps/PerformingTasksWhileYourAppIsInTheBackground.html), an archived page. [9] [Apple, TN3115](https://developer.apple.com/documentation/technotes/tn3115-bluetooth-state-restoration-app-relaunch-rules); its newest note, for iOS 26 and later, limits the start after such a stop to apps that set the accessory up with AccessorySetupKit, which this app does not use. [10] [Apple, memberships](https://developer.apple.com/support/compare-memberships/). [11] The manual page of `xcodebuild`, Xcode 27.1. [12] [Apple, enrolment](https://developer.apple.com/support/enrollment/).
