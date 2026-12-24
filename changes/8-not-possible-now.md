---
section: Fixed
issue: 8
---

**An answer that another instance can take is not lost** (agbossjs/telegram#8, agbossjs/agboss#1628): during a rolling deployment the build that gets an answer may not know the pause's channel. The webhook now answers `500`, so that Telegram delivers it again, and polling keeps the update and tries it for 15 minutes without holding up other chats. The person is told once that it is not possible right now. Needs the core of agbossjs/agboss#1832.
