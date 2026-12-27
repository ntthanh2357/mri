import { get, post } from '../client.js';

export const adminApi = {
  getUsers: () => get('/admin/users'),
  getUserById: (id) => get(`/admin/users/${id}`),
  toggleLock: (data) => post('/admin/users/lock', data),
  getStats: () => get('/admin/stats'),
  getAuditLogs: (params = {}) => {
    const query = new URLSearchParams(params).toString();
    return get(`/admin/audit-logs${query ? `?${query}` : ''}`);
  },
  getAiModels: () => get('/admin/ai-models'),
};

export default adminApi;
