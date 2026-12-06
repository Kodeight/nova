import type { IncomingMessage, Server as HttpServer } from 'node:http';
import { WebSocketServer, WebSocket } from 'ws';
import { Modality, type LiveServerMessage } from '@google/genai';
import {
  ensureRequestSessionSynced,
  verifyBearerToken,
  verifyRefreshCookieReadOnly,
} from './auth.ts';
import {
  createConversation,
  createMessage,
  ensureStoreReady,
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
    await ensureStoreReady();
    const syntheticReq = {
      headers: {
        ...req.headers,
        authorization: token ? `Bearer ${token}` : req.headers.authorization,
      },
    } as unknown as import('express').Request;
    await ensureRequestSessionSynced(syntheticReq);

    const cookieAuth = verifyRefreshCookieReadOnly(syntheticReq);
    let user = verifyBearerToken(token) || cookieAuth?.user || null;
    if (!user) {
      await ensureRequestSessionSynced(syntheticReq, { forceSync: true });
      user = verifyBearerToken(token) || verifyRefreshCookieReadOnly(syntheticReq)?.user || null;
    }
    if (!user) {
      clientWs.send(
        JSON.stringify({
          type: 'error',
          code: 'UNAUTHORIZED',
          message: 'Please sign in to start a voice conversation.',
        })
      );
      clientWs.close(4001, 'UNAUTHORIZED');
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
      clientWs.close(4003, 'NO_LIVE_PROVIDER');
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
      voiceMode: true,
    });

    if (recentMessages.length > 0) {
      const historyBlock = recentMessages
        .map((m) => `${m.role === 'user' ? 'User' : 'Nova'}: ${m.content.slice(0, 600)}`)
        .join('\n');
      systemInstruction += `\n\nRecent conversation context:\n${historyBlock}`;
    }

    let userTurnText = '';
    let assistantTurnText = '';
    let closed = false;
    let setupDone = false;
    let isAlive = true;
    let session: Awaited<ReturnType<typeof liveAi.live.connect>> | null = null;
    let rejectSetup: ((err: Error) => void) | null = null;

    const heartbeatTimer = setInterval(() => {
      if (closed || clientWs.readyState !== WebSocket.OPEN) return;
      if (!isAlive) {
        clientWs.terminate();
        return;
      }
      isAlive = false;
      try {
        clientWs.ping();
      } catch {
        // Ignore ping errors
      }
    }, 20_000);

    clientWs.on('pong', () => {
      isAlive = true;
    });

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
      const setupAbortPromise = new Promise<never>((_, reject) => {
        rejectSetup = reject;
      });
      const setupTimeoutTimer = setTimeout(() => {
        rejectSetup?.(new Error('Gemini Live setup timed out.'));
      }, 12_000);

      try {
        session = await Promise.race([
          liveAi.live.connect({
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
                // Wait until setupComplete resolves before signaling 'ready' to the client
              },
              onmessage: (message: LiveServerMessage) => {
                if (closed) return;
                const content = message.serverContent;

                if (content?.interimInputTranscription?.text) {
                  if (clientWs.readyState === WebSocket.OPEN) {
                    clientWs.send(
                      JSON.stringify({
                        type: 'interimInputTranscript',
                        text: (userTurnText + content.interimInputTranscription.text).trim(),
                      })
                    );
                  }
                }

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
                        mimeType: part.inlineData.mimeType || 'audio/pcm;rate=24000',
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
                  if (clientWs.readyState === WebSocket.OPEN) {
                    clientWs.send(JSON.stringify({ type: 'modelTurnDone' }));
                  }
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
                if (!setupDone) {
                  rejectSetup?.(new Error(msg));
                  return;
                }
                if (!closed && clientWs.readyState === WebSocket.OPEN) {
                  clientWs.send(
                    JSON.stringify({
                      type: 'error',
                      code: 'LIVE_SESSION_ERROR',
                      message: 'Voice session interrupted.',
                    })
                  );
                }
              },
              onclose: (ev: unknown) => {
                const closeEv = ev as { code?: number; reason?: string } | undefined;
                if (!setupDone) {
                  rejectSetup?.(
                    new Error(
                      `Live upstream closed during setup (${closeEv?.code ?? 'unknown'}: ${closeEv?.reason || 'no reason'})`
                    )
                  );
                  return;
                }
                if (!closed && clientWs.readyState === WebSocket.OPEN) {
                  flushTurnToDb(true);
                  clientWs.send(
                    JSON.stringify({
                      type: 'closed',
                      conversationId,
                      code: closeEv?.code,
                    })
                  );
                  clientWs.close(1012, 'LIVE_UPSTREAM_CLOSED');
                }
              },
            },
          }),
          setupAbortPromise,
        ]);
      } finally {
        clearTimeout(setupTimeoutTimer);
      }

      setupDone = true;
      recordProviderSuccess('gemini:gemini-4-live');

      if (closed || clientWs.readyState !== WebSocket.OPEN) {
        try {
          session.close();
        } catch {
          // Ignore close error
        }
        return;
      }

      clientWs.send(
        JSON.stringify({
          type: 'ready',
          conversationId,
          voiceName,
        })
      );
    } catch (err) {
      clearInterval(heartbeatTimer);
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
            message: 'Switching to high-compatibility voice mode…',
          })
        );
        clientWs.close(1011, 'LIVE_CONNECT_FAILED');
      }
      return;
    }

    clientWs.on('message', (raw) => {
      isAlive = true;
      if (closed) return;
      try {
        const msg = JSON.parse(raw.toString()) as {
          type?: string;
          data?: string;
          mimeType?: string;
          text?: string;
        };
        if (msg.type === 'ping') {
          if (clientWs.readyState === WebSocket.OPEN) {
            clientWs.send(JSON.stringify({ type: 'pong', ts: Date.now() }));
          }
          return;
        }
        if (!session) return;
        if (msg.type === 'audio' && typeof msg.data === 'string' && msg.data.length > 0) {
          session.sendRealtimeInput({
            audio: {
              data: msg.data,
              mimeType: msg.mimeType || 'audio/pcm;rate=16000',
            },
          });
        } else if (msg.type === 'audioStreamEnd') {
          session.sendRealtimeInput({ audioStreamEnd: true });
        } else if (msg.type === 'text' && typeof msg.text === 'string' && msg.text.trim()) {
          session.sendRealtimeInput({ text: msg.text.trim() });
        } else if (msg.type === 'stop') {
          closed = true;
          clearInterval(heartbeatTimer);
          flushTurnToDb(true);
          session.close();
          clientWs.close(1000, 'CLIENT_STOPPED');
        }
      } catch {
        // Ignore malformed client frames
      }
    });

    clientWs.on('close', () => {
      closed = true;
      clearInterval(heartbeatTimer);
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
