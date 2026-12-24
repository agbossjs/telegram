---
section: Security
issue: 8
---

**Only what a person typed answers a pause** (agbossjs/telegram#8, agbossjs/agboss#1628): the card shows a line that would answer it, so a person who quoted it and asked a question could be taken to have answered with the quoted line. Block quotes, code blocks and the mention of the bot a reply opens with are now left out before the reply is read. A forwarded message, or one made by an inline bot, is never an answer, and neither is one with nothing typed left. Words that are struck out keep their marks (`~ORD-17~`), so the core does not take them for the value. A quote or a code block below the words may take them back, so such a reply is no answer. Write a value as plain text: one in a code block is not read. The person is told in both cases how to write the answer.
