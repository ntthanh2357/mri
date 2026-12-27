import { useState, useEffect, useCallback, useMemo } from 'react';
import { apiRequest } from '../../utils/apiClient';

/** Neutralizes spreadsheet formula injection (=, +, -, @, tab, CR) and quotes CSV cells safely. */
export function escapeCsvCell(val) {
  let s = String(val ?? '');
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\n;]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
}

export function formatAuditDate(value) {
  try {
    return new Date(value).toLocaleString('vi-VN');
  } catch {
    return String(value ?? '');
  }
}

export function buildAuditLogsCsv(logs = []) {
  const header = ['Thời gian', 'Người thực hiện', 'Email', 'Bệnh viện', 'Entity', 'Hành động', 'Chi tiết'];
  const rows = logs.map((log) => [
    formatAuditDate(log.createdAt),
    log.performedByName || log.performedBy || '',
    log.performedByEmail || '',
    log.hospitalName || 'Hệ thống',
    log.entity || '',
    log.action || '',
    log.details || '',
  ]);
  return [header, ...rows].map((r) => r.map(escapeCsvCell).join(',')).join('\n');
}

export function useAdminAuditLogs() {
  const [logs, setLogs] = useState([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [entityFilter, setEntityFilter] = useState('all');

  const fetchLogs = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const data = await apiRequest('/admin/audit-logs');
      setLogs(data.logs ?? []);
    } catch (err) {
      setError(err?.message || 'Đã xảy ra lỗi khi tải audit logs');
      setLogs([]);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchLogs();
  }, [fetchLogs]);

  const entitiesAvailable = useMemo(
    () => Array.from(new Set(logs.map((l) => l.entity).filter(Boolean))),
    [logs]
  );

  const filteredLogs = useMemo(() => {
    const q = searchQuery.toLowerCase();
    return logs.filter((log) => {
      const matchesSearch =
        !searchQuery ||
        String(log.action ?? '').toLowerCase().includes(q) ||
        String(log.entity ?? '').toLowerCase().includes(q) ||
        String(log.performedBy ?? '').toLowerCase().includes(q) ||
        (log.details ?? '').toLowerCase().includes(q);
      const matchesEntity = entityFilter === 'all' || log.entity === entityFilter;
      return matchesSearch && matchesEntity;
    });
  }, [logs, searchQuery, entityFilter]);

  return {
    logs,
    loading,
    error,
    searchQuery,
    setSearchQuery,
    entityFilter,
    setEntityFilter,
    entitiesAvailable,
    filteredLogs,
    fetchLogs,
  };
}

