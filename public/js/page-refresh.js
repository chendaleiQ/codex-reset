'use strict';

const resetPageRefresh = (tracker, ...loadedTargets) => {
  const url = new URL(location.href);
  const requested = url.searchParams.get('_cv');
  const [target, count] = requested?.split('.') || [];
  let previous = history.state?.resetRefresh;
  if (requested !== null) {
    previous = {target, count: Number(count) || 1, at: Date.now()};
    url.searchParams.delete('_cv');
    history.replaceState({...history.state, resetRefresh: previous}, '', url);
  }
  const storageKey = version => `resets-refresh-${tracker}-${url.pathname}-${version}`;
  for (const target of loadedTargets) {
    if (target) {
      try { sessionStorage.removeItem(storageKey(target)); } catch {}
    }
  }
  let navigating = false;

  return target => {
    if (navigating || loadedTargets.includes(target)) return;
    const key = storageKey(target);
    let attempt = previous?.target === target ? previous : {count: 0, at: 0};
    try {
      const saved = JSON.parse(sessionStorage.getItem(key));
      if (saved?.count >= attempt.count) attempt = saved;
    } catch {}
    const maxAttempts = /^(?:[0-9a-f]{64}|mode-.+-(?:beg|thanks))$/.test(target) ? 3 : 1;
    const now = Date.now();
    if (attempt.count >= maxAttempts || (attempt.count && now - attempt.at < 60_000)) return;
    previous = {target, count: attempt.count + 1, at: now};
    try { sessionStorage.setItem(key, JSON.stringify(previous)); } catch {}
    navigating = true;
    const next = new URL(url);
    next.searchParams.set('_cv', `${target}.${previous.count}`);
    location.replace(next.href);
  };
};
