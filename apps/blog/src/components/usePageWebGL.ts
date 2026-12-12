import { useEffect, useState, type RefObject } from 'react';
import { BLOG_EVENTS } from '@xc-wiki/toolbar-core';

/** A fresh session forces a remount even if React batches release and restore into one render. */
export function usePageWebGL(scene: RefObject<{ dispose(): void } | null>) {
  const [session, setSession] = useState<number | null>(0);
  useEffect(() => {
    let generation = 0;
    const release = () => {
      scene.current?.dispose();
      scene.current = null;
      setSession(null);
    };
    const restore = () => setSession(++generation);
    if (document.documentElement.hasAttribute('data-tool-webgl')) release();
    window.addEventListener(BLOG_EVENTS.WEBGL_RELEASE, release);
    window.addEventListener(BLOG_EVENTS.WEBGL_RESTORE, restore);
    return () => {
      window.removeEventListener(BLOG_EVENTS.WEBGL_RELEASE, release);
      window.removeEventListener(BLOG_EVENTS.WEBGL_RESTORE, restore);
    };
  }, [scene]);
  return session;
}
