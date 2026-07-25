import { hybridSearch, formatSearchResults } from "../retriever/search.js";
import * as dotenv from "dotenv";

dotenv.config();

const GROQ_API_KEY = process.env.GROQ_API_KEY;
const GEMINI_API_KEY = process.env.GEMINI_API_KEY;

// Models
const GROQ_MODEL = process.env.GROQ_MODEL || "llama-3.3-70b-versatile";
const GEMINI_MODEL = process.env.GEMINI_MODEL || "gemini-2.0-flash";

/**
 * Direct call to Gemini's generateContent REST API.
 * This bypasses the OpenAI proxy translation layer and passes the key in the URL,
 * matching the embedding service query authentication.
 */
async function callGeminiDirect(query: string, systemPrompt: string): Promise<string> {
  if (!GEMINI_API_KEY) {
    throw new Error("GEMINI_API_KEY is not configured.");
  }

  const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${GEMINI_MODEL}:generateContent?key=${GEMINI_API_KEY}`;
  console.log(`Sending context to Gemini direct API (${GEMINI_MODEL})...`);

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
      contents: [
        {
          role: "user",
          parts: [
            {
              text: query,
            },
          ],
        },
      ],
      generationConfig: {
        temperature: 0.1,
      },
    }),
  });

  if (!response.ok) {
    const errorText = await response.text();
    throw new Error(`Gemini direct API returned an error (${response.status}): ${errorText}`);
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

/**
 * Call to Groq's OpenAI-compatible completions endpoint.
 */
async function callGroq(query: string, systemPrompt: string): Promise<string> {
  if (!GROQ_API_KEY) {
    throw new Error("GROQ_API_KEY is not configured.");
  }

  const endpoint = "https://api.groq.com/openai/v1/chat/completions";
  console.log(`Sending context to Groq API (${GROQ_MODEL})...`);

  const response = await fetch(endpoint, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "Authorization": `Bearer ${GROQ_API_KEY}`,
    },
    body: JSON.stringify({
      model: GROQ_MODEL,
      messages: [
        {
          role: "system",
          content: systemPrompt,
        },
        {
          role: "user",
          content: query,
        },
      ],
      temperature: 0.1,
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
async function callLLM(provider: "groq" | "gemini", query: string, systemPrompt: string): Promise<string> {
  if (provider === "gemini") {
    return await callGeminiDirect(query, systemPrompt);
  } else {
    return await callGroq(query, systemPrompt);
  }
}

/**
 * Retrieves context for a query and calls Gemini (primary) or Groq (fallback) to answer it, citing sources.
 */
export async function askQuestion(query: string, repoId?: string): Promise<string> {
  // 1. Retrieve hybrid context
  console.log("Retrieving relevant code blocks and graph relations...");
  const searchResults = await hybridSearch(query, 5, repoId);
  const formattedContext = formatSearchResults(searchResults, process.cwd());

  const systemPrompt = `You are an expert AI software engineer analyzing a codebase repository.
Your task is to answer the user's natural language question grounded strictly in the provided code context.

Strict Guidelines:
1. Ground all your explanations, code analysis, and answers ONLY in the code context provided below.
2. For EVERY explanation, description, or code reference, you MUST cite the exact file path and line numbers (e.g. \`src/db/sqlite.ts:25-45\`).
3. If the retrieved context does not contain enough information to answer the question, state: "I cannot find this in the code context."
4. Do NOT make assumptions or use general knowledge of how coding libraries usually work. Only describe the codebase as shown in the context.

Here is the retrieved code context:
=========================================
${formattedContext}
=========================================`;

  // Determine provider execution order
  const primaryProvider = (process.env.LLM_PROVIDER || "gemini") === "groq" ? "groq" : "gemini";
  const fallbackProvider = primaryProvider === "gemini" ? "groq" : "gemini";

  const primaryKey = primaryProvider === "groq" ? GROQ_API_KEY : GEMINI_API_KEY;
  const fallbackKey = fallbackProvider === "groq" ? GROQ_API_KEY : GEMINI_API_KEY;

  if (primaryKey) {
    try {
      return await callLLM(primaryProvider, query, systemPrompt);
    } catch (err: any) {
      console.warn(`Primary provider (${primaryProvider}) reasoning failed: ${err.message || err}`);
      if (fallbackKey) {
        console.log(`Attempting fallback reasoning via ${fallbackProvider}...`);
        try {
          return await callLLM(fallbackProvider, query, systemPrompt);
        } catch (fallbackErr: any) {
          throw new Error(
            `Both primary (${primaryProvider}) and fallback (${fallbackProvider}) reasoning failed.\nFallback Error: ${fallbackErr.message || fallbackErr}`
          );
        }
      }
      throw err;
    }
  } else if (fallbackKey) {
    console.log(`Primary provider (${primaryProvider}) key is missing. Falling back to ${fallbackProvider} directly...`);
    return await callLLM(fallbackProvider, query, systemPrompt);
  }

  throw new Error(
    "No LLM API keys found. Please configure GEMINI_API_KEY or GROQ_API_KEY in your environment/dotenv file."
  );
}
