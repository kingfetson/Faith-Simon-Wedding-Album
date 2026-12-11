import { useEffect, useState } from 'react';
import {
  getCachedResolvedMediaUrl,
  isPersistentMediaUri,
  resolveMediaObjectUrl,
} from '../utils/mediaStore';

export function useResolvedMediaUrl(src?: string | null): {
  resolvedUrl: string;
  resolving: boolean;
  error: boolean;
} {
  const initialSync = getCachedResolvedMediaUrl(src);
  const [resolvedUrl, setResolvedUrl] = useState<string>(initialSync ?? '');
  const [resolving, setResolving] = useState<boolean>(
    Boolean(src && isPersistentMediaUri(src) && !initialSync)
  );
  const [error, setError] = useState<boolean>(false);

  useEffect(() => {
    if (!src) {
      setResolvedUrl('');
      setResolving(false);
      setError(false);
      return;
    }

    if (!isPersistentMediaUri(src)) {
      setResolvedUrl(src);
      setResolving(false);
      setError(false);
      return;
    }

    const syncHit = getCachedResolvedMediaUrl(src);
    if (syncHit) {
      setResolvedUrl(syncHit);
      setResolving(false);
      setError(false);
      return;
    }

    let cancelled = false;
    setResolvedUrl('');
    setResolving(true);
    setError(false);

    void resolveMediaObjectUrl(src)
      .then((objectUrl) => {
        if (cancelled) return;
        setResolvedUrl(objectUrl);
        setResolving(false);
        setError(false);
      })
      .catch(() => {
        if (cancelled) return;
        setResolvedUrl('');
        setResolving(false);
        setError(true);
      });

    return () => {
      cancelled = true;
    };
  }, [src]);

  return { resolvedUrl, resolving, error };
}
