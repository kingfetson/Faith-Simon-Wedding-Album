interface MonogramCrestProps {
  title?: string;
  variant?: 'seal' | 'engraved';
  size?: 'sm' | 'md' | 'lg';
  className?: string;
}

function extractCoupleMonogram(title = 'Faith & Simon'): [string, string] {
  const cleaned = title.replace(/wedding album/gi, '').trim();
  const ampSplit = cleaned.split(/\s*(?:&|\band\b|\+|·)\s*/i).filter(Boolean);
  if (ampSplit.length >= 2) {
    return [
      ampSplit[0].charAt(0).toUpperCase() || 'F',
      ampSplit[1].charAt(0).toUpperCase() || 'S',
    ];
  }
  const words = cleaned.split(/\s+/).filter(Boolean);
  if (words.length >= 2) {
    return [
      words[0].charAt(0).toUpperCase() || 'F',
      words[1].charAt(0).toUpperCase() || 'S',
    ];
  }
  return ['F', 'S'];
}

export function MonogramCrest({
  title = 'Faith & Simon',
  variant = 'seal',
  size = 'md',
  className = '',
}: MonogramCrestProps) {
  const [firstInitial, secondInitial] = extractCoupleMonogram(title);
  const sizeClass =
    size === 'sm'
      ? 'w-11 h-11'
      : size === 'lg'
        ? 'w-20 h-20'
        : 'w-14 h-14';

  if (variant === 'engraved') {
    return (
      <span
        className={`inline-flex items-center justify-center shrink-0 select-none ${sizeClass} ${className}`}
        aria-label={`${firstInitial} and ${secondInitial} wedding monogram`}
      >
        <svg viewBox="0 0 100 100" className="w-full h-full">
          <circle
            cx="50"
            cy="50"
            r="46"
            fill="none"
            className="stroke-[#C9A96E] dark:stroke-[#D4B475]"
            strokeWidth="1.4"
          />
          <circle
            cx="50"
            cy="50"
            r="40"
            fill="none"
            className="stroke-[#C9A96E]/55 dark:stroke-[#D4B475]/55"
            strokeWidth="0.9"
            strokeDasharray="2 3"
          />
          <text
            x="33"
            y="59"
            textAnchor="middle"
            className="fill-[#1B4332] dark:fill-[#E6D1A7] font-serif text-[32px] font-medium"
          >
            {firstInitial}
          </text>
          <text
            x="50"
            y="57"
            textAnchor="middle"
            className="fill-[#C9A96E] dark:fill-[#D4B475] font-serif italic text-[17px]"
          >
            &amp;
          </text>
          <text
            x="67"
            y="59"
            textAnchor="middle"
            className="fill-[#1B4332] dark:fill-[#E6D1A7] font-serif text-[32px] font-medium"
          >
            {secondInitial}
          </text>
        </svg>
      </span>
    );
  }

  return (
    <span
      className={`inline-flex items-center justify-center shrink-0 select-none drop-shadow-sm ${sizeClass} ${className}`}
      aria-label={`${firstInitial} and ${secondInitial} wax seal crest`}
    >
      <svg viewBox="0 0 120 120" className="w-full h-full">
        <defs>
          <radialGradient id="weddingWaxGrad" cx="38%" cy="32%" r="68%">
            <stop offset="0%" stopColor="#2D6A4F" />
            <stop offset="55%" stopColor="#1B4332" />
            <stop offset="100%" stopColor="#10281E" />
          </radialGradient>
          <linearGradient id="weddingGoldGrad" x1="0%" y1="0%" x2="100%" y2="100%">
            <stop offset="0%" stopColor="#F3E5AB" />
            <stop offset="50%" stopColor="#C9A96E" />
            <stop offset="100%" stopColor="#9E7B3B" />
          </linearGradient>
        </defs>

        {/* Organic scalloped wax-seal outer contour */}
        <path
          d="M60 4 C69 4 75 9 83 11 C91 13 98 18 103 25 C108 32 112 39 114 48 C116 57 115 66 112 75 C109 84 104 92 97 98 C90 105 82 111 72 114 C63 117 53 116 44 113 C35 110 26 105 19 98 C13 91 8 82 6 72 C4 62 5 52 8 42 C11 33 16 24 24 18 C32 12 41 6 51 5 C54 4 57 4 60 4 Z"
          fill="url(#weddingWaxGrad)"
          stroke="url(#weddingGoldGrad)"
          strokeWidth="1.8"
        />

        {/* Recessed stamped wax ring */}
        <circle
          cx="60"
          cy="60"
          r="42"
          fill="none"
          stroke="url(#weddingGoldGrad)"
          strokeWidth="1.3"
          opacity="0.9"
        />
        <circle
          cx="60"
          cy="60"
          r="37"
          fill="none"
          stroke="url(#weddingGoldGrad)"
          strokeWidth="0.7"
          opacity="0.55"
        />

        {/* Delicate olive/laurel accents top & bottom */}
        <path
          d="M47 28 Q60 22 73 28"
          fill="none"
          stroke="url(#weddingGoldGrad)"
          strokeWidth="1.1"
          strokeLinecap="round"
        />
        <circle cx="60" cy="24" r="1.8" fill="url(#weddingGoldGrad)" />
        <path
          d="M47 92 Q60 98 73 92"
          fill="none"
          stroke="url(#weddingGoldGrad)"
          strokeWidth="1.1"
          strokeLinecap="round"
        />
        <circle cx="60" cy="96" r="1.8" fill="url(#weddingGoldGrad)" />

        {/* Engraved serif initials */}
        <text
          x="40"
          y="70"
          textAnchor="middle"
          fill="url(#weddingGoldGrad)"
          className="font-serif text-[34px] font-semibold"
        >
          {firstInitial}
        </text>
        <text
          x="60"
          y="67"
          textAnchor="middle"
          fill="#F3E5AB"
          className="font-serif italic text-[17px]"
        >
          &amp;
        </text>
        <text
          x="80"
          y="70"
          textAnchor="middle"
          fill="url(#weddingGoldGrad)"
          className="font-serif text-[34px] font-semibold"
        >
          {secondInitial}
        </text>
      </svg>
    </span>
  );
}
