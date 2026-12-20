'use client';

import { useEffect, useState, type FormEvent } from 'react';
import { deleteJson, getJson, putJson } from '../../api-client';
import { BackofficeTopbarPageActions } from '../../backoffice-shell';

interface LdbuildGrantItem {
  userId: string;
  username: string;
  userStatus: string;
  serverAccountName: string | null;
  serverAccountVerified: boolean;
  tier: 'reader' | 'builder' | 'operator' | 'admin';
  status: 'active' | 'suspended';
  xuid: string | null;
  xuidVerifiedAt: string | null;
  note: string;
  createdAt: string;
  updatedAt: string;
  activeTokenCount: number;
}

interface GrantListResponse {
  items: LdbuildGrantItem[];
  tiers: string[];
}

interface AdminUserOption {
  id: string;
  username: string;
  status: string;
  serverAccountName: string | null;
  serverAccountVerified: boolean;
}

const tierOptions = [
  { value: 'reader', label: '只读读者', hint: '读取结构、概览与 YCT 知识；不能写世界。' },
  { value: 'builder', label: '建筑者', hint: '允许结构上传/放置、WorldEdit 与 YCT 草稿写入；必须绑定 XUID。' },
  { value: 'operator', label: '运维', hint: '建筑者 + 运维命令类工具；仅超级管理员可授予。' },
  { value: 'admin', label: '管理员', hint: '最高档位；仍不含 YCT 发布权限；仅超级管理员可授予。' },
] as const;

export function AdminLdbuildPanel() {
  const [data, setData] = useState<GrantListResponse | null>(null);
  const [keyword, setKeyword] = useState('');
  const [isLoading, setIsLoading] = useState(true);
  const [message, setMessage] = useState<string | null>(null);

  const [userKeyword, setUserKeyword] = useState('');
  const [userResults, setUserResults] = useState<AdminUserOption[]>([]);
  const [isSearchingUsers, setIsSearchingUsers] = useState(false);
  const [selected, setSelected] = useState<AdminUserOption | null>(null);
  const [tier, setTier] = useState<(typeof tierOptions)[number]['value']>('reader');
  const [status, setStatus] = useState<'active' | 'suspended'>('active');
  const [xuid, setXuid] = useState('');
  const [note, setNote] = useState('');
  const [isSaving, setIsSaving] = useState(false);
  const [suspendingId, setSuspendingId] = useState<string | null>(null);

  const loadGrants = async (search = keyword) => {
    setIsLoading(true);
    setMessage(null);
    try {
      const result = await getJson<GrantListResponse>(
        `/api/admin/ldbuild/grants${search.trim() ? `?keyword=${encodeURIComponent(search.trim())}` : ''}`,
      );
      setData(result);
    } catch (error) {
      setData(null);
      setMessage(error instanceof Error ? error.message : '读取 MCP 授权失败。');
    } finally {
      setIsLoading(false);
    }
  };

  useEffect(() => {
    void loadGrants('');
    // 仅首次进入时读取，之后由搜索按钮显式触发。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const searchUsers = async (event?: FormEvent<HTMLFormElement>) => {
    event?.preventDefault();
    const query = userKeyword.trim();
    if (!query) {
      setUserResults([]);
      return;
    }
    setIsSearchingUsers(true);
    setMessage(null);
    try {
      const result = await getJson<{ users: AdminUserOption[] }>(
        `/api/admin/users?keyword=${encodeURIComponent(query)}&take=20`,
      );
      setUserResults(result.users);
      if (result.users.length === 0) {
        setMessage('没有匹配的用户。');
      }
    } catch (error) {
      setUserResults([]);
      setMessage(error instanceof Error ? error.message : '搜索用户失败。');
    } finally {
      setIsSearchingUsers(false);
    }
  };

  const editGrant = (item: LdbuildGrantItem) => {
    setSelected({
      id: item.userId,
      username: item.username,
      status: item.userStatus,
      serverAccountName: item.serverAccountName,
      serverAccountVerified: item.serverAccountVerified,
    });
    setTier(item.tier);
    setStatus(item.status);
    setXuid(item.xuid ?? '');
    setNote(item.note);
    setMessage(`正在编辑 ${item.username} 的授权。`);
  };

  const saveGrant = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!selected) {
      setMessage('请先搜索并选择一个用户。');
      return;
    }
    setIsSaving(true);
    setMessage(null);
    try {
      await putJson(`/api/admin/ldbuild/grants/${encodeURIComponent(selected.id)}`, {
        tier,
        status,
        xuid: xuid.trim() ? xuid.trim() : null,
        note,
      });
      setMessage(`已保存 ${selected.username} 的 MCP 授权。网关会在下一轮快照（≤300s）内生效。`);
      await loadGrants();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : '保存 MCP 授权失败。');
    } finally {
      setIsSaving(false);
    }
  };

  const suspendGrant = async (item: LdbuildGrantItem) => {
    if (!window.confirm(`停用 ${item.username} 的 MCP 授权？其所有有效令牌会同时被吊销。`)) {
      return;
    }
    setSuspendingId(item.userId);
    setMessage(null);
    try {
      await deleteJson(`/api/admin/ldbuild/grants/${encodeURIComponent(item.userId)}`);
      setMessage(`已停用 ${item.username} 的 MCP 授权并吊销其令牌。`);
      await loadGrants();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : '停用 MCP 授权失败。');
    } finally {
      setSuspendingId(null);
    }
  };

  const resetForm = () => {
    setSelected(null);
    setUserResults([]);
    setUserKeyword('');
    setTier('reader');
    setStatus('active');
    setXuid('');
    setNote('');
  };

  const selectedTier = tierOptions.find((option) => option.value === tier);

  return (
    <>
      <BackofficeTopbarPageActions>
        <div className="admin-list-actions">
          <button className="secondary-action" type="button" onClick={() => void loadGrants()}>
            <span className="material-symbols-rounded" aria-hidden="true">
              refresh
            </span>
            <span>刷新</span>
          </button>
        </div>
      </BackofficeTopbarPageActions>

      <section className="admin-panel" aria-labelledby="admin-ldbuild-title">
        <div className="admin-panel-heading">
          <div>
            <p>平台管理</p>
            <h1 id="admin-ldbuild-title">MCP 授权</h1>
          </div>
        </div>

        <p className="empty-note">
          ldbuild 的档位与令牌以临东通为真源：这里只配置档位、XUID 与启停；用户令牌由本人在
          `/account/mcp` 自助领取，明文只显示一次。网关每 300 秒拉取一次全量快照，
          停用后最迟 600 秒内失效。`UserRole` 与 MCP 档位互不自动映射。
        </p>

        {message ? (
          <div className="flow-notice" role="status" aria-live="polite">
            <span>{message}</span>
          </div>
        ) : null}

        <section className="admin-list-section" aria-labelledby="admin-ldbuild-form-title">
          <div className="detail-section-heading">
            <h2 id="admin-ldbuild-form-title">配置授权</h2>
            <span>{selected ? selected.username : '未选择用户'}</span>
          </div>

          <form className="audit-filter-grid" onSubmit={searchUsers}>
            <label>
              <span>搜索用户</span>
              <input
                value={userKeyword}
                onChange={(event) => setUserKeyword(event.target.value)}
                placeholder="用户名或服务器账号"
                maxLength={120}
              />
            </label>
            <div className="audit-filter-actions">
              <button className="secondary-action" type="submit" disabled={isSearchingUsers}>
                <span className="material-symbols-rounded" aria-hidden="true">
                  search
                </span>
                <span>{isSearchingUsers ? '搜索中' : '搜索'}</span>
              </button>
            </div>
          </form>

          {userResults.length > 0 ? (
            <div className="admin-list">
              {userResults.map((user) => (
                <article className="admin-list-item admin-user-row" key={user.id}>
                  <div className="admin-user-main">
                    <div>
                      <h2>
                        {user.username}
                        {user.id === selected?.id ? <span className="admin-status-pill">已选择</span> : null}
                      </h2>
                      <p>
                        状态：{user.status} · 服务器账号：
                        {user.serverAccountName ?? '未绑定'} ·{' '}
                        {user.serverAccountVerified ? '已验证' : '未验证'}
                      </p>
                    </div>
                  </div>
                  <div className="admin-list-actions">
                    <button
                      className="primary-action"
                      type="button"
                      onClick={() => {
                        setSelected(user);
                        setMessage(`已选择 ${user.username}。`);
                      }}
                    >
                      选择
                    </button>
                  </div>
                </article>
              ))}
            </div>
          ) : null}

          <form className="audit-filter-grid" onSubmit={saveGrant}>
            <label>
              <span>用户</span>
              <input value={selected?.username ?? ''} readOnly placeholder="先搜索并选择用户" />
            </label>
            <label>
              <span>档位</span>
              <select
                value={tier}
                onChange={(event) => setTier(event.target.value as (typeof tierOptions)[number]['value'])}
              >
                {tierOptions.map((option) => (
                  <option value={option.value} key={option.value}>
                    {option.label}
                  </option>
                ))}
              </select>
            </label>
            <label>
              <span>状态</span>
              <select
                value={status}
                onChange={(event) => setStatus(event.target.value === 'suspended' ? 'suspended' : 'active')}
              >
                <option value="active">启用</option>
                <option value="suspended">停用</option>
              </select>
            </label>
            <label>
              <span>XUID</span>
              <input
                value={xuid}
                onChange={(event) => setXuid(event.target.value)}
                placeholder="builder 及以上必填，6~20 位数字"
                maxLength={20}
                inputMode="numeric"
              />
            </label>
            <label>
              <span>备注</span>
              <input
                value={note}
                onChange={(event) => setNote(event.target.value)}
                placeholder="例如：建筑组 / 用途说明"
                maxLength={200}
              />
            </label>
            <p className="empty-note">{selectedTier?.hint}</p>
            <div className="audit-filter-actions">
              <button className="primary-action" type="submit" disabled={!selected || isSaving}>
                <span className="material-symbols-rounded" aria-hidden="true">
                  save
                </span>
                <span>{isSaving ? '保存中' : '保存授权'}</span>
              </button>
              <button className="secondary-action" type="button" onClick={resetForm}>
                清空
              </button>
            </div>
          </form>
        </section>

        <section className="admin-list-section" aria-labelledby="admin-ldbuild-list-title">
          <div className="detail-section-heading">
            <h2 id="admin-ldbuild-list-title">已配置授权</h2>
            <span>{data?.items.length ?? 0}</span>
          </div>

          <form
            className="audit-filter-grid"
            onSubmit={(event) => {
              event.preventDefault();
              void loadGrants();
            }}
          >
            <label>
              <span>筛选</span>
              <input
                value={keyword}
                onChange={(event) => setKeyword(event.target.value)}
                placeholder="按用户名 / 服务器账号筛选"
                maxLength={120}
              />
            </label>
            <div className="audit-filter-actions">
              <button className="secondary-action" type="submit">
                筛选
              </button>
            </div>
          </form>

          {isLoading ? <p className="empty-note">正在读取 MCP 授权。</p> : null}
          {!isLoading && (data?.items.length ?? 0) === 0 ? (
            <p className="empty-note">当前还没有 MCP 授权。先搜索用户并为 reader 档位建档。</p>
          ) : null}

          <div className="admin-list">
            {(data?.items ?? []).map((item) => (
              <article className="admin-list-item admin-user-row" key={item.userId}>
                <div className="admin-user-main">
                  <div>
                    <h2>
                      {item.username}
                      <span className="admin-status-pill">{formatTier(item.tier)}</span>
                      <span className="admin-status-pill">
                        {item.status === 'active' ? '启用' : '停用'}
                      </span>
                    </h2>
                    <p>
                      用户状态：{item.userStatus} · 有效令牌：{item.activeTokenCount}
                    </p>
                    <p>
                      XUID：{item.xuid ?? '未绑定'}
                      {item.xuidVerifiedAt
                        ? ` · 记录于 ${formatDateTime(item.xuidVerifiedAt)}`
                        : ''}
                    </p>
                    <p>更新：{formatDateTime(item.updatedAt)}</p>
                    {item.note ? <p>备注：{item.note}</p> : null}
                  </div>
                </div>
                <div className="admin-list-actions">
                  <button className="secondary-action" type="button" onClick={() => editGrant(item)}>
                    <span className="material-symbols-rounded" aria-hidden="true">
                      edit
                    </span>
                    <span>编辑</span>
                  </button>
                  <button
                    className="danger-action"
                    type="button"
                    disabled={item.status === 'suspended' || suspendingId === item.userId}
                    onClick={() => void suspendGrant(item)}
                  >
                    <span className="material-symbols-rounded" aria-hidden="true">
                      block
                    </span>
                    <span>{suspendingId === item.userId ? '停用中' : '停用'}</span>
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

function formatTier(tier: LdbuildGrantItem['tier']): string {
  return tierOptions.find((option) => option.value === tier)?.label ?? tier;
}

function formatDateTime(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    return value;
  }
  return date.toLocaleString('zh-CN');
}
