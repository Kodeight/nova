import React, { useState } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import remarkMath from 'remark-math';
import rehypeKatex from 'rehype-katex';
import hljs from 'highlight.js';
import { Check, Copy } from 'lucide-react';

interface CodeBlockProps {
  className?: string;
  children?: React.ReactNode;
}

const CodeBlock: React.FC<CodeBlockProps> = ({ className, children }) => {
  const [copied, setCopied] = useState(false);
  const match = /language-([\w-]+)/.exec(className || '');
  const language = match ? match[1] : '';
  const codeText = String(children ?? '').replace(/\n$/, '');

  const isBlock = Boolean(match) || codeText.includes('\n');

  if (!isBlock) {
    return (
      <code className="px-1.5 py-0.5 rounded-md bg-[#1C202E]/90 text-[0.86em] font-mono text-sky-200 border border-white/[0.06]">
        {children}
      </code>
    );
  }

  let highlighted = '';
  try {
    if (language && hljs.getLanguage(language)) {
      highlighted = hljs.highlight(codeText, { language }).value;
    } else {
      highlighted = hljs.highlightAuto(codeText).value;
    }
  } catch {
    highlighted = '';
  }

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(codeText);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      // Clipboard fallback ignored
    }
  };

  return (
    <div className="my-4 rounded-2xl overflow-hidden bg-[#13161F] border border-white/[0.09] shadow-sm">
      <div className="flex items-center justify-between px-4 py-2 bg-[#1C202E]/80 border-b border-white/[0.08] text-xs text-slate-400">
        <span className="font-mono lowercase tracking-tight text-slate-300">{language || 'code'}</span>
        <button
          type="button"
          onClick={handleCopy}
          className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-slate-300 hover:text-white hover:bg-white/8 transition-colors cursor-pointer whitespace-nowrap shrink-0"
          aria-label="Copy code"
        >
          {copied ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
          <span>{copied ? 'Copied' : 'Copy'}</span>
        </button>
      </div>
      <pre className="p-4 overflow-x-auto text-[13px] leading-[1.6] font-mono text-slate-100 nova-scroll">
        {highlighted ? (
          <code className="hljs font-mono" dangerouslySetInnerHTML={{ __html: highlighted }} />
        ) : (
          <code className="font-mono">{codeText}</code>
        )}
      </pre>
    </div>
  );
};

function sanitizeHref(href?: string): string | undefined {
  if (!href) return undefined;
  try {
    const parsed = new URL(href, window.location.origin);
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:' || parsed.protocol === 'mailto:') {
      return parsed.href;
    }
  } catch {
    return undefined;
  }
  return undefined;
}

export const MarkdownMessage: React.FC<{ content: string; isLight?: boolean }> = React.memo(
  ({ content, isLight = false }) => {
    return (
      <div className={`nova-prose ${isLight ? 'text-slate-800' : 'text-slate-100'}`}>
        <ReactMarkdown
          remarkPlugins={[remarkGfm, remarkMath]}
          rehypePlugins={[rehypeKatex]}
          components={{
            code: CodeBlock,
            a: ({ href, children }) => {
              const safe = sanitizeHref(href);
              if (!safe) return <span>{children}</span>;
              return (
                <a
                  href={safe}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="text-sky-400 hover:text-sky-300 underline underline-offset-3"
                >
                  {children}
                </a>
              );
            },
            table: ({ children }) => (
              <div className="overflow-x-auto my-3.5 rounded-xl border border-white/10 nova-scroll">
                <table>{children}</table>
              </div>
            ),
          }}
        >
          {content}
        </ReactMarkdown>
      </div>
    );
  }
);
