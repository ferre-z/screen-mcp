import { GoogleGenAI } from '@google/genai';

let client: GoogleGenAI | null = null;

export function getGeminiClient(): GoogleGenAI {
  if (!client) {
    if (!process.env.GEMINI_API_KEY) {
      throw new Error(
        'GEMINI_API_KEY environment variable is not set. ' +
          'Export your Gemini API key to enable image analysis tools.',
      );
    }
    client = new GoogleGenAI({});
  }
  return client;
}

export interface AnalyzeImageOptions {
  model?: string;
  mimeType?: string;
}

/**
 * Send an image to Gemini for visual reasoning.
 * Returns the model's text response.
 */
export async function analyzeImage(
  imageBuffer: Buffer,
  prompt: string,
  options: AnalyzeImageOptions = {},
): Promise<string> {
  const gemini = getGeminiClient();
  const model = options.model || 'gemini-2.5-flash';
  const mimeType = options.mimeType || 'image/png';
  const base64 = imageBuffer.toString('base64');

  const response = await gemini.interactions.create({
    model,
    input: [
      { type: 'text', text: prompt },
      { type: 'image', data: base64, mime_type: mimeType },
    ],
  });

  return response.output_text || '(no text output from model)';
}
