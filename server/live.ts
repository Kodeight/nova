import type { IncomingMessage, Server as HttpServer } from 'node:http';
import { WebSocketServer, WebSocket } from 'ws';
import { Modality, type LiveServerMessage } from '@google/genai';
import { verifyBearerToken, verifyRefreshCookieReadOnly } from './auth.ts';
import {
  createConversation,
  createMessage,
  getConversation,
  getProject,
  getSettings,
  listMessages,
  recordProviderFailure,
  recordProviderSuccess,
  updateConversation,
} from './db.ts';
import { getGeminiLiveClient } from './gemini.ts';
import { buildNovaSystemInstruction, maybeExtractMemories, retrieveRelevantMemories } from './memory.ts';

const ALLOWED_VOICES = new Set(['Zephyr', 'Puck', 'Charon', 'Kore', 'Fenrir', 'Aoede', 'Leda', 'Orus']);

export function attachLiveVoiceServer(server: HttpServer): WebSocketServer {
  const wss = new WebSocketServer({ noServer: true });

  server.on('upgrade', (req, socket, head) => {
    const pathname = new URL(req.url || '/', 'http://localhost').pathname;
    if (pathname !== '/ws/live') return;
    wss.handleUpgrade(req, socket, head, (ws) => {
      wss.emit('connection', ws, req);
    });
  });

  wss.on('connection', async (clientWs: WebSocket, req: IncomingMessage) => {
    const url = new URL(req.url || '/ws/live', 'http://localhost');
    const token = url.searchParams.get('token');
    const cookieAuth = verifyRefreshCookieReadOnly(req as unknown as import('express').Request);
    const user = verifyBearerToken(token) || cookieAuth?.user || null;
    if (!user) {
      clientWs.send(
        JSON.stringify({
          type: 'error',
          code: 'UNAUTHORIZED',
          message: 'Please sign in to start a voice conversation.',
        })
      );
      clientWs.close();
      return;
    }

    const userId = user.id;
    let conversationId = url.searchParams.get('conversationId') || '';
    const requestedVoice = url.searchParams.get('voice') || '';

    const settings = getSettings(userId);
    const voiceName = ALLOWED_VOICES.has(requestedVoice)
      ? requestedVoice
      : ALLOWED_VOICES.has(settings.voiceName)
        ? settings.voiceName
        : 'Zephyr';

    const liveAi = getGeminiLiveClient();
    if (!liveAi) {
      clientWs.send(
        JSON.stringify({
          type: 'error',
          code: 'NO_LIVE_PROVIDER',
          message: 'Real-time voice is temporarily unavailable.',
        })
      );
      clientWs.close();
      return;
    }

    let conversation = conversationId ? getConversation(conversationId, userId) : null;
    if (!conversation) {
      conversation = createConversation(userId, { title: 'Voice conversation' });
      conversationId = conversation.id;
    }

    const recentMessages = listMessages(conversationId, userId).slice(-12);
    const project = conversation.projectId ? getProject(conversation.projectId, userId) : null;
    const lastUserPrompt = [...recentMessages].reverse().find((m) => m.role === 'user')?.content || '';
    const memories = await retrieveRelevantMemories(userId, lastUserPrompt, conversation.projectId, 6);

    let systemInstruction = buildNovaSystemInstruction({
      userName: settings.userName || user.name,
      language: settings.language,
      memories,
      project,
      conversationSummary: conversation.summary,
    });

    systemInstruction +=
      '\n\nVoice mode instructions:\n- Speak naturally, warmly, and concisely as in a live spoken conversation.\n- Avoid reading out long markdown tables or symbol-heavy formatting aloud.\n- Respond promptly and allow natural interruption.';

    if (recentMessages.length > 0) {
      const historyBlock = recentMessages
        .map((m) => `${m.role === 'user' ? 'User' : 'Assistant'}: ${m.content.slice(0, 600)}`)
        .join('\n');
      systemInstruction += `\n\nRecent conversation context:\n${historyBlock}`;
    }

    let userTurnText = '';
    let assistantTurnText = '';
    let closed = false;
    let session: Awaited<ReturnType<typeof liveAi.live.connect>> | null = null;

    const flushTurnToDb = (saveUserEvenIfNoAssistant = false) => {
      const u = userTurnText.trim();
      const a = assistantTurnText.trim();
      userTurnText = '';
      assistantTurnText = '';

      if (!u && !a) return;
      if (!a && !saveUserEvenIfNoAssistant) return;

      const userMsg = u
        ? createMessage(userId, {
            conversationId,
            role: 'user',
            content: u,
          })
        : null;

      const assistantMsg = a
        ? createMessage(userId, {
            conversationId,
            role: 'assistant',
            content: a,
            providerId: 'gemini:gemini-4-live',
            modelId: 'gemini-4-live',
          })
        : null;

      if (
        u &&
        conversation &&
        (conversation.title === 'New conversation' || conversation.title === 'Voice conversation')
      ) {
        const cleanTitle = u.replace(/\s+/g, ' ').slice(0, 48);
        if (cleanTitle) {
          updateConversation(conversationId, userId, { title: cleanTitle });
        }
      }

      if (u && a && settings.enableMemoryExtraction) {
        maybeExtractMemories(
          userId,
          u,
          a,
          conversationId,
          conversation?.projectId ?? null
        ).catch(() => undefined);
      }

      if (clientWs.readyState === WebSocket.OPEN) {
        clientWs.send(
          JSON.stringify({
            type: 'turnComplete',
            conversationId,
            userMessage: userMsg,
            assistantMessage: assistantMsg,
          })
        );
      }
    };

    try {
      session = await liveAi.live.connect({
        model: 'gemini-4-live',
        config: {
          responseModalities: [Modality.AUDIO],
          inputAudioTranscription: {},
          outputAudioTranscription: {},
          speechConfig: {
            voiceConfig: {
              prebuiltVoiceConfig: { voiceName },
            },
          },
          systemInstruction,
        },
        callbacks: {
          onopen: () => {
            recordProviderSuccess('gemini:gemini-4-live');
            if (clientWs.readyState === WebSocket.OPEN) {
              clientWs.send(
                JSON.stringify({
                  type: 'ready',
                  conversationId,
                  voiceName,
                })
              );
            }
          },
          onmessage: (message: LiveServerMessage) => {
            if (closed) return;
            const content = message.serverContent;

            if (content?.inputTranscription?.text) {
              userTurnText += content.inputTranscription.text;
              if (clientWs.readyState === WebSocket.OPEN) {
                clientWs.send(
                  JSON.stringify({
                    type: 'inputTranscript',
                    text: userTurnText.trim(),
                  })
                );
              }
            }

            if (content?.outputTranscription?.text) {
              assistantTurnText += content.outputTranscription.text;
              if (clientWs.readyState === WebSocket.OPEN) {
                clientWs.send(
                  JSON.stringify({
                    type: 'outputTranscript',
                    text: assistantTurnText.trim(),
                  })
                );
              }
            }

            for (const part of content?.modelTurn?.parts ?? []) {
              if (part.inlineData?.data && clientWs.readyState === WebSocket.OPEN) {
                clientWs.send(
                  JSON.stringify({
                    type: 'audio',
                    data: part.inlineData.data,
                  })
                );
              }
            }

            if (content?.interrupted) {
              if (clientWs.readyState === WebSocket.OPEN) {
                clientWs.send(JSON.stringify({ type: 'interrupted' }));
              }
              flushTurnToDb(true);
            }

            if (content?.turnComplete) {
              flushTurnToDb(false);
            }
          },
          onerror: (err: unknown) => {
            const msg = err instanceof Error ? err.message : 'Live session error';
            const lower = msg.toLowerCase();
            recordProviderFailure(
              'gemini:gemini-4-live',
              msg,
              lower.includes('429') || lower.includes('quota') || lower.includes('resource_exhausted')
            );
            if (clientWs.readyState === WebSocket.OPEN) {
              clientWs.send(
                JSON.stringify({
                  type: 'error',
                  code: 'LIVE_SESSION_ERROR',
                  message: 'Voice session interrupted.',
                })
              );
            }
          },
          onclose: () => {
            if (!closed && clientWs.readyState === WebSocket.OPEN) {
              flushTurnToDb(true);
              clientWs.send(JSON.stringify({ type: 'closed' }));
            }
          },
        },
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const lower = msg.toLowerCase();
      recordProviderFailure(
        'gemini:gemini-4-live',
        msg,
        lower.includes('429') || lower.includes('quota') || lower.includes('resource_exhausted')
      );
      if (clientWs.readyState === WebSocket.OPEN) {
        clientWs.send(
          JSON.stringify({
            type: 'error',
            code: 'LIVE_CONNECT_FAILED',
            message: 'Real-time voice is temporarily unavailable.',
          })
        );
        clientWs.close();
      }
      return;
    }

    clientWs.on('message', (raw) => {
      if (closed || !session) return;
      try {
        const msg = JSON.parse(raw.toString()) as {
          type?: string;
          data?: string;
          text?: string;
        };
        if (msg.type === 'audio' && typeof msg.data === 'string' && msg.data.length > 0) {
          session.sendRealtimeInput({
            audio: { data: msg.data, mimeType: 'audio/pcm;rate=16000' },
          });
        } else if (msg.type === 'text' && typeof msg.text === 'string' && msg.text.trim()) {
          session.sendRealtimeInput({ text: msg.text.trim() });
        } else if (msg.type === 'stop') {
          closed = true;
          flushTurnToDb(true);
          session.close();
          clientWs.close();
        }
      } catch {
        // Ignore malformed client frames
      }
    });

    clientWs.on('close', () => {
      closed = true;
      flushTurnToDb(true);
      try {
        session?.close();
      } catch {
        // Ignore close errors
      }
    });
  });

  return wss;
}
