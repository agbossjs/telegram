---
section: Fixed
issue: 8
---

**Answers find their card on an application that masks phones, and a missing input can be answered** (agbossjs/telegram#8, agbossjs/agboss#1520, #1571, #1628): a pause is looked up with the core's `findChannelPauses`, which gives its card's reference as it was sent. `app.listPauses` masks it by the PII policies, and the id of a group reads like a phone number, so no tap or reply was ever taken there. Give the webhook and the poller the application itself, not a wrapper of it. The card of `HoldMissingInputTask` tells what each field means and what the core reads as an answer (`expectedReply`), and a reply that cannot be read is answered with it. The README binds the settings and the options as subclasses: `provide(TelegramSettings, new TelegramSettings(…))`, which it showed, is refused by the core. A test runs the channel, the webhook and a worker on a real application. Needs the core of agbossjs/agboss#1815.
