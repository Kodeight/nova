import React from 'react';

export const TemporaryChatIcon: React.FC<{ className?: string; strokeWidth?: number }> = ({
  className = 'w-4 h-4',
  strokeWidth = 2,
}) => (
  <svg
    xmlns="http://www.w3.org/2000/svg"
    className={`shrink-0 ${className}`}
    width="24"
    height="24"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth={strokeWidth}
    strokeLinecap="round"
    strokeLinejoin="round"
  >
    {/* Dashed circular speech bubble segments */}
    <path d="M12 3a9 9 0 0 1 6.1 2.38" />
    <path d="M20.66 9.5a9 9 0 0 1-.16 5.5" />
    <path d="M14.5 20.66a9 9 0 0 1-5.5-.16" />
    <path d="M5.38 18.1A9 9 0 0 1 3 12" />
    <path d="M3.86 8.2A9 9 0 0 1 8.2 3.86" />

    {/* Bottom-right speech bubble tail */}
    <path d="M20.2 17.6l.8 3.4-3.4-.8" />

    {/* Two horizontal inner lines (right-aligned) */}
    <line x1="7.5" y1="10.2" x2="16.5" y2="10.2" />
    <line x1="10.2" y1="13.8" x2="16.5" y2="13.8" />
  </svg>
);
