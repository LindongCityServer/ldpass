'use client';

import { useEffect, useState, type FormEvent } from 'react';
import { getJson, postJson } from './api-client';

interface AccessKey {
  id: string;
  name: string;
  prefix: string;
  readOnly: boolean;
  createdAt: string | null;
  expiresAt: string | null;
  revokedAt: string | null;
}

const durations = [7, 30, 90, 180] as const;

function date(value: string | null) {
  return value ? new Date(value).toLocaleString('zh-CN') : '未记录';
}
function live(key: AccessKey) {
  return !key.revokedAt && (!key.expiresAt || Date.parse(key.expiresAt) > Date.now());
}

export function AccessKeys({ passId, expiresAt, active }: {
  passId: string;
  expiresAt: string | null;
  active: boolean;
}) {
  const url = `/api/wallet/passes/${encodeURIComponent(passId)}/access-keys`;
  const [keys, setKeys] = useState<AccessKey[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [token, setToken] = useState('');
  const [revision, setRevision] = useState(0);
  const deadline = expiresAt ? Date.parse(expiresAt) : Infinity;

  const count = keys?.filter(live).length ?? 0;

  useEffect(() => {
    let cancelled = false;
    getJson<{ keys: AccessKey[] }>(url).then((result) => {
      if (!cancelled) setKeys(result.keys);
    }).catch(() => {
      if (!cancelled) setMessage('无法读取密钥，请重新加载。');
    });
    return () => { cancelled = true; };
  }, [url, revision]);

  function refresh() {
    setKeys(null);
    setMessage('');
    setRevision((value) => value + 1);
  }

  async function create(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const name = String(data.get('name') ?? '').trim();
    const expiresInDays = durations.find((days) => days === Number(data.get('expiresInDays')));
    if (!keys || busy || !active || count >= 5 || token) return;
    if (!name || name.length > 48) return setMessage('请输入 1 至 48 个字符的名称。');
    if (!expiresInDays || Date.now() >= deadline) {
      return setMessage('请选择有效期限并确认证件尚未到期。');
    }
    setBusy(true);
    setMessage('');
    try {
      const result = await postJson<{ key: AccessKey; token: string }>(url, {
        name, expiresInDays, readOnly: data.get('readOnly') === 'on',
      });
      setKeys([result.key, ...keys]);
      setToken(result.token);
    } catch {
      setMessage('创建失败，请重新加载列表，确认密钥数量和证件有效期后再试。');
    } finally {
      setBusy(false);
    }
  }

  async function revoke(key: AccessKey) {
    if (busy || !window.confirm(`撤销「${key.name}」？密钥将在下一次状态同步后失效，正常约 1 分钟。`)) return;
    setBusy(true);
    try {
      await postJson(`${url}/${encodeURIComponent(key.id)}/revoke`, {});
      refresh();
    } catch {
      setMessage('撤销失败，请重新加载后确认密钥状态。');
    } finally {
      setBusy(false);
    }
  }

  async function copy() {
    try {
      await navigator.clipboard.writeText(token);
      setMessage('已复制，请妥善保存。');
    } catch {
      setMessage('无法自动复制，请选中密钥手动复制。');
    }
  }

  return (
    <section className="stacked-form-subsection" aria-label="访问密钥管理">
      <p className="detail-status">最多 5 把有效密钥，实际到期以证件有效期为上限。归档证件后停止授权。</p>
      {expiresAt ? <p className="detail-status">证件到期：{date(expiresAt)}</p> : null}
      {message ? <p className="detail-status" role="status">{message}</p> : null}
      {token ? (
        <div className="stacked-form-subsection">
          <strong>明文仅显示一次，请在关闭前复制保存。</strong>
          <code style={{ overflowWrap: 'anywhere', userSelect: 'all' }}>{token}</code>
          <div className="form-actions">
            <button type="button" className="primary-action" onClick={copy}>复制密钥</button>
            <button type="button" className="secondary-action" onClick={() => { setToken(''); setMessage(''); }}>已保存，隐藏</button>
          </div>
        </div>
      ) : keys === null ? (
        !message && <p className="detail-status">正在读取密钥…</p>
      ) : !active ? <p className="detail-status">证件当前不可用，无法创建密钥。</p>
        : Date.now() >= deadline ? <p className="detail-status">证件已过期，无法创建密钥。</p>
        : count >= 5 ? <p className="detail-status">已达 5 把上限，请先撤销不用的密钥。</p>
        : (
          <form className="admin-dialog-form" onSubmit={create}>
            <label><span>密钥名称</span><input name="name" autoComplete="off" required maxLength={48} placeholder="例如：办公电脑" /></label>
            <label><span>有效期</span>
              <select name="expiresInDays" defaultValue={90}>
                {durations.map((days) => <option key={days} value={days}>{days} 天</option>)}
              </select>
            </label>
            <label className="checkbox-row"><input name="readOnly" type="checkbox" defaultChecked /><span>只读权限</span></label>
            <small>取消勾选后按证件权限访问，仅在证件允许时可写入。</small>
            <button type="submit" className="primary-action" disabled={busy}>创建密钥（{count}/5）</button>
          </form>
        )}
      {!token && message ? <button className="secondary-action" type="button" disabled={busy} onClick={refresh}>重新加载</button> : null}
      {keys?.map((key) => (
        <article key={key.id} className="account-summary">
          <strong style={{ overflowWrap: 'anywhere' }}>{key.name} · {key.readOnly ? '只读' : '按证件权限'}</strong>
          <span>{key.prefix} · {key.revokedAt ? '已撤销' : live(key) ? '未撤销' : '已过期'}</span>
          <span>创建：{date(key.createdAt)}</span>
          <span>到期：{key.expiresAt ? date(key.expiresAt) : '长期有效'}</span>
          {key.revokedAt ? <span>撤销：{date(key.revokedAt)}</span> : null}
          {!token && live(key) ? <button className="secondary-action" type="button" disabled={busy} onClick={() => void revoke(key)}>撤销密钥</button> : null}
        </article>
      ))}
    </section>
  );
}
