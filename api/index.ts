import type { IncomingMessage, ServerResponse } from 'node:http';
import { app } from '../server/app.ts';

function restoreRewrittenApiUrl(rawUrl: string | undefined): string {
  const input = rawUrl || '/';
  try {
    const parsed = new URL(input, 'http://localhost');
    const rewrittenPath = parsed.searchParams.get('__nova_path');
    if (!rewrittenPath) {
      return input;
    }
    parsed.searchParams.delete('__nova_path');
    const normalizedPath = rewrittenPath.startsWith('/') ? rewrittenPath : `/${rewrittenPath}`;
    const safePath = normalizedPath.startsWith('/api') ? normalizedPath : `/api${normalizedPath}`;
    const remainingQuery = parsed.searchParams.toString();
    return remainingQuery ? `${safePath}?${remainingQuery}` : safePath;
  } catch {
    return input;
  }
}

export default function handler(req: IncomingMessage, res: ServerResponse): void {
  req.url = restoreRewrittenApiUrl(req.url);
  app(req as unknown as Parameters<typeof app>[0], res as unknown as Parameters<typeof app>[1]);
}
