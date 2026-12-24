---
section: Fixed
issue: 8
---

**A person is told what the pause waits for** (agbossjs/telegram#8, agbossjs/agboss#1628): the explanation under a reply that cannot be read names the format (`a plain value: <whole number>`), and it was sent as HTML with the `<` as it is. Telegram refuses such a message, so nobody saw it. Every text for a person is now escaped, as the cards were already.
