import { useEffect, useState } from 'react';

/** Pages reached by the address (so links can be shared): #/feed, #/u/<username>, #/s/<shareId>, #/admin. */
export type Route =
  | { page: 'app' }
  | { page: 'admin' }
  | { page: 'feed'; tab: 'following' | 'discover' }
  | { page: 'profile'; username: string }
  | { page: 'share'; id: string };

export function parseRoute(hash: string): Route {
  const h = hash.replace(/^#\/?/, '');
  if (h === 'admin') return { page: 'admin' };
  if (h === 'feed') return { page: 'feed', tab: 'following' };
  if (h === 'feed/discover' || h === 'discover') return { page: 'feed', tab: 'discover' };
  let m = h.match(/^u\/(\w{1,40})\/?$/);
  if (m) return { page: 'profile', username: m[1] };
  m = h.match(/^s\/([\w-]{6,64})\/?$/);
  if (m) return { page: 'share', id: m[1] };
  return { page: 'app' };
}

/** The current page, following the address bar. */
export function useRoute(): Route {
  const [route, setRoute] = useState(() => parseRoute(location.hash));
  useEffect(() => {
    const on = () => setRoute(parseRoute(location.hash));
    window.addEventListener('hashchange', on);
    return () => window.removeEventListener('hashchange', on);
  }, []);
  return route;
}

export function go(hash: string) {
  location.hash = hash;
}

/** Back to the editor: drop the page from the address. */
export function closePage() {
  history.pushState(null, '', location.pathname + location.search);
  window.dispatchEvent(new HashChangeEvent('hashchange'));
}
