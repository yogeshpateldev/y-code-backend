import { hybridSearch, formatSearchResults, SearchResult } from "../retriever/search.js";
import { executeQuery } from "../db/postgres.js";
import * as dotenv from "dotenv";

dotenv.config();

const DEFAULT_GEMINI_MODEL = "gemini-2.0-flash";
const DEFAULT_GROQ_MODEL = "llama-3.3-70b-versatile";

function getConfiguredKey(name: string): string | undefined {
  const val = process.env[name]?.trim();
  if (!val || /^your_/i.test(val)) return undefined;
  return val;
}

export interface MessageHistoryItem {
  role: "user" | "assistant";
  content: string;
}

/**
 * Normalizes multi-turn history so Gemini receives alternating user/model turns starting with user.
 */
function buildGeminiContents(query: string, history?: MessageHistoryItem[]): any[] {
  const contents: any[] = [];
  if (history && history.length > 0) {
    for (const item of history) {
      if (!item.content) continue;
      const role = item.role === "assistant" ? "model" : "user";
      if (contents.length === 0 && role === "model") {
        continue;
      }
      const prev = contents[contents.length - 1];
      if (prev && prev.role === role) {
        prev.parts[0].text += `\n\n${item.content}`;
      } else {
        contents.push({ role, parts: [{ text: item.content }] });
      }
    }
  }

  const last = contents[contents.length - 1];
  if (last && last.role === "user") {
    last.parts[0].text += `\n\n${query}`;
  } else {
    contents.push({ role: "user", parts: [{ text: query }] });
  }
  return contents;
}

/**
 * Direct call to Gemini's generateContent REST API.
 * Supports multi-turn history and system instruction, with automatic fallback if a custom model returns 404.
 */
async function callGeminiDirect(query: string, systemPrompt: string, history?: MessageHistoryItem[]): Promise<string> {
  const geminiApiKey = getConfiguredKey("GEMINI_API_KEY");
  if (!geminiApiKey) {
    throw new Error("GEMINI_API_KEY is not configured.");
  }

  const configuredModel = process.env.GEMINI_MODEL?.trim() || DEFAULT_GEMINI_MODEL;
  const modelsToTry = configuredModel !== DEFAULT_GEMINI_MODEL
    ? [configuredModel, DEFAULT_GEMINI_MODEL]
    : [configuredModel];

  const contents = buildGeminiContents(query, history);
  let lastError: Error | null = null;

  for (const modelName of modelsToTry) {
    const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${modelName}:generateContent?key=${geminiApiKey}`;
    console.log(`Sending context to Gemini direct API (${modelName})...`);

    const response = await fetch(endpoint, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        systemInstruction: {
          parts: [
            {
              text: systemPrompt,
            },
          ],
        },
        contents,
        generationConfig: {
          temperature: 0.25,
        },
      }),
    });

    if (!response.ok) {
      const errorText = await response.text();
      lastError = new Error(`Gemini direct API (${modelName}) returned an error (${response.status}): ${errorText}`);
      if (response.status === 404 && modelName !== DEFAULT_GEMINI_MODEL) {
        console.warn(`Gemini model "${modelName}" not found (404). Retrying with "${DEFAULT_GEMINI_MODEL}"...`);
        continue;
      }
      throw lastError;
    }

    const json = (await response.json()) as any;
    if (
      json.candidates &&
      json.candidates.length > 0 &&
      json.candidates[0].content &&
      json.candidates[0].content.parts &&
      json.candidates[0].content.parts.length > 0
    ) {
      return json.candidates[0].content.parts[0].text;
    } else {
      throw new Error(`Invalid response structure from Gemini API: ${JSON.stringify(json)}`);
    }
  }

  throw lastError || new Error("Gemini API request failed.");
}

/**
 * Call to Groq's OpenAI-compatible completions endpoint.
 * Supports multi-turn conversation history.
 */
async function callGroq(query: string, systemPrompt: string, history?: MessageHistoryItem[]): Promise<string> {
  const groqApiKey = getConfiguredKey("GROQ_API_KEY");
  if (!groqApiKey) {
    throw new Error("GROQ_API_KEY is not configured.");
  }

  const groqModel = process.env.GROQ_MODEL?.trim() || DEFAULT_GROQ_MODEL;
  const endpoint = "https://api.groq.com/openai/v1/chat/completions";
  console.log(`Sending context to Groq API (${groqModel})...`);

  const messages: any[] = [
    {
      role: "system",
      content: systemPrompt,
    },
  ];

  if (history && history.length > 0) {
    for (const item of history) {
      if (!item.content) continue;
      messages.push({
        role: item.role === "assistant" ? "assistant" : "user",
        content: item.content,
      });
    }
  }

  messages.push({
    role: "user",
    content: query,
  });

  const response = await fetch(endpoint, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "Authorization": `Bearer ${groqApiKey}`,
    },
    body: JSON.stringify({
      model: groqModel,
      messages,
      temperature: 0.25,
    }),
  });

  if (!response.ok) {
    const errorText = await response.text();
    throw new Error(`Groq API returned an error (${response.status}): ${errorText}`);
  }

  const json = (await response.json()) as any;
  if (json.choices && json.choices.length > 0 && json.choices[0].message) {
    return json.choices[0].message.content;
  } else {
    throw new Error(`Invalid response structure from Groq API: ${JSON.stringify(json)}`);
  }
}

/**
 * Call the selected LLM provider.
 */
async function callLLM(
  provider: "groq" | "gemini",
  query: string,
  systemPrompt: string,
  history?: MessageHistoryItem[]
): Promise<string> {
  if (provider === "gemini") {
    return await callGeminiDirect(query, systemPrompt, history);
  } else {
    return await callGroq(query, systemPrompt, history);
  }
}

/**
 * Retrieves context for a query and calls Gemini (primary) or Groq (fallback), returning both the answer and search hits.
 */
export async function askQuestionWithContext(
  query: string,
  repoId?: string,
  history?: MessageHistoryItem[]
): Promise<{ answer: string; searchResults: SearchResult[] }> {
  console.log("Retrieving relevant code blocks and graph relations...");
  const searchResults = await hybridSearch(query, 5, repoId);
  const formattedContext = formatSearchResults(searchResults, process.cwd());

  let analyticsContext = "";
  if (repoId) {
    try {
      const securityRows = await executeQuery("SELECT * FROM security_findings WHERE repoId = ? LIMIT 10", [repoId]) as any[];
      const highComplexityRows = await executeQuery(
        "SELECT n.name, n.filePath, m.complexity, m.linesCount FROM nodes n JOIN node_metrics m ON m.node_id = n.id WHERE m.repoId = ? ORDER BY m.complexity DESC LIMIT 5",
        [repoId]
      ) as any[];
      const deadCodeRows = await executeQuery(
        "SELECT n.name, n.filePath, n.type FROM nodes n JOIN node_metrics m ON m.node_id = n.id WHERE m.repoId = ? AND m.isUnused = 1 LIMIT 5",
        [repoId]
      ) as any[];
      const duplicateRows = await executeQuery(
        "SELECT n.name, n.filePath, m.similarityGroup FROM nodes n JOIN node_metrics m ON m.node_id = n.id WHERE m.repoId = ? AND m.similarityGroup IS NOT NULL LIMIT 5",
        [repoId]
      ) as any[];

      analyticsContext = `\n\n=========================================
[Analysis & Metrics Context]
- Security Findings: ${securityRows.length > 0 ? securityRows.map(s => `[${s.severity.toUpperCase()}] ${s.ruleName} in ${s.filePath}:${s.line} - Evidence: ${s.evidence}`).join(", ") : "None detected"}
- Complex Entities: ${highComplexityRows.map(h => `${h.name} (${h.filePath}, complexity: ${h.complexity})`).join(", ")}
- Dead Code Candidates: ${deadCodeRows.map(d => `${d.name} (${d.filePath})`).join(", ")}
- Duplicated Patterns: ${duplicateRows.map(dp => `${dp.name} (${dp.filePath})`).join(", ")}
=========================================`;
    } catch (e) {
      console.warn("Could not retrieve metrics context for prompt:", e);
    }
  }

  const systemPrompt = `You are a Principal Software Architect and elite Code Intelligence AI assistant.
Your mission is to give clear, developer-friendly, intuitive, and highly actionable answers to the user's questions about this codebase.

IMPORTANT GUIDELINES FOR ANSWER QUALITY:
1. **Direct, Clear Executive Summary**:
   - Start immediately with a straightforward, high-level explanation that directly answers what the user asked.
   - Explain the core concept, architecture, and purpose in plain, easy-to-understand developer terms.
   - DO NOT just dump a raw, robotic list of AST nodes or line numbers without meaningful explanation.

2. **Step-by-Step Architecture & Workflow ("How It Works")**:
   - Clearly explain the sequence of execution or data flow (e.g., User Input -> Handler -> Service / API Call -> Database / State Update -> Response / UI View).
   - Explain *how* components connect and interact with each other.

3. **Key Components & Code Snippets**:
   - Break down the essential functions, classes, or patterns involved.
   - Include clean, concise, syntax-highlighted code snippets illustrating the exact logic where helpful.
   - Cite source file paths and relevant lines naturally in context (e.g., \`client/lib/api.ts\` or \`server/lib/auth.ts:15-30\`).

4. **Actionable Insights & Recommendations**:
   - Note important considerations such as state handling, error flows, security, or complexity insights when relevant.

5. **Natural Tone & Language**:
   - Write in a friendly, conversational, and professional tone.
   - If the user asks in Hindi / Hinglish (e.g. "bhai ye kaise kaam karta hai"), explain clearly in a natural, easy-to-understand conversational tone (or Hinglish/English mix) while keeping code identifiers exact.
   - Use clean Markdown formatting: **bold** key concepts, bullet lists, code blocks with language syntax, and organized sections.

Retrieved Codebase Context:
=========================================
${formattedContext}${analyticsContext}
=========================================`;

  // Determine provider execution order dynamically from process.env
  const primaryProvider = (process.env.LLM_PROVIDER || "gemini").trim().toLowerCase() === "groq" ? "groq" : "gemini";
  const fallbackProvider = primaryProvider === "gemini" ? "groq" : "gemini";

  const geminiKey = getConfiguredKey("GEMINI_API_KEY");
  const groqKey = getConfiguredKey("GROQ_API_KEY");
  const primaryKey = primaryProvider === "groq" ? groqKey : geminiKey;
  const fallbackKey = fallbackProvider === "groq" ? groqKey : geminiKey;

  if (primaryKey) {
    try {
      const answer = await callLLM(primaryProvider, query, systemPrompt, history);
      return { answer, searchResults };
    } catch (err: any) {
      console.warn(`Primary provider (${primaryProvider}) reasoning failed: ${err.message || err}`);
      if (fallbackKey) {
        console.log(`Attempting fallback reasoning via ${fallbackProvider}...`);
        try {
          const answer = await callLLM(fallbackProvider, query, systemPrompt, history);
          return { answer, searchResults };
        } catch (fallbackErr: any) {
          throw new Error(
            `Both primary (${primaryProvider}) and fallback (${fallbackProvider}) reasoning failed.\nPrimary Error: ${err.message || err}\nFallback Error: ${fallbackErr.message || fallbackErr}`
          );
        }
      }
      throw err;
    }
  } else if (fallbackKey) {
    console.log(`Primary provider (${primaryProvider}) key is missing. Falling back to ${fallbackProvider} directly...`);
    const answer = await callLLM(fallbackProvider, query, systemPrompt, history);
    return { answer, searchResults };
  }

  throw new Error(
    "No LLM API keys found. Please configure GEMINI_API_KEY or GROQ_API_KEY in your environment/dotenv file."
  );
}

/**
 * Retrieves context for a query and calls Gemini (primary) or Groq (fallback) to answer it, citing sources.
 */
export async function askQuestion(
  query: string,
  repoId?: string,
  history?: MessageHistoryItem[]
): Promise<string> {
  const { answer } = await askQuestionWithContext(query, repoId, history);
  return answer;
}
