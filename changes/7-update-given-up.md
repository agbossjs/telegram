---
section: Fixed
issue: 7
---

**One update that always fails no longer stops the poller for everybody** (agbossjs/telegram#7, agbossjs/agboss#1628): Telegram serves at most 100 updates from the first unconfirmed one on, so once 99 more had come, no new answer arrived. When the batch behind a failing update is full and the store takes other answers, that update is given up: it is confirmed, logged as `telegram.update-given-up`, counted as `failed`, and the person is told to look at the card. While the store is down nothing is given up.
