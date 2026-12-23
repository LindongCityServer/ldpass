'use client';

import { useState } from 'react';
import { brandAssets } from '@ldpass/ui';
import { ThemeSettings } from '../theme-provider';

export function LindongClientForm() {
  const [note, setNote] = useState('仅在你刚刚从临东客户端发起登录时继续。');
  const [busy, setBusy] = useState(false);

  async function approve() {
    const query = new URLSearchParams(location.search);
    const challenge = query.get('challenge') || '';
    const state = query.get('state') || '';
    const desktop = query.get('platform') === 'windows';
    const port = query.get('port') || '';
    if (desktop && (!/^[0-9]{4,5}$/.test(port) || Number(port) < 1024 || Number(port) > 65535)) {
      setNote('请从 Windows 客户端重新发起登录。');
      return;
    }
    if (window.top !== window || ![challenge, state].every((value) => /^[\w-]{43}$/.test(value))) {
      setNote('请返回临东客户端重新发起登录。');
      return;
    }

    setBusy(true);
    try {
      const response = await fetch('/api/lindong-client/approve', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Lindong-Client': 'approve' },
        body: JSON.stringify({ challenge }),
        cache: 'no-store',
      });
      if (response.status === 401) {
        location.assign('/login?next=' + encodeURIComponent(location.pathname + location.search));
        return;
      }
      if (response.status === 403) {
        setNote('未取得入服资格。请确认临东通账号有效，并联系管理员核验或补绑 Xbox 账号。');
        return;
      }
      if (!response.ok) throw Error();

      const { code } = await response.json();
      if (!/^[\w-]{43}$/.test(code)) throw Error();
      if (desktop) {
        setNote('正在返回 Windows 客户端…');
        location.replace(
          'http://127.0.0.1:' + port + '/callback?code=' + code + '&state=' + state,
        );
        return;
      }
      setNote('已授权，请在浏览器中允许打开临东客户端。');
      location.assign('city.lindong.client://auth?code=' + code + '&state=' + state);
    } catch {
      setNote('暂时无法完成授权，请稍后重试。');
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="auth-shell">
      <header className="auth-topbar">
        <a className="brand auth-brand" href="/" aria-label="返回钱包">
          <img src={brandAssets.colorLogo} alt="" width={36} height={36} />
          <span>临东通</span>
        </a>
        <ThemeSettings />
      </header>

      <section className="auth-panel" aria-labelledby="lindong-client-title">
        <div className="panel-icon" aria-hidden="true">
          <span className="material-symbols-rounded">devices</span>
        </div>
        <p className="auth-eyebrow">临东通 · 设备授权</p>
        <h1 id="lindong-client-title">登录临东客户端</h1>
        <p>
          允许启动器读取已绑定的游戏名和 Xbox 用户 ID，用于匹配本机微软账号和核验入服资格。授权有效期为
          30 分钟。
        </p>
        <p className="flow-notice" role="status" aria-live="polite">
          {note}
        </p>
        <button className="primary-action" type="button" disabled={busy} onClick={approve}>
          {busy ? '正在核验…' : '确认并返回临东'}
        </button>
      </section>
    </main>
  );
}
