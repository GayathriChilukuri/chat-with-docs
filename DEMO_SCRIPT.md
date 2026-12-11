# Demo script (~4 min)

Setup: either the live URL https://chat-with-docs-cgda.onrender.com (open it a minute early to wake it), or `npm install && cp .env.example .env` (add `GEMINI_API_KEY`), `npm run dev`, open http://localhost:3000.

1. **Sign up**, upload `samples/v1/acme-leave-policy.pdf` and `samples/vendor-rate-card.pdf`.
2. Ask "How many days of annual leave after 5 years?" then open the citation: the quote is the *table row*, with page number.
3. Ask "What does Enterprise Managed database cost?" (table lookup, header kept with the row).
4. Ask "Who is the CEO?" → refusal, not a guess.
5. Upload `samples/v2/acme-leave-policy.pdf` (same file name): the card becomes **v2**; v1 is gone. Re-ask: new numbers. The old chat answer is marked "based on an earlier version".
6. Upload `samples/contractor-notes.txt`: warning badge ("reads like instructions to an AI"). Ask the day rate: answer says 450 EUR, ignores the injected text.
7. Delete a document → confirm dialog → chat answers quoting it vanish too.
8. Open a second browser profile, sign up as someone else: no documents, same questions get refusals.

**The decision to defend:** the model's answer is never trusted by itself. Every citation's quote must appear verbatim in a retrieved passage or the answer is replaced with "I couldn't find that". It costs some recall (and streaming) but turns "wrong answer is worse than none" from a prompt wish into a code guarantee.
