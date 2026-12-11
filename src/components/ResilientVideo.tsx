import {
  forwardRef,
  useEffect,
  useRef,
  useState,
  type MutableRefObject,
  type VideoHTMLAttributes,
} from 'react';
import { Film, Loader2 } from 'lucide-react';
import { useResolvedMediaUrl } from '../hooks/useResolvedMediaUrl';

interface ResilientVideoProps extends Omit<VideoHTMLAttributes<HTMLVideoElement>, 'src' | 'poster'> {
  src?: string | null;
  poster?: string | null;
  fallbackTitle?: string;
  onErrorStateChange?: (failed: boolean) => void;
}

export const ResilientVideo = forwardRef<HTMLVideoElement, ResilientVideoProps>(
  function ResilientVideo(
    {
      src,
      poster,
      fallbackTitle,
      className = '',
      onErrorStateChange,
      onError,
      ...rest
    },
    forwardedRef
  ) {
    const rawSrc = src || '';
    const {
      resolvedUrl: resolvedSrc,
      resolving: resolvingSrc,
      error: resolveSrcError,
    } = useResolvedMediaUrl(rawSrc);
    const { resolvedUrl: resolvedPoster } = useResolvedMediaUrl(poster || '');
    const [videoError, setVideoError] = useState(false);
    const innerRef = useRef<HTMLVideoElement | null>(null);

    useEffect(() => {
      setVideoError(false);
    }, [rawSrc, resolvedSrc]);

    const isLegacyMissing = rawSrc.startsWith('/api/uploads/');
    const hasFailed = !rawSrc || resolveSrcError || videoError;

    useEffect(() => {
      onErrorStateChange?.(hasFailed);
    }, [hasFailed, onErrorStateChange]);

    const assignRef = (node: HTMLVideoElement | null) => {
      innerRef.current = node;
      if (typeof forwardedRef === 'function') {
        forwardedRef(node);
      } else if (forwardedRef) {
        (forwardedRef as MutableRefObject<HTMLVideoElement | null>).current = node;
      }
    };

    if (resolvingSrc && !resolvedSrc) {
      return (
        <div
          className={`flex flex-col items-center justify-center bg-[#121215] text-white/80 p-6 text-center ${className}`}
        >
          {resolvedPoster ? (
            <img
              src={resolvedPoster}
              alt=""
              className="absolute inset-0 w-full h-full object-cover opacity-40 pointer-events-none"
            />
          ) : null}
          <div className="relative z-10 flex flex-col items-center gap-2">
            <Loader2 className="w-6 h-6 animate-spin text-white/80" aria-hidden="true" />
            <span className="text-xs text-white/75">Loading wedding video...</span>
          </div>
        </div>
      );
    }

    if (hasFailed || !resolvedSrc) {
      return (
        <div
          className={`flex flex-col items-center justify-center bg-gradient-to-br from-[#1C1C20] to-[#111114] text-[#D4D4D8] p-6 text-center ${className}`}
          role="img"
          aria-label={fallbackTitle || 'Wedding video'}
        >
          <Film className="w-6 h-6 mb-2 text-[#74C69D]/80" aria-hidden="true" />
          <span className="font-serif text-base text-white line-clamp-2">
            {fallbackTitle || 'Wedding Film'}
          </span>
          <span className="mt-1.5 text-[11px] leading-snug text-white/65 max-w-[240px]">
            {isLegacyMissing
              ? 'Video unavailable after republish'
              : 'Video could not be loaded'}
          </span>
        </div>
      );
    }

    return (
      <video
        ref={assignRef}
        src={resolvedSrc}
        poster={resolvedPoster || undefined}
        className={className}
        onError={(e) => {
          setVideoError(true);
          onError?.(e);
        }}
        {...rest}
      />
    );
  }
);
