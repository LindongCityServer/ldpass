'use client';

import { useEffect, useState } from 'react';
import { getJson } from './api-client';

interface QqLoginEntryProps {
  /** 登录成功后回到的站内路径。 */
  redirectPath?: string;
  /** 发起登录的页面，失败时 QQ 回调会回到这里。 */
  originPath?: string;
  /** 外层容器类名，默认使用登录页的区块样式。 */
  className?: string;
}

/**
 * 「用 QQ 帐号登录」入口。
 *
 * 按 QQ 互联《网站前端页面规范》，必须使用腾讯提供的标准标识、不得自行修改，
 * 并放在登录页/注册页易于查找的位置，所以这里直接引用官方按钮素材。
 */
export function QqLoginEntry({
  redirectPath = '/account',
  originPath = '/login',
  className,
}: QqLoginEntryProps) {
  const [enabled, setEnabled] = useState(false);
  const [isEmbedded, setIsEmbedded] = useState(false);

  useEffect(() => {
    let isMounted = true;

    // QQ 授权页不能嵌在 iframe 里，嵌入场景直接不展示入口。
    setIsEmbedded(window.self !== window.top);

    getJson<{ enabled: boolean }>('/api/auth/qq/status')
      .then((result) => {
        if (isMounted) {
          setEnabled(result.enabled);
        }
      })
      .catch(() => {
        if (isMounted) {
          setEnabled(false);
        }
      });

    return () => {
      isMounted = false;
    };
  }, []);

  if (!enabled || isEmbedded) {
    return null;
  }

  const href = `/api/auth/qq/start?redirect=${encodeURIComponent(redirectPath)}&origin=${encodeURIComponent(originPath)}`;

  return (
    <div className={className ?? 'qq-login-section'}>
      <p className="qq-login-divider">
        <span>其他登录方式</span>
      </p>
      {/*
        规范 1.3 提供「16×16 小图标 + 文字链接」形式，图标不得修改；
        文字用官方的「QQ登录」，外层按钮样式与站内其他次级操作保持一致。
        用 target="_top" 跳出可能存在的 iframe，rel 阻止 opener 访问。
      */}
      <div className="qq-login-button">
        <a
          className="qq-login-chip"
          href={href}
          target="_top"
          rel="noopener noreferrer"
          aria-label="用 QQ 帐号登录"
        >
          <img src="/brand/qq_login_16x16.png" alt="" width={16} height={16} />
          <span>QQ登录</span>
        </a>
      </div>
    </div>
  );
}
