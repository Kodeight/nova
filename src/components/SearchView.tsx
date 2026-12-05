import React, { useState } from 'react';
import { ArrowLeft, MessageSquare, Search, Trash2, X } from 'lucide-react';
import type { ConversationItem } from '../types';
import { AmbientBackdrop } from './AmbientBackdrop';

interface SearchViewProps {
  conversations: ConversationItem[];
  activeConversationId: string | null;
  onSelectConversation: (id: string) => void;
  onDeleteConversation: (id: string) => Promise<void>;
  onClose: () => void;
  isLight?: boolean;
}

export const SearchView: React.FC<SearchViewProps> = ({
  conversations,
  activeConversationId,
  onSelectConversation,
  onDeleteConversation,
  onClose,
  isLight = false,
}) => {
  const [query, setQuery] = useState('');

  const filtered = query.trim()
    ? conversations.filter((c) => c.title.toLowerCase().includes(query.trim().toLowerCase()))
    : conversations;

  return (
    <div
      className={`fixed inset-0 z-50 flex flex-col overflow-y-auto nova-scroll pt-[max(20px,calc(env(safe-area-inset-top)+16px))] pb-[max(20px,env(safe-area-inset-bottom))] pl-[max(20px,env(safe-area-inset-left))] pr-[max(20px,env(safe-area-inset-right))] ${
        isLight ? 'nova-atmosphere-light text-slate-900' : 'nova-atmosphere-dark text-white'
      }`}
    >
      <AmbientBackdrop variant={isLight ? 'light' : 'dark'} />

      <div className="relative z-10 w-full max-w-2xl mx-auto space-y-6 my-auto">
        {/* Top Header Row */}
        <div className="flex items-center justify-between gap-3">
          <button
            type="button"
            onClick={onClose}
            className={`min-h-[44px] min-w-[44px] flex items-center justify-center rounded-xl transition-colors cursor-pointer ${
              isLight ? 'hover:bg-slate-200 text-slate-800' : 'hover:bg-white/10 text-white'
            }`}
            aria-label="Back to chat"
            title="Back"
          >
            <ArrowLeft className="w-5 h-5" />
          </button>
          <h2 className="font-display text-lg sm:text-xl font-semibold tracking-tight">Search chats</h2>
          <div className="w-11" />
        </div>

        {/* Search Input */}
        <div
          className={`flex items-center gap-3 px-4 min-h-[52px] rounded-2xl border text-sm transition-all ${
            isLight
              ? 'bg-white border-slate-200 text-slate-900 shadow-sm focus-within:border-blue-500'
              : 'bg-[#1C202E]/90 border-white/12 text-white shadow-lg focus-within:border-blue-400'
          }`}
        >
          <Search className={`w-5 h-5 shrink-0 ${isLight ? 'text-slate-400' : 'text-white/50'}`} />
          <input
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search all conversations..."
            autoFocus
            className="w-full bg-transparent outline-none text-sm placeholder:text-slate-400"
          />
          {query && (
            <button
              type="button"
              onClick={() => setQuery('')}
              className={`p-1.5 rounded-lg cursor-pointer ${
                isLight ? 'text-slate-400 hover:text-slate-700' : 'text-white/50 hover:text-white'
              }`}
              aria-label="Clear search"
            >
              <X className="w-4 h-4" />
            </button>
          )}
        </div>

        {/* Results List */}
        <div className="space-y-2">
          {filtered.length === 0 ? (
            <p className={`text-center py-12 text-sm ${isLight ? 'text-slate-500' : 'text-slate-400'}`}>
              {query ? 'No matching conversations found.' : 'No saved conversations yet.'}
            </p>
          ) : (
            filtered.map((conv) => {
              const isActive = conv.id === activeConversationId;
              return (
                <div
                  key={conv.id}
                  className={`group flex items-center justify-between gap-3 px-4 py-3 rounded-2xl border transition-all cursor-pointer ${
                    isActive
                      ? isLight
                        ? 'bg-blue-50 border-blue-200 text-blue-900'
                        : 'bg-blue-600/15 border-blue-500/30 text-white'
                      : isLight
                        ? 'bg-white/70 border-slate-200/80 hover:bg-white text-slate-800 shadow-xs'
                        : 'bg-[#13161F]/70 border-white/8 hover:bg-[#1C202E] text-slate-200 shadow-xs'
                  }`}
                  onClick={() => {
                    onSelectConversation(conv.id);
                    onClose();
                  }}
                >
                  <div className="flex items-center gap-3 min-w-0">
                    <span
                      className={`w-9 h-9 rounded-xl flex items-center justify-center shrink-0 ${
                        isLight ? 'bg-slate-100 text-slate-600' : 'bg-white/8 text-white/80'
                      }`}
                    >
                      <MessageSquare className="w-4 h-4" strokeWidth={1.75} />
                    </span>
                    <div className="min-w-0">
                      <p className="text-sm font-medium truncate">{conv.title || 'New conversation'}</p>
                      <p className={`text-[11px] truncate mt-0.5 ${isLight ? 'text-slate-400' : 'text-white/45'}`}>
                        {new Date(conv.updatedAt || conv.createdAt).toLocaleDateString(undefined, {
                          month: 'short',
                          day: 'numeric',
                          hour: '2-digit',
                          minute: '2-digit',
                        })}
                      </p>
                    </div>
                  </div>

                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      onDeleteConversation(conv.id);
                    }}
                    className="p-2 rounded-xl text-slate-400 hover:text-red-400 transition-colors cursor-pointer shrink-0 opacity-80 sm:opacity-0 sm:group-hover:opacity-100"
                    aria-label="Delete conversation"
                    title="Delete"
                  >
                    <Trash2 className="w-4 h-4" strokeWidth={1.75} />
                  </button>
                </div>
              );
            })
          )}
        </div>
      </div>
    </div>
  );
};
