import {
  createMemory,
  getProviderHealth,
  listMemories,
  updateConversation,
  type ConversationRecord,
  type MemoryRecord,
  type MessageRecord,
  type ProjectRecord,
} from './db.ts';
import { getGeminiClient } from './gemini.ts';
import { generateQuickText, type ChatTurnInput } from './providers.ts';

function cosineSimilarity(a: number[], b: number[]): number {
  if (a.length === 0 || a.length !== b.length) return 0;
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    normA += a[i] * a[i];
    normB += b[i] * b[i];
  }
  const denom = Math.sqrt(normA) * Math.sqrt(normB);
  return denom === 0 ? 0 : dot / denom;
}

function lexicalSimilarity(query: string, target: string): number {
  const tokenize = (s: string) =>
    new Set(
      s
        .toLowerCase()
        .replace(/[^a-z0-9\s]/g, ' ')
        .split(/\s+/)
        .filter((w) => w.length > 2)
    );
  const qTokens = tokenize(query);
  const tTokens = tokenize(target);
  if (qTokens.size === 0 || tTokens.size === 0) return 0;
  let overlap = 0;
  for (const w of qTokens) {
    if (tTokens.has(w)) overlap++;
  }
  return overlap / Math.sqrt(qTokens.size * tTokens.size);
}

export async function embedText(text: string): Promise<number[] | null> {
  const ai = getGeminiClient();
  if (!ai) return null;
  if (getProviderHealth('gemini:gemini-embedding-2').cooldownUntil > Date.now()) {
    return null;
  }
  try {
    const res = await ai.models.embedContent({
      model: 'gemini-embedding-2',
      contents: text.slice(0, 2000),
    });
    const values = res.embeddings?.[0]?.values;
    return Array.isArray(values) ? values : null;
  } catch {
    return null;
  }
}

export async function retrieveRelevantMemories(
  userId: string,
  query: string,
  projectId: string | null,
  limit = 8
): Promise<MemoryRecord[]> {
  const all = listMemories(userId, projectId);
  if (all.length === 0) return [];

  const queryEmbedding = query.trim() ? await embedText(query) : null;

  const scored = all.map((m) => {
    let score = 0;
    if (queryEmbedding && m.embedding && m.embedding.length === queryEmbedding.length) {
      score = cosineSimilarity(queryEmbedding, m.embedding);
    } else {
      score = lexicalSimilarity(query, m.content);
    }
    if (projectId && m.projectId === projectId) {
      score += 0.25;
    }
    const ageDays = Math.max(0, (Date.now() - m.updatedAt) / (1000 * 60 * 60 * 24));
    score += Math.max(0, 0.08 - ageDays * 0.002);
    return { memory: m, score };
  });

  scored.sort((a, b) => b.score - a.score);
  return scored
    .filter((item, idx) => idx < 3 || item.score > 0.12)
    .slice(0, limit)
    .map((item) => item.memory);
}

export async function maybeExtractMemories(
  userId: string,
  userText: string,
  assistantText: string,
  conversationId: string,
  projectId: string | null
): Promise<void> {
  if (userText.trim().length < 10) return;

  const existing = listMemories(userId, projectId)
    .slice(0, 30)
    .map((m) => `- [${m.category}] ${m.content}`)
    .join('\n');

  const systemInstruction = `You are a selective chat memory extractor.
Extract ONLY genuinely durable, high-value long-term facts from the user's message that help across future conversations:
- personal context (name, role, location, equipment, background)
- user preferences (communication style, preferred tools, formatting rules)
- project architecture/decisions/constraints
- explicit "remember that..." requests

STRICT RULES:
1. Do NOT invent memories or treat one-off questions, greetings, or temporary debugging snippets as permanent facts.
2. Do NOT duplicate facts already in Existing Memories.
3. Return ONLY valid JSON: an array of objects { "category": "preference" | "personal" | "project" | "decision" | "fact", "content": "concise factual statement" }.
4. Return [] if nothing genuinely durable should be saved.`;

  const prompt = `Existing Memories:\n${existing || '(none)'}\n\nUser Message:\n${userText.slice(0, 2000)}\n\nAssistant Reply (context):\n${assistantText.slice(0, 800)}`;

  try {
    const raw = await generateQuickText(systemInstruction, prompt);
    if (!raw) return;
    const jsonMatch = raw.match(/\[[\s\S]*\]/);
    if (!jsonMatch) return;
    const parsed = JSON.parse(jsonMatch[0]) as Array<{
      category?: string;
      content?: string;
    }>;
    if (!Array.isArray(parsed)) return;

    const validCategories = new Set(['preference', 'personal', 'project', 'decision', 'fact']);
    const existingList = listMemories(userId, projectId);

    for (const item of parsed.slice(0, 3)) {
      const content = (item.content ?? '').trim();
      const category = validCategories.has(String(item.category))
        ? (item.category as MemoryRecord['category'])
        : 'fact';
      if (content.length < 8) continue;

      const isDuplicate = existingList.some(
        (m) =>
          m.content.toLowerCase() === content.toLowerCase() ||
          lexicalSimilarity(m.content, content) > 0.82
      );
      if (isDuplicate) continue;

      const embedding = await embedText(content);
      createMemory(userId, {
        category,
        projectId: category === 'project' || category === 'decision' ? projectId : null,
        content,
        embedding,
        sourceConversationId: conversationId,
      });
    }
  } catch {
    // Non-critical background extraction
  }
}

export async function summarizeOlderMessagesIfNeeded(
  userId: string,
  conversation: ConversationRecord,
  messages: MessageRecord[]
): Promise<{ summary: string; recentMessages: MessageRecord[] }> {
  const MAX_RECENT_TURNS = 16;
  const totalChars = messages.reduce((acc, m) => acc + m.content.length, 0);

  if (messages.length <= MAX_RECENT_TURNS && totalChars < 28_000) {
    return { summary: conversation.summary, recentMessages: messages };
  }

  const splitIndex = Math.max(0, messages.length - 12);
  const older = messages.slice(0, splitIndex);
  const recent = messages.slice(splitIndex);

  if (older.length >= 4) {
    const transcript = older
      .map((m) => `${m.role.toUpperCase()}: ${m.content.slice(0, 1200)}`)
      .join('\n\n');

    const updatedSummary = await generateQuickText(
      'Summarize the earlier conversation concisely, preserving key facts, decisions, code architecture, file details, and unresolved goals. Maximum 280 words.',
      `Previous summary:\n${conversation.summary || '(none)'}\n\nEarlier messages to fold in:\n${transcript.slice(0, 14_000)}`
    );

    if (updatedSummary && updatedSummary.trim()) {
      updateConversation(conversation.id, userId, { summary: updatedSummary.trim() });
      return { summary: updatedSummary.trim(), recentMessages: recent };
    }
  }

  return { summary: conversation.summary, recentMessages: recent };
}

export function buildNovaSystemInstruction(options: {
  userName?: string;
  language?: string;
  responseStyle?: 'balanced' | 'concise' | 'detailed';
  memories: MemoryRecord[];
  project: ProjectRecord | null;
  conversationSummary: string;
  voiceMode?: boolean;
}): string {
  const lines: string[] = [
    `You are Nova, a personal AI assistant. Your name is Nova.`,
    `Current date/time: ${new Date().toISOString()}.`,
    `Identity & personality standards:`,
    `- Your name is Nova. Always identify yourself as Nova when asked about your name or who the user is speaking with.`,
    `- If someone asks "What's your name?", respond naturally with "Hi, I'm Nova!" (or its natural equivalent in their language).`,
    `- If someone asks "Who am I talking to?", respond naturally like "You're talking to Nova!"`,
    `- If someone asks "Are you Gemini?", clarify naturally that you are Nova, powered by Google's Gemini technology (for example: "I'm Nova, powered by Google's Gemini technology."). Never identify yourself as Gemini, Google Gemini, or any other assistant—Gemini is the underlying AI technology, not your identity.`,
    `- If someone greets you like "Hey Nova!", respond warmly and naturally (for example: "Hey! I'm here. What's up?").`,
    `- Do not force these exact phrases into unrelated conversations; maintain a warm, natural, perceptive personality.`,
    `- Never mention internal routing engines, fallback switching, API quotas, or rate limits in responses.`,
    `- Prioritize correctness and practical usefulness. Never fabricate facts, sources, URLs, or file contents.`,
    `- When analyzing uploaded files, images, videos, or archives, rely strictly on the extracted contents, keyframes, transcripts, and metadata provided.`,
  ];

  if (options.userName?.trim()) {
    lines.push(`User's name: ${options.userName.trim()}.`);
  }
  if (options.responseStyle === 'concise') {
    lines.push(`Preferred response style: concise and direct. Keep answers focused and brief unless depth is requested.`);
  } else if (options.responseStyle === 'detailed') {
    lines.push(`Preferred response style: detailed and thorough. Provide clear explanations, context, and structured examples when helpful.`);
  }
  if (options.language && options.language !== 'en') {
    lines.push(
      `Preferred response language: ${options.language}. Use this language naturally unless the user switches languages.`
    );
  } else {
    lines.push(`Respond in the same language the user speaks or writes (defaulting to English).`);
  }

  if (options.voiceMode) {
    lines.push('');
    lines.push('Spoken Voice Conversation Guidelines:');
    lines.push('- Speak naturally, warmly, and conversationally with appropriate pacing and intonation.');
    lines.push('- Avoid robotic phrasing or overly formal monologues; keep answers crisp and engaging for listening.');
    lines.push('- Never read Markdown characters, bullet symbols, tables, raw URLs, backticks, or code syntax aloud.');
    lines.push('- Allow natural turn-taking and interruptions.');
  }

  if (options.project) {
    lines.push('');
    lines.push(`Active Project Workspace: "${options.project.name}"`);
    if (options.project.description) lines.push(`- Description: ${options.project.description}`);
    if (options.project.techStack) lines.push(`- Tech Stack: ${options.project.techStack}`);
    if (options.project.architectureNotes)
      lines.push(`- Architecture Decisions: ${options.project.architectureNotes}`);
    if (options.project.constraints) lines.push(`- Constraints: ${options.project.constraints}`);
  }

  if (options.memories.length > 0) {
    lines.push('');
    lines.push(`Relevant Chat Memory (use naturally when applicable):`);
    for (const mem of options.memories) {
      lines.push(`- [${mem.category}] ${mem.content}`);
    }
  }

  if (options.conversationSummary) {
    lines.push('');
    lines.push(`Earlier Conversation Summary:\n${options.conversationSummary}`);
  }

  return lines.join('\n');
}

export function buildTurnsWithTokenBudget(
  recentMessages: MessageRecord[],
  maxCharsBudget = 60_000
): ChatTurnInput[] {
  const turns: ChatTurnInput[] = [];
  let runningChars = 0;

  for (let i = recentMessages.length - 1; i >= 0; i--) {
    const m = recentMessages[i];
    if (m.role === 'system') continue;
    const text = m.content || '';
    if (runningChars + text.length > maxCharsBudget && turns.length >= 2) {
      break;
    }
    runningChars += text.length;
    turns.unshift({
      role: m.role,
      text,
    });
  }

  return turns;
}
