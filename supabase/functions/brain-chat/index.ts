// =====================================================================
// brain-chat — talk to your Open Brain from the dashboard
//
// The dashboard sends the conversation so far. This function:
//   1. Checks the request carries your CHAT_ACCESS_KEY.
//   2. Gathers context: thoughts you pinned in the dashboard, thoughts
//      matching your latest message, and your newest thoughts.
//   3. Sends the conversation + those notes to the AI through the
//      call-llm gateway, so it works with whatever provider you chose.
//   4. Returns the reply and the notes it used as sources.
//
// Secrets:
//   CHAT_ACCESS_KEY  (required) a password you make up. You type it into
//                    the dashboard once; it is stored only in your browser.
//   CHAT_MODEL       (optional) a model for chat only, e.g. a bigger model
//                    than the one your agents use. Must match LLM_PROVIDER.
//   AGENT_SECRET     (already set in Level 5) lets this talk to call-llm.
//
// Deploy with:  npx supabase functions deploy brain-chat --no-verify-jwt
// (The browser can't send a Supabase login, so this checks its own key.)
// =====================================================================

import { createClient } from "npm:@supabase/supabase-js@2";

type ChatMessage = { role: "user" | "assistant"; content: string };
type Thought = {
  id: string;
  content: string;
  created_at: string;
  summary?: string | null;
  category?: string | null;
  tags?: string[] | null;
};

const MAX_MESSAGES = 30;        // only the latest turns are sent to the AI
const MAX_MESSAGE_CHARS = 8000; // per message
const MAX_NOTE_CHARS = 1500;    // per note given to the AI as context
const MAX_PINNED = 5;
const RECENT_COUNT = 6;          // newest notes, so "what's new?" questions work

const STOPWORDS = new Set(
  ("a an and are as at be but by can could did do does for from had has have how i if in into is it its " +
    "just me my of on or our so than that the their them then there these they this to was we were what " +
    "when where which who why will with would you your about tell know think remember saved did any some " +
    "please show find give").split(" "),
);

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Access-Control-Allow-Headers": "authorization, content-type, apikey, x-client-info, x-chat-key",
};

function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}

const supabase = createClient(
  Deno.env.get("SUPABASE_URL")!,
  Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
);

// ---------- Which columns does this brain have? ----------
// Level 5 adds summary/category/tags. Earlier brains only have content.
let richColumns: boolean | null = null;
async function columns(): Promise<string> {
  if (richColumns === null) {
    const { error } = await supabase.from("thoughts").select("summary, category, tags").limit(1);
    richColumns = !error;
  }
  return richColumns
    ? "id, content, created_at, summary, category, tags"
    : "id, content, created_at";
}

// ---------- Find notes related to the question ----------
function keywords(text: string): string[] {
  const seen = new Set<string>();
  for (const raw of text.toLowerCase().split(/\s+/)) {
    const w = raw.replace(/[^\p{L}\p{N}'-]/gu, "").replace(/^['-]+|['-]+$/g, "");
    if (w.length > 2 && !STOPWORDS.has(w)) seen.add(w);
  }
  return [...seen].slice(0, 8);
}

async function searchNotes(query: string): Promise<Thought[]> {
  const words = keywords(query);
  if (words.length === 0) return [];

  const cols = await columns();
  const filter = words
    .flatMap((w) => richColumns ? [`content.ilike.*${w}*`, `summary.ilike.*${w}*`] : [`content.ilike.*${w}*`])
    .join(",");

  const { data, error } = await supabase
    .from("thoughts")
    .select(cols)
    .or(filter)
    .order("created_at", { ascending: false })
    .limit(40);
  if (error) throw new Error(`Search failed: ${error.message}`);

  // Rank: notes matching more of the words come first.
  const scored = ((data ?? []) as unknown as Thought[]).map((t) => {
    const hay = `${t.content} ${t.summary ?? ""} ${(t.tags ?? []).join(" ")}`.toLowerCase();
    const score = words.reduce((n, w) => n + (hay.includes(w) ? 1 : 0), 0);
    return { t, score };
  });
  scored.sort((a, b) => b.score - a.score);
  return scored.slice(0, 8).map((s) => s.t);
}

async function recentNotes(): Promise<Thought[]> {
  const { data, error } = await supabase
    .from("thoughts")
    .select(await columns())
    .order("created_at", { ascending: false })
    .limit(RECENT_COUNT);
  if (error) throw new Error(`Loading recent notes failed: ${error.message}`);
  return (data ?? []) as unknown as Thought[];
}

async function pinnedNotes(ids: unknown): Promise<Thought[]> {
  if (!Array.isArray(ids)) return [];
  const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  const clean = ids.map(String).filter((id) => uuid.test(id)).slice(0, MAX_PINNED);
  if (clean.length === 0) return [];
  const { data, error } = await supabase.from("thoughts").select(await columns()).in("id", clean);
  if (error) throw new Error(`Loading pinned notes failed: ${error.message}`);
  return (data ?? []) as unknown as Thought[];
}

// ---------- Talk to the gateway ----------
async function callLLM(prompt: string, systemPrompt: string): Promise<{ text: string; model: string }> {
  const chatModel = Deno.env.get("CHAT_MODEL");
  const res = await fetch(`${Deno.env.get("SUPABASE_URL")}/functions/v1/call-llm`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-agent-secret": Deno.env.get("AGENT_SECRET") ?? "",
    },
    body: JSON.stringify({ prompt, systemPrompt, maxTokens: 2000, ...(chatModel ? { model: chatModel } : {}) }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`call-llm returned ${res.status}: ${data?.error ?? "unknown error"}`);
  return { text: String(data.text ?? ""), model: String(data.model ?? "") };
}

function formatNote(t: Thought, label: string): string {
  const date = new Date(t.created_at).toISOString().slice(0, 10);
  const meta = [t.category, ...(t.tags ?? [])].filter(Boolean).join(", ");
  const body = t.content.length > MAX_NOTE_CHARS ? t.content.slice(0, MAX_NOTE_CHARS) + " […]" : t.content;
  return `[${label}] ${date}${meta ? ` (${meta})` : ""}\n${body}`;
}

const SYSTEM_PROMPT = `You are the user's thinking partner, built into their personal knowledge base, "Open Brain".
You are given notes from their brain that may relate to the conversation.

- Notes are labelled P (pinned by the user: focus on these), N (found by searching for the user's words)
  and R (their most recent notes, for questions about what's new or recent).
- Use the notes when they're relevant, and cite them inline like [N1] or [P2] or [R3].
- If the notes don't cover something, say so plainly, then answer from general knowledge.
- Never invent notes or claim they saved something that isn't shown to you.
- Be warm, direct and concise. Use Markdown (short paragraphs, bullet lists, **bold**) when it helps.
- Reply with only your next message in the conversation. Do not prefix it with "Assistant:".`;

// ---------- The handler ----------
Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (req.method !== "POST") return json({ error: "Use POST" }, 405);

  const key = Deno.env.get("CHAT_ACCESS_KEY");
  if (!key) return json({ error: "CHAT_ACCESS_KEY is not set in Supabase secrets." }, 500);
  if (req.headers.get("x-chat-key") !== key) return json({ error: "Wrong chat key" }, 401);

  let body: { messages?: unknown; pinned?: unknown };
  try {
    body = await req.json();
  } catch {
    return json({ error: "Body must be JSON" }, 400);
  }

  const messages: ChatMessage[] = (Array.isArray(body.messages) ? body.messages : [])
    .filter((m): m is ChatMessage =>
      !!m && (m.role === "user" || m.role === "assistant") && typeof m.content === "string" && m.content.trim() !== ""
    )
    .slice(-MAX_MESSAGES)
    .map((m) => ({ role: m.role, content: m.content.slice(0, MAX_MESSAGE_CHARS) }));

  const last = messages[messages.length - 1];
  if (!last || last.role !== "user") return json({ error: "The last message must be from the user." }, 400);

  try {
    const [pinned, found, latest] = await Promise.all([
      pinnedNotes(body.pinned),
      searchNotes(last.content),
      recentNotes(),
    ]);
    const used = new Set(pinned.map((p) => p.id));
    const related = found.filter((t) => !used.has(t.id) && used.add(t.id));
    const recent = latest.filter((t) => !used.has(t.id) && used.add(t.id));

    const noteBlocks = [
      ...pinned.map((t, i) => formatNote(t, `P${i + 1}`)),
      ...related.map((t, i) => formatNote(t, `N${i + 1}`)),
      ...recent.map((t, i) => formatNote(t, `R${i + 1}`)),
    ];
    const notesText = noteBlocks.length
      ? noteBlocks.join("\n\n---\n\n")
      : "(No matching notes were found for this message.)";

    const transcript = messages
      .map((m) => `${m.role === "user" ? "USER" : "ASSISTANT"}:\n${m.content}`)
      .join("\n\n");

    const prompt =
      `NOTES FROM THE USER'S BRAIN (P = pinned, N = search matches, R = most recent):\n\n${notesText}\n\n` +
      `=====\n\nCONVERSATION SO FAR:\n\n${transcript}\n\n=====\n\nWrite the assistant's next reply.`;

    const { text, model } = await callLLM(prompt, SYSTEM_PROMPT);
    const reply = text.replace(/^\s*ASSISTANT:\s*/i, "").trim();

    const source = (t: Thought, label: string) => ({
      label,
      id: t.id,
      created_at: t.created_at,
      snippet: (t.summary || t.content).replace(/\s+/g, " ").slice(0, 160),
    });

    return json({
      reply,
      model,
      sources: [
        ...pinned.map((t, i) => source(t, `P${i + 1}`)),
        ...related.map((t, i) => source(t, `N${i + 1}`)),
        ...recent.map((t, i) => source(t, `R${i + 1}`)),
      ],
    });
  } catch (err) {
    console.error("brain-chat failed:", err);
    return json({ error: String((err as Error)?.message ?? err) }, 502);
  }
});
