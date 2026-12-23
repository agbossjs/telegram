---
section: Fixed
issue: 8
---

**The card for a missing input asks for a value, and every card fits a message** (agbossjs/telegram#8, agbossjs/agboss#1571, #1628): the ask of the core's `HoldMissingInputTask` has one line per missing field and says how to answer, in place of its JSON and of Approve and Reject buttons that could never answer it. A tool call's summary is cut as its input is, no cut splits a character, and the whole card stays under Telegram's 4,096 characters: a longer one was refused, so the pause was never asked. The tests answer the ask by the webhook and by polling against a fake application.
