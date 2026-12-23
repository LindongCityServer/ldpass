'use client';
import { useEffect, useRef, useState } from 'react';
type Info = {
  title: string;
  instance: string;
  xuid: string;
  order: string | null;
  passId: string | null;
  value: string;
  unit: string;
};
export default function Operation() {
  const proof = useRef(''),
    [info, setInfo] = useState<Info | null>(null),
    [busy, setBusy] = useState(false),
    [msg, setMsg] = useState('请使用绑定账号登录后核对本次操作。'),
    [pin, setPin] = useState('');
  useEffect(() => {
    if (location.hash) {
      proof.current = location.hash.slice(1);
      history.replaceState(null, '', location.pathname);
    }
  }, []);
  async function go(action: string) {
    if (busy) return;
    const [id, token] = proof.current.split('.');
    if (!id || !/^[a-f0-9-]{36}$/i.test(id) || !token) {
      setMsg('请重新打开完整链接。');
      return;
    }
    setBusy(true);
    setPin('');
    try {
      const res = await fetch('/api/wallet/game-operations/' + id, {
        method: 'POST',
        credentials: 'same-origin',
        cache: 'no-store',
        redirect: 'error',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action,
          token,
          ...(action === 'confirm' && info?.passId ? { pin } : {}),
        }),
      });
      if (!res.ok) {
        setMsg(res.status === 401 ? '请检查登录状态或 PIN。' : '操作未确认，请回游戏查询。');
        return;
      }
      const data = await res.json();
      if (data.status === 'PENDING' && action === 'preview') {
        setInfo(data);
        setMsg('请核对实例、角色和权益数量。');
        return;
      }
      setInfo(null);
      setMsg(
        (
          {
            SUCCEEDED: '操作已完成，请回游戏刷新。',
            EXPIRED: '链接已过期。',
            CANCELLED: '已取消。',
            FAILED: '卡券不可用、余额不足或已领过。',
          } as Record<string, string>
        )[data.status] || '请回游戏查询结果。',
      );
    } catch {
      setMsg('结果未知，请回游戏查询。');
    } finally {
      setBusy(false);
    }
  }
  return (
    <main style={{ maxWidth: 500, margin: '10vh auto', padding: 24, lineHeight: 1.8 }}>
      <h1>临东通 · 游戏权益</h1>
      <p role="status">{msg}</p>
      {info ? (
        <>
          <p>
            {info.instance} · XUID {info.xuid}
            <br />
            {info.title} · {info.passId ? '扣减' : '领取'} {info.value} {info.unit}
          </p>
          {info.passId && (
            <>
              <p>
                卡券 {info.passId}
                <br />
                订单 {info.order}
              </p>
              <label>
                临东通 PIN{' '}
                <input
                  type="password"
                  value={pin}
                  autoComplete="off"
                  onChange={(e) => setPin(e.target.value)}
                />
              </label>
            </>
          )}
          <p>
            <button disabled={busy || (!!info.passId && !pin)} onClick={() => void go('confirm')}>
              {info.passId ? '确认核销' : '确认领卡'}
            </button>{' '}
            <button disabled={busy} onClick={() => void go('cancel')}>
              取消本次操作
            </button>
          </p>
        </>
      ) : (
        <button disabled={busy} onClick={() => void go('preview')}>
          查看操作详情
        </button>
      )}
    </main>
  );
}
