---
section: Fixed
issue: 8
---

**An answer nobody can check now is tried again for five minutes, and never in silence** (agbossjs/telegram#8, agbossjs/agboss#1628, agbossjs/agboss#1614): during a rolling deployment the build that gets an answer may not know the pause's channel, and a `permitAnswer` or an interpreter may fail. The webhook answers `500`, so that Telegram delivers it again, and polling keeps the update without holding up other chats. The person is told once that the answer may still count. After five minutes an answer that still fails, for any reason, is acknowledged and logged as `telegram.answer-unconfirmed`, and the person is told that nobody could confirm it and to look at the card. No text says any more that such an answer was not recorded: it may be. While the store cannot be read at all, polling keeps every answer. Needs the core of agbossjs/agboss#1832.
