'use client';

import { useEffect, useState, type FormEvent } from 'react';
import { deleteJson, getJson, postJson } from '../../api-client';
import { BackofficeTopbarPageActions } from '../../backoffice-shell';

interface AdminApiTokenItem {
  id: string;
  name: string;
  tokenPrefix: string;
  ownerUserId: string;
  ownerUsername: string;
  ownerRole: string;
  createdBy: string;
  createdAt: string;
  expiresAt: string | null;
  lastUsedAt: string | null;
  revokedAt: string | null;
  revokedBy: string | null;
  status: 'active' | 'expired' | 'revoked';
}

interface AdminApiTokenOwner {
  id: string;
  username: string;
  role: string;
}

interface AdminApiTokenListResponse {
  items: AdminApiTokenItem[];
  viewer: {
    userId: string;
    username: string;
    email: string;
    role: string;
  };
  canManageOthers: boolean;
  scope: 'self' | 'all';
  owners: AdminApiTokenOwner[];
}

interface AdminApiTokenCreateResponse {
  item: AdminApiTokenItem;
  token: string;
}

const expiryOptions = [
  { value: '7', label: '7 天' },
  { value: '30', label: '30 天' },
  { value: '90', label: '90 天' },
  { value: '365', label: '365 天' },
  { value: '0', label: '永不过期' },
] as const;

export function AdminApiTokensPanel() {
  const [data, setData] = useState<AdminApiTokenListResponse | null>(null);
  const [showAll, setShowAll] = useState(false);
  const [name, setName] = useState('');
  const [expiresInDays, setExpiresInDays] = useState('30');
  const [ownerId, setOwnerId] = useState('self');
  const [created, setCreated] = useState<{
    name: string;
    token: string;
    ownerUsername: string;
  } | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [isCreating, setIsCreating] = useState(false);
  const [revokingId, setRevokingId] = useState<string | null>(null);

  const loadTokens = async (all = showAll) => {
    setIsLoading(true);
    setMessage(null);

    try {
      const result = await getJson<AdminApiTokenListResponse>(
        `/api/admin/api-tokens${all ? '?scope=all' : ''}`,
      );
      setData(result);
    } catch (error) {
      setData(null);
      setMessage(error instanceof Error ? error.message : '读取管理员 Token 失败。');
    } finally {
      setIsLoading(false);
    }
  };

  useEffect(() => {
    void loadTokens();
    // 仅首次进入时读取当前范围，之后由切换按钮显式刷新。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const createToken = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const trimmedName = name.trim();
    if (!trimmedName) {
      setMessage('请输入 Token 名称。');
      return;
    }

    setIsCreating(true);
    setMessage(null);

    try {
      const result = await postJson<AdminApiTokenCreateResponse>('/api/admin/api-tokens', {
        name: trimmedName,
        expiresInDays: Number(expiresInDays),
        ...(ownerId !== 'self' ? { ownerUserId: ownerId } : {}),
      });
      setCreated({
        name: result.item.name,
        token: result.token,
        ownerUsername: result.item.ownerUsername,
      });
      setName('');
      setOwnerId('self');
      setMessage(`已生成 Token：${result.item.name}。请立即复制保存，关闭提示后无法再次查看。`);
      await loadTokens();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : '生成 Token 失败。');
    } finally {
      setIsCreating(false);
    }
  };

  const revokeToken = async (item: AdminApiTokenItem) => {
    if (!window.confirm(`撤销 Token「${item.name}」？使用该 Token 的脚本会立即失效。`)) {
      return;
    }

    setRevokingId(item.id);
    setMessage(null);

    try {
      await deleteJson(`/api/admin/api-tokens/${encodeURIComponent(item.id)}`);
      setMessage(`已撤销 Token：${item.name}。`);
      await loadTokens();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : '撤销 Token 失败。');
    } finally {
      setRevokingId(null);
    }
  };

  const copyCreatedToken = async () => {
    if (!created) {
      return;
    }

    try {
      await navigator.clipboard.writeText(created.token);
      setMessage('Token 已复制到剪贴板。');
    } catch {
      setMessage('浏览器不允许自动复制，请手动选中 Token。');
    }
  };

  const switchScope = (nextShowAll: boolean) => {
    setShowAll(nextShowAll);
    void loadTokens(nextShowAll);
  };

  const canManageOthers = data?.canManageOthers === true;
  const ownerOptions = (data?.owners ?? []).filter((owner) => owner.id !== data?.viewer.userId);

  return (
    <>
      <BackofficeTopbarPageActions>
        <div className="admin-list-actions">
          <button
            className="secondary-action"
            type="button"
            onClick={() => void loadTokens()}
            title="刷新"
          >
            <span className="material-symbols-rounded" aria-hidden="true">
              refresh
            </span>
            <span>刷新</span>
          </button>
        </div>
      </BackofficeTopbarPageActions>

      <section className="admin-panel" aria-labelledby="admin-api-token-title">
        <div className="admin-panel-heading">
          <div>
            <p>平台管理</p>
            <h1 id="admin-api-token-title">管理员 Token</h1>
          </div>
        </div>

        <p className="empty-note">
          管理员 Token 可用于请求 `/api/admin/*` 后台接口，请通过 `x-ldpass-admin-token` 或
          `Authorization: Bearer` 传递。Token 只在生成时显示一次，请妥善保存。
          每个管理员可以查看和撤销自己的 Token；超级管理员可以查看、替其他管理员生成和撤销。
        </p>

        {message ? (
          <div className="flow-notice" role="status" aria-live="polite">
            <span>{message}</span>
          </div>
        ) : null}

        {created ? (
          <div className="admin-list-section" role="alert">
            <div className="detail-section-heading">
              <h2>请立即保存 Token</h2>
              <span>{created.name}</span>
            </div>
            <p className="empty-note">
              所有者：{created.ownerUsername}。关闭本提示后将无法再次查看明文 Token。
            </p>
            <code className="admin-token-secret">{created.token}</code>
            <div className="admin-list-actions">
              <button
                className="primary-action"
                type="button"
                onClick={() => void copyCreatedToken()}
              >
                <span className="material-symbols-rounded" aria-hidden="true">
                  content_copy
                </span>
                <span>复制 Token</span>
              </button>
              <button className="secondary-action" type="button" onClick={() => setCreated(null)}>
                我已保存
              </button>
            </div>
          </div>
        ) : null}

        <section className="admin-list-section" aria-labelledby="admin-api-token-create-title">
          <div className="detail-section-heading">
            <h2 id="admin-api-token-create-title">生成 Token</h2>
          </div>
          <form className="audit-filter-grid" onSubmit={createToken}>
            <label>
              <span>Token 名称</span>
              <input
                value={name}
                onChange={(event) => setName(event.target.value)}
                placeholder="例如：批量导出脚本"
                maxLength={80}
              />
            </label>
            <label>
              <span>有效期</span>
              <select
                value={expiresInDays}
                onChange={(event) => setExpiresInDays(event.target.value)}
              >
                {expiryOptions.map((option) => (
                  <option value={option.value} key={option.value}>
                    {option.label}
                  </option>
                ))}
              </select>
            </label>
            {canManageOthers && ownerOptions.length > 0 ? (
              <label>
                <span>创建给</span>
                <select value={ownerId} onChange={(event) => setOwnerId(event.target.value)}>
                  <option value="self">我自己</option>
                  {ownerOptions.map((owner) => (
                    <option value={owner.id} key={owner.id}>
                      {owner.username} · {formatRole(owner.role)}
                    </option>
                  ))}
                </select>
              </label>
            ) : null}
            <div className="audit-filter-actions">
              <button
                className="primary-action"
                type="submit"
                disabled={isCreating || !name.trim()}
              >
                <span className="material-symbols-rounded" aria-hidden="true">
                  add
                </span>
                <span>{isCreating ? '生成中' : '生成 Token'}</span>
              </button>
            </div>
          </form>
        </section>

        <section className="admin-list-section" aria-labelledby="admin-api-token-list-title">
          <div className="detail-section-heading">
            <h2 id="admin-api-token-list-title">{showAll ? '全部管理员 Token' : '我的 Token'}</h2>
            <span>{data?.items.length ?? 0}</span>
          </div>

          {canManageOthers ? (
            <div className="admin-list-actions">
              <button
                className={showAll ? 'secondary-action' : 'primary-action'}
                type="button"
                onClick={() => switchScope(false)}
              >
                我的 Token
              </button>
              <button
                className={showAll ? 'primary-action' : 'secondary-action'}
                type="button"
                onClick={() => switchScope(true)}
              >
                全部管理员
              </button>
            </div>
          ) : null}

          {isLoading ? <p className="empty-note">正在读取管理员 Token。</p> : null}
          {!isLoading && (data?.items.length ?? 0) === 0 ? (
            <p className="empty-note">
              当前还没有 Token。生成后请把明文 Token 保存到受控的脚本或密码管理器。
            </p>
          ) : null}

          <div className="admin-list">
            {(data?.items ?? []).map((item) => (
              <article className="admin-list-item admin-user-row" key={item.id}>
                <div className="admin-user-main">
                  <div>
                    <h2>
                      {item.name}
                      <span className="admin-status-pill">{formatTokenStatus(item.status)}</span>
                    </h2>
                    <p>
                      <code>{item.tokenPrefix}</code>
                    </p>
                    <p>
                      所有者：{item.ownerUsername}（{formatRole(item.ownerRole)}）
                    </p>
                    <p>
                      创建：{formatDateTime(item.createdAt)} · 最后使用：
                      {item.lastUsedAt ? formatDateTime(item.lastUsedAt) : '从未'}
                    </p>
                    <p>
                      到期：{item.expiresAt ? formatDateTime(item.expiresAt) : '永不过期'}
                      {item.revokedAt ? ` · 撤销：${formatDateTime(item.revokedAt)}` : ''}
                    </p>
                  </div>
                </div>
                <div className="admin-list-actions">
                  <button
                    className="secondary-action"
                    type="button"
                    disabled={item.status !== 'active' || revokingId === item.id}
                    onClick={() => void revokeToken(item)}
                  >
                    <span className="material-symbols-rounded" aria-hidden="true">
                      block
                    </span>
                    <span>{revokingId === item.id ? '撤销中' : '撤销'}</span>
                  </button>
                </div>
              </article>
            ))}
          </div>
        </section>
      </section>
    </>
  );
}

function formatTokenStatus(status: AdminApiTokenItem['status']): string {
  return {
    active: '有效',
    expired: '已过期',
    revoked: '已撤销',
  }[status];
}

function formatRole(role: string): string {
  return (
    {
      user: '普通用户',
      admin: '管理员',
      super_admin: '超级管理员',
    }[role] ?? role
  );
}

function formatDateTime(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    return value;
  }
  return date.toLocaleString('zh-CN');
}
