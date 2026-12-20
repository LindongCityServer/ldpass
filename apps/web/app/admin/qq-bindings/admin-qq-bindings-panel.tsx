'use client';

import { useEffect, useState, type FormEvent } from 'react';
import { getJson, postJson } from '../../api-client';

interface AdminBotQqBinding {
  id: string;
  userId: string;
  username: string;
  scope: 'c2c' | 'group';
  status: 'active' | 'revoked';
  openIdMasked: string;
  groupOpenIdMasked: string | null;
  serverAccountName: string | null;
  serverAccountVerified: boolean;
  createdAt: string;
  lastSeenAt: string | null;
}

interface AdminQqLoginBinding {
  id: string;
  userId: string;
  username: string;
  nickname: string | null;
  openIdMasked: string;
  unionIdMasked: string | null;
  createdAt: string;
  lastLoginAt: string | null;
}

interface AdminQqBindingsResponse {
  botLinks: AdminBotQqBinding[];
  loginBindings: AdminQqLoginBinding[];
  counts: { botActive: number; botGroupActive: number; login: number };
}

type ScopeFilter = 'all' | 'c2c' | 'group';
type StatusFilter = 'active' | 'revoked' | 'all';

export function AdminQqBindingsPanel() {
  const [data, setData] = useState<AdminQqBindingsResponse | null>(null);
  const [keyword, setKeyword] = useState('');
  const [scope, setScope] = useState<ScopeFilter>('all');
  const [status, setStatus] = useState<StatusFilter>('active');
  const [isLoading, setIsLoading] = useState(true);
  const [message, setMessage] = useState<string | null>(null);
  const [revokingKey, setRevokingKey] = useState<string | null>(null);

  const load = async (search?: {
    keyword?: string;
    scope?: ScopeFilter;
    status?: StatusFilter;
  }) => {
    setIsLoading(true);
    setMessage(null);
    try {
      const params = new URLSearchParams();
      const nextKeyword = (search?.keyword ?? keyword).trim();
      const nextScope = search?.scope ?? scope;
      const nextStatus = search?.status ?? status;
      if (nextKeyword) {
        params.set('keyword', nextKeyword);
      }
      if (nextScope !== 'all') {
        params.set('scope', nextScope);
      }
      if (nextStatus !== 'all') {
        params.set('status', nextStatus);
      }
      const suffix = params.toString() ? `?${params.toString()}` : '';
      const result = await getJson<AdminQqBindingsResponse>(`/api/admin/qq-bindings${suffix}`);
      setData(result);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : '读取 QQ 绑定失败。');
    } finally {
      setIsLoading(false);
    }
  };

  useEffect(() => {
    void load({ keyword: '', scope: 'all', status: 'active' });
    // 首次加载使用默认筛选；后续查询由表单触发。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    void load();
  };

  const revokeBotLink = async (link: AdminBotQqBinding) => {
    if (!window.confirm(`确认解除「${link.username}」的 ${scopeLabel(link.scope)}绑定？`)) {
      return;
    }
    setRevokingKey(`bot:${link.id}`);
    setMessage(null);
    try {
      await postJson(`/api/admin/qq-bindings/${encodeURIComponent(link.id)}/revoke`, {});
      setMessage('已解除 QQ 机器人绑定。');
      await load();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : '解除 QQ 机器人绑定失败。');
    } finally {
      setRevokingKey(null);
    }
  };

  const revokeLoginBinding = async (binding: AdminQqLoginBinding) => {
    if (
      !window.confirm(
        `确认解除「${binding.username}」的 QQ 登录绑定？解除后该 QQ 不能直接登录这个账号。`,
      )
    ) {
      return;
    }
    setRevokingKey(`login:${binding.id}`);
    setMessage(null);
    try {
      await postJson(`/api/admin/qq-bindings/login/${encodeURIComponent(binding.id)}/revoke`, {});
      setMessage('已解除 QQ 登录绑定。');
      await load();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : '解除 QQ 登录绑定失败。');
    } finally {
      setRevokingKey(null);
    }
  };

  const botLinks = data?.botLinks ?? [];
  const loginBindings = data?.loginBindings ?? [];

  return (
    <section className="admin-panel" aria-labelledby="admin-qq-bindings-title">
      <div className="admin-panel-heading">
        <div>
          <p>平台管理</p>
          <h1 id="admin-qq-bindings-title">QQ 绑定</h1>
        </div>
      </div>

      {message ? (
        <div className="flow-notice" role="status" aria-live="polite">
          <span>{message}</span>
        </div>
      ) : null}

      <form className="audit-filter-grid" onSubmit={submit}>
        <label>
          <span>关键词</span>
          <input
            value={keyword}
            onChange={(event) => setKeyword(event.target.value)}
            placeholder="用户名、完整 openid、群 openid"
            maxLength={120}
          />
        </label>
        <label>
          <span>范围</span>
          <select value={scope} onChange={(event) => setScope(event.target.value as ScopeFilter)}>
            <option value="all">全部</option>
            <option value="c2c">单聊</option>
            <option value="group">群聊</option>
          </select>
        </label>
        <label>
          <span>状态</span>
          <select
            value={status}
            onChange={(event) => setStatus(event.target.value as StatusFilter)}
          >
            <option value="active">生效中</option>
            <option value="revoked">已解除</option>
            <option value="all">全部</option>
          </select>
        </label>
        <div className="audit-filter-actions">
          <button className="primary-action" type="submit" disabled={isLoading}>
            <span className="material-symbols-rounded" aria-hidden="true">
              search
            </span>
            <span>{isLoading ? '查询中' : '查询'}</span>
          </button>
        </div>
      </form>

      <div className="flow-notice" aria-label="绑定统计">
        <span>机器人生效绑定：{data?.counts.botActive ?? '—'}</span>
        <span>其中群聊：{data?.counts.botGroupActive ?? '—'}</span>
        <span>QQ 登录绑定：{data?.counts.login ?? '—'}</span>
      </div>

      <section className="admin-list-section" aria-labelledby="admin-bot-links-title">
        <div className="detail-section-heading">
          <h2 id="admin-bot-links-title">QQ 机器人绑定</h2>
          <p>只显示打码后的 openid；解除后该 QQ 在对应会话/群不再带账号上下文。</p>
        </div>
        {isLoading ? <p className="empty-note">正在读取绑定。</p> : null}
        {!isLoading && botLinks.length === 0 ? (
          <p className="empty-note">没有符合条件的机器人绑定。</p>
        ) : null}
        <div className="admin-list">
          {botLinks.map((link) => (
            <article className="admin-list-item" key={link.id}>
              <div className="admin-user-main">
                <strong>{link.username}</strong>
                <span className="admin-status-pill">{scopeLabel(link.scope)}</span>
                <span className="admin-status-pill">
                  {link.status === 'active' ? '生效中' : '已解除'}
                </span>
                <span>openid：{link.openIdMasked}</span>
                {link.groupOpenIdMasked ? <span>群：{link.groupOpenIdMasked}</span> : null}
                <span>
                  服务器账号：
                  {link.serverAccountName
                    ? `${link.serverAccountName}${link.serverAccountVerified ? '（已验证）' : '（未验证）'}`
                    : '未绑定'}
                </span>
                <span>创建：{formatDate(link.createdAt)}</span>
                <span>最近使用：{link.lastSeenAt ? formatDate(link.lastSeenAt) : '无'}</span>
                <span>用户 ID：{link.userId}</span>
              </div>
              {link.status === 'active' ? (
                <div className="admin-list-actions">
                  <button
                    className="secondary-action"
                    type="button"
                    disabled={revokingKey === `bot:${link.id}`}
                    onClick={() => void revokeBotLink(link)}
                  >
                    <span className="material-symbols-rounded" aria-hidden="true">
                      link_off
                    </span>
                    <span>{revokingKey === `bot:${link.id}` ? '解除中' : '解除绑定'}</span>
                  </button>
                </div>
              ) : null}
            </article>
          ))}
        </div>
      </section>

      <section className="admin-list-section" aria-labelledby="admin-login-links-title">
        <div className="detail-section-heading">
          <h2 id="admin-login-links-title">QQ 登录绑定</h2>
          <p>
            QQ 互联登录绑定。解除后该 QQ 不能直接登录对应账号；QQ 一键开通且尚未设置密码的账号
            可能因此无法登录，请先让用户设置密码再解除。
          </p>
        </div>
        {!isLoading && loginBindings.length === 0 ? (
          <p className="empty-note">没有符合条件的 QQ 登录绑定。</p>
        ) : null}
        <div className="admin-list">
          {loginBindings.map((binding) => (
            <article className="admin-list-item" key={binding.id}>
              <div className="admin-user-main">
                <strong>{binding.username}</strong>
                <span className="admin-status-pill">QQ 登录</span>
                <span>昵称：{binding.nickname ?? '未提供'}</span>
                <span>openid：{binding.openIdMasked}</span>
                {binding.unionIdMasked ? <span>unionid：{binding.unionIdMasked}</span> : null}
                <span>绑定：{formatDate(binding.createdAt)}</span>
                <span>
                  最近登录：
                  {binding.lastLoginAt ? formatDate(binding.lastLoginAt) : '从未通过 QQ 登录'}
                </span>
                <span>用户 ID：{binding.userId}</span>
              </div>
              <div className="admin-list-actions">
                <button
                  className="secondary-action"
                  type="button"
                  disabled={revokingKey === `login:${binding.id}`}
                  onClick={() => void revokeLoginBinding(binding)}
                >
                  <span className="material-symbols-rounded" aria-hidden="true">
                    link_off
                  </span>
                  <span>{revokingKey === `login:${binding.id}` ? '解除中' : '解除绑定'}</span>
                </button>
              </div>
            </article>
          ))}
        </div>
      </section>
    </section>
  );
}

function scopeLabel(scope: 'c2c' | 'group'): string {
  return scope === 'group' ? '群聊' : '单聊';
}

function formatDate(value: string): string {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? '未知' : date.toLocaleString('zh-CN');
}
