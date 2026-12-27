import { useEffect, useRef } from 'react';
import { registerLogoutListener } from '../api/client.js';

const dirtyAt = new Map();

/** Đánh dấu một hoặc nhiều domain dữ liệu vừa bị thay đổi để màn hình trước tự làm mới khi focus lại. */
export const markDomainDirty = (...domains) => {
  const now = Date.now();
  domains
    .flat()
    .filter(Boolean)
    .forEach((domain) => {
      dirtyAt.set(String(domain), now);
    });
};

export const getDomainDirtyAt = (domain) => dirtyAt.get(String(domain)) || 0;

export const clearDirtyDomains = () => {
  dirtyAt.clear();
};

registerLogoutListener(clearDirtyDomains);

/**
 * Tự làm mới màn hình khi quay lại focus nếu domain liên quan đã bẩn hoặc dữ liệu quá hạn `staleMs`.
 * Giúp danh sách/bảng chờ đồng bộ tức thì sau thao tác ở màn chi tiết mà không spam API mỗi lần chuyển tab.
 */
export const useRefreshOnFocus = (
  navigation,
  reloadFn,
  { domains = [], staleMs = 15000, enabled = true } = {}
) => {
  const reloadRef = useRef(reloadFn);
  const domainsRef = useRef(domains);
  const lastLoadedAtRef = useRef(Date.now());

  reloadRef.current = reloadFn;
  domainsRef.current = domains;

  useEffect(() => {
    if (!enabled || !navigation || typeof navigation.addListener !== 'function') {
      return undefined;
    }

    const unsub = navigation.addListener('focus', () => {
      const now = Date.now();
      const tracked = Array.isArray(domainsRef.current) ? domainsRef.current : [];
      const maxDirty = tracked.reduce((max, d) => Math.max(max, getDomainDirtyAt(d)), 0);
      const isDirty = maxDirty > lastLoadedAtRef.current;
      const isStale = (now - lastLoadedAtRef.current) >= staleMs;

      if (!isDirty && !isStale) return;
      lastLoadedAtRef.current = now;
      Promise.resolve(reloadRef.current?.()).catch(() => {});
    });

    return () => {
      if (typeof unsub === 'function') unsub();
    };
  }, [navigation, staleMs, enabled]);
};

export default {
  markDomainDirty,
  getDomainDirtyAt,
  clearDirtyDomains,
  useRefreshOnFocus,
};

