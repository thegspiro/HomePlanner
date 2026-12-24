# The AI helper

The planner works fully without an AI. With one, it can write study questions for the Remembrall ("Generate a set") and a short summary at the top of the morning slip.

Set it up at the **Keeper's Desk, Connections, AI helper**. One AI is in use at a time, and you can switch whenever you like:

| AI | Where it runs | What you enter |
|---|---|---|
| Ollama | Your own computer | Its address (port 11434 unless you changed it) and a model |
| LM Studio | Your own computer | Its address (port 1234 unless you changed it) and a model |
| Claude | Anthropic, which charges for each use | An API key |

Nothing is written until you tick it under **What it helps with**. **Test** asks the model for one small question and checks that the answer comes back in the form the planner reads.

## Ollama or LM Studio

The planner's server makes the request, not your phone or browser. So the address is the AI computer's address on your network, such as `http://192.168.1.20:11434`. When the planner runs in Docker, `localhost` means the container itself and will not work.

Both programs listen only to their own computer until you say otherwise:

- **Ollama:** set the environment variable `OLLAMA_HOST=0.0.0.0` for Ollama and restart it.
- **LM Studio:** in the Developer tab, start the server and turn on **Serve on Local Network**.

Anyone on your network can then use that AI, so keep it off the internet. The card has no field for a password, so leave LM Studio's own authentication off.

The model must be able to answer in a fixed JSON form. Test tells you when it can't. Very small models often can't.

## Claude

The key is sealed in the database, so `BURROW_SECRET_KEY` must be set in `.env` first. The page never shows a saved key again. Study questions send the text of the card you are adding. The morning summary sends what that person's slip prints.

## The morning summary

1. On the AI helper's card, tick **Morning summary**.
2. At the Keeper's Desk, Daily printout, open **More** for each person who wants it and turn on **Summary**. The slip shown there has today's.

It prints as **YOUR DAY**, first on the slip, in up to three sentences. The full lists still print under it, and they are the ones to trust: an AI can get a detail wrong.

- The helper is told only what that person's slip prints (the sections that are on), without their name. The activity log records that it was asked, not the text.
- It is written about ten minutes before the print time. If the AI is off, slow or fails, the slip prints on time without the summary.
- If the calendar, the tasks or the forecast changes after it was written, it is left off, because it could contradict the lists. That is also why a slip printed later in the day usually has none.

## What stays where

- With Ollama or LM Studio, nothing is sent to Anthropic, even when the local AI is off or fails.
- Moving from a local AI to Claude turns everything under **What it helps with** off, so that nothing leaves the house until you tick it again.
- A `BURROW_ANTHROPIC_KEY` in `.env` keeps writing study questions, and only those, until the card is set up. After that it is not read. Removing the helper brings it back into use.
- Card pictures are separate: they use `BURROW_GEMINI_KEY` or `BURROW_OPENAI_KEY` in `.env`.
- Backups carry the setup (`ai-helper.json`) but never the key.
