'use client';

import { useEffect, useState } from 'react';
import { brandAssets } from '@ldpass/ui';
import { ThemeSettings } from '../theme-provider';
import {
  canApprove,
  createLoginHref,
  createReturnPath,
  type LindongSessionState,
} from './lindong-client-flow';
import styles from './lindong-client.module.css';

type SessionUser = {
  id: string;
  username: string;
  status: string;
  avatarUrl: string | null;
  avatarFallbackUrl: string | null;
};

interface SessionResponse {
  user: SessionUser | null;
}

export function LindongClientForm() {
  const [note, setNote] = useState('仅在你刚刚从临东客户端发起登录时继续。');
  const [busy, setBusy] = useState(false);
  const [sessionState, setSessionState] = useState<LindongSessionState>('loading');
  const [sessionUser, setSessionUser] = useState<SessionUser | null>(null);
  const [sessionLoadKey, setSessionLoadKey] = useState(0);
  const [returnPath, setReturnPath] = useState('/lindong-client');
  const [returnPathReady, setReturnPathReady] = useState(false);

  useEffect(() => {
    if (typeof window !== 'undefined') {
      setReturnPath(createReturnPath(window.location.pathname, window.location.search));
      setReturnPathReady(true);
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    const timeout = window.setTimeout(() => controller.abort(), 15000);
    let isMounted = true;

    const loadSession = async () => {
      setSessionState('loading');
      setSessionUser(null);
      try {
        const response = await fetch('/api/auth/session', {
          credentials: 'include',
          cache: 'no-store',
          signal: controller.signal,
        });
        if (!response.ok) {
          throw new Error(`session request failed: ${response.status}`);
        }
        const result = (await response.json()) as SessionResponse;
        if (!isMounted) {
          return;
        }
        setSessionUser(result.user ?? null);
        setSessionState(result.user ? 'ready' : 'signed-out');
      } catch {
        if (isMounted) {
          setSessionUser(null);
          setSessionState('error');
        }
      } finally {
        window.clearTimeout(timeout);
      }
    };

    void loadSession();
    return () => {
      isMounted = false;
      controller.abort();
      window.clearTimeout(timeout);
    };
  }, [sessionLoadKey]);

  const switchAccountHref = createLoginHref(returnPath);

  async function approve() {
    if (!canApprove(busy, sessionState, sessionUser)) {
      return;
    }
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
          允许启动器读取已绑定的游戏名和 Xbox 用户
          ID，用于匹配本机微软账号和核验入服资格。授权有效期为 30 分钟。
        </p>

        <SessionStatus
          state={sessionState}
          loginHref={switchAccountHref}
          onRetry={() => setSessionLoadKey((key) => key + 1)}
        />
        {sessionUser ? <SessionIdentity user={sessionUser} /> : null}

        <p className="flow-notice" role="status" aria-live="polite">
          {note}
        </p>
        <div className={styles.actions}>
          {sessionState === 'ready' && sessionUser?.status === 'Active' ? (
            <button
              className="primary-action"
              type="button"
              disabled={busy || !canApprove(busy, sessionState, sessionUser)}
              onClick={() => void approve()}
            >
              {busy ? '正在核验…' : '确认并返回临东'}
            </button>
          ) : null}
          {returnPathReady && sessionState !== 'loading' && sessionState !== 'error' ? (
            <a className="secondary-action" href={switchAccountHref}>
              {sessionState === 'signed-out' ? '登录后继续' : '切换账号'}
            </a>
          ) : null}
        </div>
      </section>
    </main>
  );
}

function SessionStatus({
  state,
  onRetry,
  loginHref,
}: {
  state: LindongSessionState;
  onRetry: () => void;
  loginHref: string;
}) {
  if (state === 'loading') {
    return <p className={styles.sessionStatus}>正在读取登录会话…</p>;
  }
  if (state === 'error') {
    return (
      <div className={`${styles.sessionStatus} ${styles.sessionError}`} role="status">
        <span>无法读取登录会话，请刷新后重试。</span>
        <button className="secondary-action" type="button" onClick={onRetry}>
          重试
        </button>
      </div>
    );
  }
  if (state === 'signed-out') {
    return (
      <p className={styles.sessionStatus}>
        当前未登录。<a href={loginHref}>登录后继续</a>
      </p>
    );
  }
  return <p className={styles.sessionStatus}>当前登录账号如下。确认按钮才会开始授权。</p>;
}

function SessionIdentity({ user }: { user: SessionUser }) {
  return (
    <section className={styles.identity} aria-label="当前登录账号">
      <UserAvatar user={user} />
      <div className={styles.identityDetails}>
        <strong>{user.username}</strong>
        <span>用户 ID：{user.id}</span>
        <span>账号状态：{user.status}</span>
      </div>
    </section>
  );
}

function UserAvatar({ user }: { user: SessionUser }) {
  const [source, setSource] = useState<string | null>(user.avatarUrl || user.avatarFallbackUrl);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    setSource(user.avatarUrl || user.avatarFallbackUrl);
    setFailed(false);
  }, [user.avatarFallbackUrl, user.avatarUrl]);

  if (!source || failed) {
    return (
      <span className={styles.avatarFallback} aria-label={`${user.username} 的头像`}>
        {user.username.slice(0, 1).toUpperCase() || '?'}
      </span>
    );
  }

  return (
    <img
      className={styles.avatar}
      src={source}
      alt={`${user.username} 的头像`}
      onError={() => {
        if (
          source === user.avatarUrl &&
          user.avatarFallbackUrl &&
          user.avatarFallbackUrl !== source
        ) {
          setSource(user.avatarFallbackUrl);
          return;
        }
        setFailed(true);
      }}
    />
  );
}
