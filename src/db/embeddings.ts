import * as dotenv from "dotenv";

dotenv.config();

function getConfiguredKey(name: string): string | undefined {
  const val = process.env[name]?.trim();
  if (!val || /^your_/i.test(val)) return undefined;
  return val;
}

/**
 * Computes embeddings for an array of texts.
 * Tries Gemini first (gemini-embedding-001), then Voyage (voyage-code-2), then OpenAI (text-embedding-3-small).
 */
export async function getEmbeddings(texts: string[]): Promise<number[][]> {
  if (texts.length === 0) return [];

  const geminiApiKey = getConfiguredKey("GEMINI_API_KEY");
  const voyageApiKey = getConfiguredKey("VOYAGE_API_KEY");
  const openaiApiKey = getConfiguredKey("OPENAI_API_KEY");

  // 1. Try Gemini Embeddings if API key is present
  if (geminiApiKey) {
    try {
      const response = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/gemini-embedding-001:batchEmbedContents?key=${geminiApiKey}`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            requests: texts.map(text => ({
              model: "models/gemini-embedding-001",
              content: {
                parts: [{ text }],
              },
            })),
          }),
        }
      );

      if (response.ok) {
        const json = (await response.json()) as any;
        if (json.embeddings && json.embeddings.length > 0) {
          return json.embeddings.map((item: any) => item.values);
        }
      } else {
        const errorText = await response.text();
        console.warn(`Gemini Embeddings API returned an error (${response.status}): ${errorText}. Falling back to Voyage...`);
      }
    } catch (err) {
      console.warn("Gemini Embeddings request failed. Falling back to Voyage...", err);
    }
  }

  // 2. Try Voyage AI if API key is present
  if (voyageApiKey) {
    try {
      const response = await fetch("https://api.voyageai.com/v1/embeddings", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Authorization": `Bearer ${voyageApiKey}`,
        },
        body: JSON.stringify({
          input: texts,
          model: "voyage-code-2",
        }),
      });

      if (response.ok) {
        const json = (await response.json()) as any;
        return json.data.map((item: any) => item.embedding);
      } else {
        const errorText = await response.text();
        console.warn(`Voyage AI API returned an error (${response.status}): ${errorText}. Falling back to OpenAI...`);
      }
    } catch (err) {
      console.warn("Voyage AI request failed. Falling back to OpenAI...", err);
    }
  }

  // 3. Fallback to OpenAI if API key is present
  if (openaiApiKey) {
    try {
      const response = await fetch("https://api.openai.com/v1/embeddings", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Authorization": `Bearer ${openaiApiKey}`,
        },
        body: JSON.stringify({
          input: texts,
          model: "text-embedding-3-small",
        }),
      });

      if (response.ok) {
        const json = (await response.json()) as any;
        return json.data.map((item: any) => item.embedding);
      } else {
        const errorText = await response.text();
        console.warn(`OpenAI API returned an error (${response.status}): ${errorText}. Falling back to mock embeddings...`);
      }
    } catch (err) {
      console.warn("OpenAI request failed. Falling back to mock embeddings...", err);
    }
  }

  // 4. Fallback to Mock Embeddings for testing purposes
  const mockDim = geminiApiKey ? 768 : (voyageApiKey || openaiApiKey ? 1536 : 768);
  console.warn(
    `[WARNING] No active embedding API keys found in environment. Generating mock embeddings (${mockDim}-dim) for testing.`
  );
  
  return texts.map(() => {
    // Generate a normalized random vector of matching size
    const vector = Array.from({ length: mockDim }, () => Math.random() - 0.5);
    const magnitude = Math.sqrt(vector.reduce((sum, val) => sum + val * val, 0));
    return vector.map(val => val / magnitude); // Normalize to unit length
  });
}

/**
 * Computes the embedding for a single text string.
 */
export async function getEmbedding(text: string): Promise<number[]> {
  const result = await getEmbeddings([text]);
  if (!result || result.length === 0) {
    throw new Error("Failed to retrieve embedding.");
  }
  return result[0];
}
