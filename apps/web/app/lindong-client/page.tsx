'use client';
import { useState } from 'react';

export default function LindongClient() {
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
    if (window.top !== window || ![challenge, state].every((v) => /^[\w-]{43}$/.test(v))) {
      setNote('请返回临东客户端重新发起登录。');
      return;
    }
    setBusy(true);
    try {
      const r = await fetch('/api/lindong-client/approve', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Lindong-Client': 'approve' },
        body: JSON.stringify({ challenge }),
        cache: 'no-store',
      });
      if (r.status === 401) {
        location.assign('/login?next=' + encodeURIComponent(location.pathname + location.search));
        return;
      }
      if (r.status === 403) {
        setNote('未取得入服资格。请确认临东通账号有效，并联系管理员核验或补绑 Xbox 账号。');
        return;
      }
      if (!r.ok) throw Error();
      const { code } = await r.json();
      if (!/^[\w-]{43}$/.test(code)) throw Error();
      if (desktop) {
        setNote('正在返回 Windows 客户端…');
        location.replace('http://127.0.0.1:' + port + '/callback?code=' + code + '&state=' + state);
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
    <main style={{ maxWidth: 440, margin: '12vh auto', padding: 28 }}>
      <small>临东通 · 设备授权</small>
      <h1>登录临东客户端</h1>
      <p>允许启动器读取已绑定的游戏名和 Xbox 用户 ID，用于匹配本机微软账号和核验入服资格。授权有效期为 30 分钟。</p>
      <p role="status">{note}</p>
      <button
        disabled={busy}
        onClick={approve}
        style={{
          padding: '14px 26px',
          background: '#086B60',
          color: 'white',
          borderRadius: 14,
          border: 0,
        }}
      >
        {busy ? '正在核验…' : '确认并返回临东'}
      </button>
    </main>
  );
}
