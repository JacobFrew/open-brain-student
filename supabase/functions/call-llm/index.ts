// =====================================================================
// call-llm — the LLM GATEWAY for Open Brain
//
// Every agent sends its AI requests HERE instead of calling an AI
// provider directly. This is the only file that knows which AI you use.
//
// To switch providers, change LLM_PROVIDER in Supabase secrets. Add the
// new provider's API key. No other code changes needed.
// (Also set LLM_MODEL to a model name from the new provider.)
//
// LLM_PROVIDER options:
//   anthropic          -> needs ANTHROPIC_API_KEY
//   openai             -> needs OPENAI_API_KEY
//   gemini             -> needs GEMINI_API_KEY
//   openai-compatible  -> needs LLM_BASE_URL (and LLM_API_KEY if required)
//                         works with OpenRouter, Groq, or a local Ollama server
//
// Security: this function spends your API credits, so it only answers
// requests that include the header  x-agent-secret: <your AGENT_SECRET>
// =====================================================================

type LlmRequest = {
  prompt: string;
  systemPrompt?: string;
  model?: string;
  maxTokens?: number;
};

function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function requireEnv(name: string): string {
  const value = Deno.env.get(name);
  if (!value) throw new Error(`Missing secret: ${name}. Add it in Supabase → Edge Functions → Secrets.`);
  return value;
}

// ---------- Anthropic (Claude) ----------
async function callAnthropic(req: LlmRequest, model: string, maxTokens: number): Promise<string> {
  const res = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: {
      "x-api-key": requireEnv("ANTHROPIC_API_KEY"),
      "anthropic-version": "2023-06-01",
      "content-type": "application/json",
    },
    body: JSON.stringify({
      model,
      max_tokens: maxTokens,
      ...(req.systemPrompt ? { system: req.systemPrompt } : {}),
      messages: [{ role: "user", content: req.prompt }],
    }),
  });
  const data = await res.json();
  if (!res.ok) {
    throw new Error(`Anthropic error ${res.status}: ${data?.error?.message ?? JSON.stringify(data)}`);
  }
  return (data.content ?? [])
    .filter((block: { type: string }) => block.type === "text")
    .map((block: { text: string }) => block.text)
    .join("");
}

// ---------- OpenAI-style APIs (OpenAI, Gemini, OpenRouter, Ollama...) ----------
async function callOpenAIStyle(
  baseUrl: string,
  apiKey: string | undefined,
  req: LlmRequest,
  model: string,
  maxTokens: number,
  tokenField: "max_tokens" | "max_completion_tokens",
): Promise<string> {
  const messages: { role: string; content: string }[] = [];
  if (req.systemPrompt) messages.push({ role: "system", content: req.systemPrompt });
  messages.push({ role: "user", content: req.prompt });

  const headers: Record<string, string> = { "content-type": "application/json" };
  if (apiKey) headers["authorization"] = `Bearer ${apiKey}`;

  const res = await fetch(`${baseUrl.replace(/\/$/, "")}/chat/completions`, {
    method: "POST",
    headers,
    body: JSON.stringify({ model, messages, [tokenField]: maxTokens }),
  });
  const data = await res.json();
  if (!res.ok) {
    throw new Error(`Provider error ${res.status}: ${data?.error?.message ?? JSON.stringify(data)}`);
  }
  return data.choices?.[0]?.message?.content ?? "";
}

// ---------- The gateway ----------
Deno.serve(async (req) => {
  if (req.method !== "POST") return json({ error: "Use POST" }, 405);

  // The lock: only your own agents know AGENT_SECRET
  const secret = Deno.env.get("AGENT_SECRET");
  if (!secret || req.headers.get("x-agent-secret") !== secret) {
    return json({ error: "Unauthorized" }, 401);
  }

  let body: LlmRequest;
  try {
    body = await req.json();
  } catch {
    return json({ error: "Request body must be JSON" }, 400);
  }
  if (!body?.prompt || typeof body.prompt !== "string") {
    return json({ error: "'prompt' (text) is required" }, 400);
  }

  const provider = (Deno.env.get("LLM_PROVIDER") ?? "anthropic").toLowerCase();
  const model = body.model ?? Deno.env.get("LLM_MODEL") ?? "claude-haiku-5-5";
  const maxTokens = Number(body.maxTokens) || 1024;

  try {
    let text: string;
    switch (provider) {
      case "anthropic":
        text = await callAnthropic(body, model, maxTokens);
        break;
      case "openai":
        text = await callOpenAIStyle(
          "https://api.openai.com/v1", requireEnv("OPENAI_API_KEY"),
          body, model, maxTokens, "max_completion_tokens",
        );
        break;
      case "gemini":
        text = await callOpenAIStyle(
          "https://generativelanguage.googleapis.com/v1beta/openai", requireEnv("GEMINI_API_KEY"),
          body, model, maxTokens, "max_tokens",
        );
        break;
      case "openai-compatible":
        text = await callOpenAIStyle(
          requireEnv("LLM_BASE_URL"), Deno.env.get("LLM_API_KEY"),
          body, model, maxTokens, "max_tokens",
        );
        break;
      default:
        throw new Error(`Unknown LLM_PROVIDER "${provider}"`);
    }
    return json({ text, provider, model });
  } catch (err) {
    console.error("call-llm failed:", err);
    return json({ error: String((err as Error)?.message ?? err) }, 502);
  }
});