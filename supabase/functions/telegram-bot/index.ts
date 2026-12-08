// Open Brain — Telegram bot (Supabase Edge Function)
import { createClient } from "npm:@supabase/supabase-js@2";

const TELEGRAM_BOT_TOKEN = Deno.env.get("TELEGRAM_BOT_TOKEN")!;
const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
const SUPABASE_SERVICE_ROLE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const ALLOWED_CHAT_ID = Deno.env.get("ALLOWED_CHAT_ID"); // your personal lock

const supabase = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY);

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

type Thought = { content: string; created_at: string };

const HELP = `🧠 Open Brain bot

• Send any message → saved to your brain
• /search word  (or  ?word) → find matching thoughts
• /recent → your last 5 thoughts`;

// Always answer Telegram with 200 so it never retries the same message
function ok() {
  return new Response(JSON.stringify({ ok: true }), {
    status: 200,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}

async function reply(chatId: number, text: string) {
  const safe = text.length > 4000 ? text.slice(0, 4000) + "…" : text; // Telegram max is 4096
  await fetch(`https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}/sendMessage`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ chat_id: chatId, text: safe }),
  });
}

function shorten(s: string, n = 300) {
  return s.length > n ? s.slice(0, n) + "…" : s;
}

function formatDate(iso: string) {
  return new Date(iso).toLocaleDateString("en-US", {
    month: "short", day: "numeric", year: "numeric", timeZone: "America/Los_Angeles",
  });
}

function formatList(rows: Thought[]) {
  return rows
    .map((r, i) => `${i + 1}. ${shorten(r.content)}\n    — ${formatDate(r.created_at)}`)
    .join("\n\n");
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (req.method !== "POST") return ok();

  let chatId: number | null = null;

  try {
    const update = await req.json();
    const message = update.message;
    if (!message) return ok(); // ignore edits, reactions, etc.
    chatId = message.chat.id as number;

    // 🔒 Lock: only respond to YOU
    if (!ALLOWED_CHAT_ID) {
      await reply(chatId,
        `🔒 Setup step: your chat ID is ${chatId}\n\nAdd it in Supabase → Edge Functions → Secrets as ALLOWED_CHAT_ID, then message me again.`);
      return ok();
    }
    if (String(chatId) !== ALLOWED_CHAT_ID.trim()) {
      await reply(chatId, "🔒 Sorry, this is a private bot.");
      return ok();
    }

    const text: string | undefined = message.text?.trim();
    if (!text) {
      await reply(chatId, "I can only save text messages right now. Try typing your thought out.");
      return ok();
    }

    // /start or /help
    if (/^\/(start|help)(@\w+)?$/i.test(text)) {
      await reply(chatId, HELP);
      return ok();
    }

    // /recent → last 5 thoughts
    if (/^\/recent(@\w+)?/i.test(text)) {
      const { data, error } = await supabase
        .from("thoughts")
        .select("content, created_at")
        .order("created_at", { ascending: false })
        .limit(5);
      if (error) throw error;
      await reply(chatId, data.length
        ? `🕒 Your last ${data.length} thoughts:\n\n${formatList(data)}`
        : "Your brain is empty so far.");
      return ok();
    }

    // /search word  or  ?word
    if (/^\/search(@\w+)?/i.test(text) || text.startsWith("?")) {
      const query = text.startsWith("?")
        ? text.slice(1).trim()
        : text.replace(/^\/search(@\w+)?/i, "").trim();
      if (!query) {
        await reply(chatId, "What should I search for? Example: /search bowling");
        return ok();
      }
      const escaped = query.replace(/[%_\\]/g, "\\$&");
      const { data, error } = await supabase
        .from("thoughts")
        .select("content, created_at")
        .ilike("content", `%${escaped}%`)
        .order("created_at", { ascending: false })
        .limit(5);
      if (error) throw error;
      await reply(chatId, data.length
        ? `🔎 Top matches for "${query}":\n\n${formatList(data)}`
        : `No thoughts found matching "${query}".`);
      return ok();
    }

    // Unknown command
    if (text.startsWith("/")) {
      await reply(chatId, `I don't know that command.\n\n${HELP}`);
      return ok();
    }

    // Everything else → save as a new thought
    const { error } = await supabase.from("thoughts").insert({ content: text });
    if (error) throw error;
    await reply(chatId, "✅ Saved to your brain");
    return ok();
  } catch (err) {
    console.error("telegram-bot error:", err);
    if (chatId) {
      try { await reply(chatId, "⚠️ Something went wrong. Check the function logs in Supabase."); } catch { /* ignore */ }
    }
    return ok();
  }
});