'use client';
import { useState, useEffect } from 'react';

type Item = { bindingId: string; xuid: string; instanceName: string };
export default function Manage() {
  const [links, setLinks] = useState<Item[]>([]);
  const [message, setMessage] = useState('正在读取绑定记录…');
  async function refresh() {
    try {
      const r = await fetch('/api/wallet/game-links', { cache: 'no-store', redirect: 'error' });
      if (!r.ok) throw Error();
      const items = await r.json();
      setLinks(items);
      setMessage(items.length ? '解绑后，该实例将无法再读取你的卡包。' : '暂无已绑定的游戏账号。');
    } catch {
      setLinks([]);
      setMessage('无法读取绑定记录，请登录后重试。');
    }
  }
  useEffect(() => {
    void refresh();
  }, []);
  async function revoke(item: Item) {
    if (!window.confirm('解除 ' + item.instanceName + ' 的绑定？XUID ' + item.xuid)) return;
    try {
      const r = await fetch('/api/wallet/game-links/' + item.bindingId + '/revoke', {
        method: 'POST',
        redirect: 'error',
        headers: { 'Content-Type': 'application/json' },
        body: '{}',
      });
      if (!r.ok) throw Error();
      await refresh();
    } catch {
      setMessage('未能确认解绑结果，请刷新查看。');
    }
  }
  return (
    <main style={{ maxWidth: 520, margin: '12vh auto', padding: 24 }}>
      <h1>游戏账号绑定</h1>
      <p role="status">{message}</p>
      {links.map((item) => (
        <section key={item.bindingId}>
          <h2>{item.instanceName}</h2>
          <p>XUID　{item.xuid}</p>
          <button onClick={() => void revoke(item)}>解除绑定</button>
        </section>
      ))}
      <p>
        <button onClick={() => void refresh()}>刷新</button>
      </p>
    </main>
  );
}
