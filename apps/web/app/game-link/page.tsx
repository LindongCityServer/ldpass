'use client';

import { useEffect, useRef, useState } from 'react';

type Preview = { username: string; instanceName: string; xuid: string; expiresAt: string };
export default function GameLinkPage() {
  const proof = useRef('');
  const [info, setInfo] = useState<Preview | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('请先在本浏览器登录临东通，再核对游戏账号。');
  useEffect(() => {
    if (location.hash) {
      proof.current = location.hash.slice(1);
      history.replaceState(null, '', location.pathname);
    }
  }, []);
  async function request(confirm: boolean) {
    if (busy) return;
    const [id, token] = proof.current.split('.');
    if (!id || !/^[0-9a-f-]{36}$/i.test(id) || !token) {
      setMessage('请从游戏中重新打开完整的绑定链接。');
      return;
    }
    setBusy(true);
    try {
      const response = await fetch(
        '/api/wallet/game-links/' + id + (confirm ? '/confirm' : '/preview'),
        {
          method: 'POST',
          credentials: 'same-origin',
          redirect: 'error',
          cache: 'no-store',
          headers: {
            'Content-Type': 'application/json',
            ...(info ? { 'X-Game-Preview-Account': encodeURIComponent(info.username) } : {}),
          },
          body: JSON.stringify({ token }),
        },
      );
      if (!response.ok) {
        setInfo(null);
        setMessage(
          response.status === 401
            ? '请在新标签页登录后返回重试。'
            : response.status === 409
              ? '票据已使用或账号已绑定，请回游戏查询。'
              : '无法绑定，请检查账号状态或重新申请链接。',
        );
        return;
      }
      const data = await response.json();
      if (confirm) {
        proof.current = '';
        setInfo(null);
        setMessage('绑定成功。请回游戏查询绑定结果。');
      } else {
        setInfo(data);
        setMessage('仅在本人发起申请、下方信息准确时确认。');
      }
    } catch {
      setMessage('未收到结果，请先回游戏查询状态。');
    } finally {
      setBusy(false);
    }
  }
  return (
    <main style={{ maxWidth: 520, margin: '12vh auto', padding: 24, lineHeight: 1.7 }}>
      <h1>绑定临东通</h1>
      <p role="status">{message}</p>
      {info && (
        <>
          <p>
            临东通账号　{info.username}
            <br />
            游戏实例　{info.instanceName}
            <br />
            XUID　{info.xuid}
            <br />
            有效期至　{new Date(info.expiresAt).toLocaleString()}
          </p>
          <p>
            确认后，该实例可读取所属发卡方的卡券标题、状态、权益、冻结值和有效期。此授权不包含扣减。若信息有误，请关闭页面。
          </p>
        </>
      )}
      {!message.startsWith('绑定成功') && (
        <button disabled={busy} onClick={() => void request(!!info)}>
          {busy ? '处理中…' : info ? '同意并绑定' : '核对账号'}
        </button>
      )}
      <p>
        <a href="/game-link/manage">管理已绑定的游戏账号</a>
      </p>
    </main>
  );
}
