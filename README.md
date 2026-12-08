# Open Brain — Student Edition

A personal AI knowledge base you actually own. Write down thoughts, ideas, notes,
links and transcripts. They save to your own Supabase database, and later you
can search them from your phone, from Telegram, or from inside Claude.

**This repo is a starting point, not a finished product. Fork it and make it yours.**

---

## What you need before starting
- A GitHub account
- A Vercel account (free at [vercel.com](https://vercel.com); sign in with GitHub)
- A Supabase account (free at [supabase.com](https://supabase.com))
- About 30–45 minutes for the first working version. The full course takes 8–15 hours.

## Start here

### The coached way (recommended)
The [curriculum/](curriculum/) folder has eight lessons, Level 0 to Level 7.
Each one is a prompt that you paste into Claude, and Claude walks you through it.
Do them in order.

| Level | You build |
|---|---|
| [0 — Setup](curriculum/Level-0-Setup.md) | Your computer and accounts |
| [1 — Build](curriculum/Level-1-Build.md) | The web app, deployed and saving to your database |
| [2 — Feed](curriculum/Level-2-Feed.md) | Logins, voice, YouTube, PDFs, links, search, and installing it on your phone |
| [3 — Telegram](curriculum/Level-3-Telegram.md) | A Telegram bot: your first code running in the cloud |
| [4 — MCP](curriculum/Level-4-MCP.md) | Claude reads your brain directly, through MCP |
| [5 — Agents](curriculum/Level-5-Agents.md) | Automatic tagging and a weekly digest |
| [6 — Connect](curriculum/Level-6-Connect.md) | Search by meaning, and a graph that connects your ideas |
| [7 — Retrieve](curriculum/Level-7-Retrieve.md) | Hybrid search, chunking, and a backfill |

If you'd rather not use the lessons, paste [STUDENT-PROMPT.md](STUDENT-PROMPT.md)
into claude.ai and Claude will coach you through Level 1 alone.

### The short version (Level 1 only)
1. Fork this repo to your own GitHub.
2. Create a Supabase project. Open **SQL Editor**, paste in all of
   [migration.sql](migration.sql), and click **Run**.
3. In Supabase, go to **Settings → API**. Copy your project URL and anon key
   into [config.js](config.js).
4. In Vercel, click **Add New → Project**, import your fork, and click
   **Deploy**. No build settings are needed; it's plain HTML.
5. Open the URL Vercel gives you (something like `your-project.vercel.app`) and
   save your first thought.

After that, every push to GitHub updates your live site automatically, usually
within a minute. Your dashboard is at the same address with `/dashboard.html`
on the end.

### Something broke?
[curriculum/TROUBLESHOOTING.md](curriculum/TROUBLESHOOTING.md) helps you find
the problem from what you're seeing: a paused project, a save that fails, search
that finds nothing, missing tags, or a Telegram bot that doesn't answer.

---

## How it fits together

```
 index.html (Vercel) ───────┐
 Telegram bot ──────────────┤
 Claude / ChatGPT (MCP) ────┼──►  Supabase  "thoughts" table
                            │          │
                            │          │ database webhook on every new row
                            │          ▼
                            │    enrich-thought ──┐
 pg_cron, every Sunday ─────┴──► weekly-digest ───┼──► call-llm ──► your AI provider
                                                  │    (gateway)
```

The web app talks to Supabase directly from the browser. Everything else runs
as a **Supabase Edge Function**, which is a small TypeScript program hosted by
Supabase. The two AI agents never call an AI company directly. They send every
request through `call-llm`, so switching AI providers means changing one setting.

---

## Files

### The web app (Levels 1–2)
| File | What it is |
|---|---|
| [index.html](index.html) | The capture app: type, paste, record, upload |
| [dashboard.html](dashboard.html) | Stats, an activity heatmap, categories, tags, a searchable feed, and a chat with your brain |
| [config.js](config.js) | Your Supabase URL and anon key. Your first edit goes here |
| [migration.sql](migration.sql) | Run once in Supabase to create the `thoughts` table |
| [manifest.json](manifest.json), [sw.js](sw.js) | Let you install the app on your phone's home screen |
| [STUDENT-PROMPT.md](STUDENT-PROMPT.md) | A single Claude coaching prompt for Level 1 |

### Edge functions (Levels 3–5), in [supabase/functions/](supabase/functions/)
| Function | Level | What it does | Secrets it needs |
|---|---|---|---|
| [telegram-bot](supabase/functions/telegram-bot/index.ts) | 3 | Saves your messages. `/search word` or `?word` searches; `/recent` shows your last 5 | `TELEGRAM_BOT_TOKEN`, `ALLOWED_CHAT_ID` |
| [open-brain-mcp](supabase/functions/open-brain-mcp/index.ts) | 4 | MCP server with three tools: `search_thoughts`, `list_recent`, `add_thought` | `MCP_ACCESS_KEY`, and optionally `CHATGPT_ACCESS_KEY` |
| [call-llm](supabase/functions/call-llm/index.ts) | 5 | The AI gateway. All agent AI requests go through it | `AGENT_SECRET`, `LLM_PROVIDER`, `LLM_MODEL`, and your provider's API key |
| [enrich-thought](supabase/functions/enrich-thought/index.ts) | 5 | Adds tags, a category and a one-line summary to each new thought | `AGENT_SECRET` |
| [brain-chat](supabase/functions/brain-chat/index.ts) | 5+ | Powers the dashboard chat. Finds related notes, asks the AI through `call-llm`, and returns the reply with its sources | `CHAT_ACCESS_KEY`, `AGENT_SECRET`, and optionally `CHAT_MODEL` |
| [weekly-digest](supabase/functions/weekly-digest/index.ts) | 5 | Every Sunday, summarizes your week and saves it as a `digest` thought | `AGENT_SECRET`, and optionally `RESEND_API_KEY`, `DIGEST_EMAIL_TO`, `DIGEST_EMAIL_FROM`, `DIGEST_TIMEZONE` |

Supabase provides `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY` to every
function automatically. You add everything else yourself under
**Edge Functions → Secrets**.

To deploy a function, use the
[Supabase CLI](https://supabase.com/docs/guides/cli):

```bash
npx supabase functions deploy <function-name> --project-ref <your-project-ref>
```

Two functions are called by outside services that can't send a Supabase login
token, so deploy them with `--no-verify-jwt`. They check their own secret
instead:

- `telegram-bot`, which Telegram calls
- `open-brain-mcp`, which Claude and ChatGPT call
- `brain-chat`, which the dashboard calls with your chat password

## The dashboard and chat
Open `dashboard.html` on your live site, or use the **📊 Dashboard** link in
the app. The stats and feed work right away. The chat needs the Level 5
gateway (`call-llm`) and one more function:

```bash
npx supabase secrets set CHAT_ACCESS_KEY=make-up-a-password
npx supabase functions deploy brain-chat --no-verify-jwt --project-ref <your-project-ref>
```

Then type the same password into the chat panel. It is stored only in your
browser and is never written into the code.

For each message, the chat sends the AI three kinds of notes: ones you pinned
from the feed (📌), ones that match your words, and your newest ones. Replies
cite them as `[P1]`, `[N2]` or `[R3]`; click a citation to open that note.
**Save to brain** saves the whole conversation as a single thought. The
enrichment agent then tags it like anything else, so later conversations can
find it. If you keep talking after saving, the button changes to **Update saved
copy**.

To use a bigger model for chat than for your agents, set `CHAT_MODEL` (for
example `claude-sonnet-5-5`).

### Choosing an AI provider
`call-llm` reads `LLM_PROVIDER` from your secrets:

| `LLM_PROVIDER` | Also needs |
|---|---|
| `anthropic` (default) | `ANTHROPIC_API_KEY` |
| `openai` | `OPENAI_API_KEY` |
| `gemini` | `GEMINI_API_KEY` |
| `openai-compatible` (OpenRouter, Groq, local Ollama) | `LLM_BASE_URL`, and `LLM_API_KEY` if your provider requires one |

Set `LLM_MODEL` to a model name from your provider. If you leave it unset, it
defaults to `claude-haiku-5-5`.

### Database changes after Level 1
`migration.sql` only creates the Level 1 table: `id`, `content` and
`created_at`. Later levels add more columns as you go. For example, Level 2
adds `user_id` and `metadata`, Level 5 adds `tags`, `category`, `summary` and
`enriched_at`, and Level 6 adds `embedding`. The agents in Level 5 **will fail**
if you deploy them before running that level's SQL.

---

## Security: read this

**Your anon key is meant to be public.** It lives in `config.js`, which anyone
can read on GitHub and on your live site. Supabase designed it for that.

**But the anon key only stays safe if Row Level Security (RLS) is set up
properly, and at Level 1 it isn't.** `migration.sql` turns on RLS and then adds
a temporary rule that allows everything. Until you finish Level 2, anyone with
your URL can read, edit or delete every thought. **Don't save anything private
until Level 2 adds logins.**

Keep these secret, and never put them in code or commit them:
- your **service role key**, which bypasses RLS completely
- `AGENT_SECRET`, `MCP_ACCESS_KEY`, `CHATGPT_ACCESS_KEY`
- your Telegram bot token and AI provider API keys

Store all of these in Supabase secrets. Your `.gitignore` already excludes
`.env` files.

---

## Want the finished version instead?
[Open Brain Express](https://github.com/King-Tuerto/open-brain-express) is the
same system, already written, and Claude Code installs it for you. This repo is
for learning to build it yourself. If you get stuck, the curriculum README
links to the working version of each piece, so you can compare it with yours.
