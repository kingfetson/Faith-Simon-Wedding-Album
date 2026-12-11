import { useEffect, useState } from 'react';
import { Camera, Loader2 } from 'lucide-react';
import { useResolvedMediaUrl } from '../hooks/useResolvedMediaUrl';

interface ResilientImageProps {
  src: string;
  alt: string;
  className?: string;
  fallbackTitle?: string;
  width?: number;
  height?: number;
  eager?: boolean;
  silentError?: boolean;
  onErrorStateChange?: (failed: boolean) => void;
}

export function ResilientImage({
  src,
  alt,
  className = '',
  fallbackTitle,
  width,
  height,
  eager = false,
  silentError = false,
  onErrorStateChange,
}: ResilientImageProps) {
  const { resolvedUrl, resolving, error: resolveError } = useResolvedMediaUrl(src);
  const [imgError, setImgError] = useState(false);

  useEffect(() => {
    setImgError(false);
  }, [src, resolvedUrl]);

  const isLegacyMissing = src.startsWith('/api/uploads/');
  const hasFailed = !src || resolveError || imgError;

  useEffect(() => {
    onErrorStateChange?.(hasFailed);
  }, [hasFailed, onErrorStateChange]);

  if (resolving && !resolvedUrl) {
    if (silentError) return null;
    return (
      <div
        className={`flex flex-col items-center justify-center min-h-[160px] bg-gradient-to-br from-[#F2EFE9] to-[#E6E2D8] dark:from-[#1C1C20] dark:to-[#141416] text-[#52525B] dark:text-[#A1A1AA] p-4 ${className}`}
        role="img"
        aria-label={alt}
      >
        <Loader2
          className="w-5 h-5 animate-spin text-[#1B4332]/70 dark:text-[#74C69D]/80"
          aria-hidden="true"
        />
      </div>
    );
  }

  if (hasFailed || !resolvedUrl) {
    if (silentError) return null;
    return (
      <div
        className={`flex flex-col items-center justify-center min-h-[200px] bg-gradient-to-br from-[#F2EFE9] to-[#E6E2D8] dark:from-[#1C1C20] dark:to-[#141416] text-[#52525B] dark:text-[#A1A1AA] p-6 text-center ${className}`}
        role="img"
        aria-label={alt}
      >
        <Camera
          className="w-6 h-6 mb-2 text-[#1B4332]/60 dark:text-[#74C69D]/70"
          aria-hidden="true"
        />
        <span className="font-serif text-base text-[#18181B] dark:text-[#F4F4F5] line-clamp-2">
          {fallbackTitle || 'Wedding Moment'}
        </span>
        {isLegacyMissing && (
          <span className="mt-1.5 text-[11px] leading-snug text-[#71717A] dark:text-[#A1A1AA] max-w-[220px]">
            Photo unavailable after republish
          </span>
        )}
      </div>
    );
  }

  return (
    <img
      src={resolvedUrl}
      alt={alt}
      width={width}
      height={height}
      referrerPolicy="no-referrer"
      onError={() => setImgError(true)}
      className={className}
      loading={eager ? 'eager' : 'lazy'}
      decoding="async"
    />
  );
}
