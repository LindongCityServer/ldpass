'use client';

import { useEffect, useState, type FormEvent } from 'react';
import { deleteJson, getJson, postJson } from '../../api-client';

interface LdbuildTokenItem {
  id: string;
  name: string;
  tokenPrefix: string;
  createdAt: string;
  expiresAt: string;
  lastUsedAt: string | null;
  revokedAt: string | null;
  status: 'active' | 'expired' | 'revoked';
}

interface LdbuildOverview {
  viewer: {
    userId: string;
    username: string;
    status: string;
    serverAccountName: string | null;
    serverAccountVerified: boolean;
  };
  grant: {
    tier: 'reader' | 'builder' | 'operator' | 'admin';
    status: 'active' | 'suspended';
    xuid: string | null;
    note: string;
    updatedAt: string;
  } | null;
  tokens: LdbuildTokenItem[];
  canCreateToken: boolean;
  maxActiveTokens: number;
  tokenTtlDays: number;
}

const tierLabels: Record<'reader' | 'builder' | 'operator' | 'admin', string> = {
  reader: '只读读者',
  builder: '建筑者',
  operator: '运维',
  admin: '管理员',
};

export function LdbuildMcpPanel() {
  const [data, setData] = useState<LdbuildOverview | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [message, setMessage] = useState<string | null>(null);
  const [name, setName] = useState('');
  const [isCreating, setIsCreating] = useState(false);
  const [created, setCreated] = useState<{ name: string; token: string; expiresAt: string } | null>(null);
  const [revokingId, setRevokingId] = useState<string | null>(null);

  const loadOverview = async () => {
    setIsLoading(true);
    setMessage(null);
    try {
      setData(await getJson<LdbuildOverview>('/api/account/ldbuild'));
    } catch (error) {
      setData(null);
      setMessage(error instanceof Error ? error.message : '读取 MCP 令牌失败。');
    } finally {
      setIsLoading(false);
    }
  };

  useEffect(() => {
    void loadOverview();
  }, []);

  const createToken = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const trimmed = name.trim();
    if (!trimmed) {
      setMessage('请填写令牌用途，例如：codex-laptop。');
      return;
    }
    setIsCreating(true);
    setMessage(null);
    try {
      const result = await postJson<{ item: LdbuildTokenItem; token: string }>(
        '/api/account/ldbuild/tokens',
        { name: trimmed },
      );
      setCreated({ name: result.item.name, token: result.token, expiresAt: result.item.expiresAt });
      setName('');
      await loadOverview();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : '生成 MCP 令牌失败。');
    } finally {
      setIsCreating(false);
    }
  };

  const revokeToken = async (item: LdbuildTokenItem) => {
    if (!window.confirm(`吊销令牌「${item.name}」？使用该令牌的 AI 客户端会立即失效。`)) {
      return;
    }
    setRevokingId(item.id);
    setMessage(null);
    try {
      await deleteJson(`/api/account/ldbuild/tokens/${encodeURIComponent(item.id)}`);
      setMessage(`已吊销令牌：${item.name}。网关会在下一轮快照（≤300s）内失效。`);
      await loadOverview();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : '吊销令牌失败。');
    } finally {
      setRevokingId(null);
    }
  };

  const copyToken = async () => {
    if (!created) {
      return;
    }
    try {
      await navigator.clipboard.writeText(created.token);
      setMessage('令牌已复制到剪贴板。');
    } catch {
      setMessage('浏览器不允许自动复制，请手动选中令牌文本。');
    }
  };

  const grant = data?.grant ?? null;
  const activeTokens = (data?.tokens ?? []).filter((token) => token.status === 'active').length;

  return (
    <section className="stacked-form" aria-label="MCP 令牌">
      <div className="detail-section-heading">
        <h1>MCP 令牌</h1>
        <span>{data ? `${activeTokens}/${data.maxActiveTokens} 枚有效` : ''}</span>
      </div>

      <p className="empty-note">
        临东营造（ldbuild）的 MCP 令牌用于让 AI 客户端以你的身份操作服务器。令牌只用于
        <code>Authorization: Bearer &lt;token&gt;</code>，明文仅在生成时显示一次；服务端只保存
        SHA-256，无法找回。请不要把令牌放进 URL、二维码、邮件或聊天记录。
      </p>

      {message ? (
        <div className="flow-notice" role="status" aria-live="polite">
          <span>{message}</span>
        </div>
      ) : null}

      {created ? (
        <div className="admin-list-section" role="alert">
          <div className="detail-section-heading">
            <h2>请立即保存令牌</h2>
            <span>{created.name}</span>
          </div>
          <p className="empty-note">
            到期时间：{formatDateTime(created.expiresAt)}。关闭本提示后将无法再次查看明文。
          </p>
          <code className="admin-token-secret">{created.token}</code>
          <div className="form-actions compact-actions">
            <button className="primary-action" type="button" onClick={() => void copyToken()}>
              <span className="material-symbols-rounded" aria-hidden="true">
                content_copy
              </span>
              <span>复制令牌</span>
            </button>
            <button className="secondary-action" type="button" onClick={() => setCreated(null)}>
              我已保存
            </button>
          </div>
        </div>
      ) : null}

      {isLoading ? <p className="empty-note">正在读取 MCP 授权。</p> : null}

      {!isLoading && data ? (
        <>
          {data.viewer.status !== 'Active' ? (
            <p className="empty-note">
              账户当前状态为 {data.viewer.status}，只有 Active 账户可以使用 MCP 令牌。
            </p>
          ) : null}

          {!grant ? (
            <p className="empty-note">尚未开通临东营造 MCP 授权，请联系管理员配置档位。</p>
          ) : (
            <>
              <div className="account-device-item">
                <div>
                  <strong>
                    当前档位：{tierLabels[grant.tier] ?? grant.tier}
                    {grant.status === 'suspended' ? '（已停用）' : ''}
                  </strong>
                  <span>XUID：{grant.xuid ?? '未绑定'}</span>
                  <span>更新：{formatDateTime(grant.updatedAt)}</span>
                  {grant.note ? <span>备注：{grant.note}</span> : null}
                </div>
              </div>

              {grant.status === 'suspended' ? (
                <p className="empty-note">授权已停用，已签发令牌会在 10 分钟内失效，请联系管理员。</p>
              ) : null}

              <form className="stacked-form" onSubmit={createToken}>
                <label>
                  <span>令牌用途</span>
                  <input
                    value={name}
                    onChange={(event) => setName(event.target.value)}
                    placeholder="例如：codex-laptop"
                    maxLength={80}
                  />
                </label>
                <div className="form-actions compact-actions">
                  <button
                    className="primary-action"
                    type="submit"
                    disabled={!data.canCreateToken || isCreating}
                  >
                    <span className="material-symbols-rounded" aria-hidden="true">
                      add
                    </span>
                    <span>{isCreating ? '生成中' : '生成令牌'}</span>
                  </button>
                  <span className="empty-note">
                    固定 {data.tokenTtlDays} 天有效期，每用户最多 {data.maxActiveTokens} 枚。
                  </span>
                </div>
              </form>

              <div className="detail-section-heading">
                <h2>我的令牌</h2>
                <span>{data.tokens.length}</span>
              </div>

              {data.tokens.length === 0 ? (
                <p className="empty-note">还没有令牌。生成后请立即复制到 AI 客户端的 Bearer 配置。</p>
              ) : (
                <div className="account-device-list">
                  {data.tokens.map((token) => (
                    <article className="account-device-item" key={token.id}>
                      <div>
                        <strong>
                          {token.name}（{formatTokenStatus(token.status)}）
                        </strong>
                        <span>
                          <code>{token.tokenPrefix}</code>
                        </span>
                        <span>创建：{formatDateTime(token.createdAt)}</span>
                        <span>到期：{formatDateTime(token.expiresAt)}</span>
                        <span>
                          最近使用：{token.lastUsedAt ? formatDateTime(token.lastUsedAt) : '尚未上报'}
                        </span>
                      </div>
                      <button
                        className="danger-action"
                        type="button"
                        disabled={token.status !== 'active' || revokingId === token.id}
                        onClick={() => void revokeToken(token)}
                      >
                        {revokingId === token.id ? '吊销中' : '吊销'}
                      </button>
                    </article>
                  ))}
                </div>
              )}
            </>
          )}
        </>
      ) : null}
    </section>
  );
}

function formatTokenStatus(status: LdbuildTokenItem['status']): string {
  return {
    active: '有效',
    expired: '已过期',
    revoked: '已吊销',
  }[status];
}

function formatDateTime(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    return value;
  }
  return date.toLocaleString('zh-CN');
}
