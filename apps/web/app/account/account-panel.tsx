'use client';

import { useEffect, useState, type FormEvent } from 'react';
import { deleteJson, getJson, postJson } from '../api-client';
import { DialogPortal } from '../dialog-portal';

interface SessionResponse {
  user: {
    username: string;
    email: string;
    role: 'user' | 'admin' | 'super_admin';
    status: string;
    reviewInfo: string | null;
    reviewRejectedReason: string | null;
    serverAccountName: string | null;
    serverAccountVerified: boolean;
    avatarUrl: string | null;
    avatarFallbackUrl: string | null;
    expirationReminderDays: number;
    hasPassword: boolean;
  } | null;
}

interface ProviderSessionResponse {
  providerAccount: {
    providerName: string;
    providerSlug: string;
    providerStatus: string;
    email: string;
    displayName: string;
    status: string;
    role: string;
  } | null;
}

interface AccountDevice {
  id: string;
  system: 'android' | 'ios' | 'windows' | 'macos' | 'linux' | 'other';
  label: string | null;
  trustedUntil: string | null;
  revokedAt: string | null;
  activeSessionCount: number;
  lastLoginIp: string | null;
  lastLoginIpRegion: IpRegionLike | null;
  lastLoginAt: string | null;
  createdAt: string;
  updatedAt: string;
}

interface IpRegionLike {
  country?: string;
  provinceOrState?: string;
  city?: string;
  address?: string;
  source: string;
}

interface AccountDevicesResponse {
  devices: AccountDevice[];
}

interface DeviceLoginApproval {
  id: string;
  deviceSystem: AccountDevice['system'];
  deviceLabel: string | null;
  ipAddress: string | null;
  ipRegion: IpRegionLike | null;
  expiresAt: string;
  createdAt: string;
}

interface DeviceLoginApprovalsResponse {
  approvals: DeviceLoginApproval[];
}

interface AccountQqLink {
  id: string;
  scope: 'c2c' | 'group';
  groupOpenId: string | null;
  createdAt: string;
  lastSeenAt: string | null;
}

interface AccountQqLinksResponse {
  links: AccountQqLink[];
}

interface AccountQqConnectBinding {
  nickname: string | null;
  avatarUrl: string | null;
  createdAt: string;
  lastLoginAt: string | null;
}

interface AccountQqConnectResponse {
  binding: AccountQqConnectBinding | null;
}

interface QqLinkCodeResponse {
  code: string;
  expiresAt: string;
}

interface AccountPreferencesResponse {
  user: NonNullable<SessionResponse['user']>;
}

interface AccountAvatarResponse {
  user: NonNullable<SessionResponse['user']>;
  nextAction: 'pending_review' | 'updated';
}

interface ResubmitReviewResponse {
  user: NonNullable<SessionResponse['user']>;
}

interface ServerAccountChallenge {
  id: string;
  serverId: string;
  code: string;
  expiresAt: string;
}

interface ServerAccountRebindStartResponse {
  user: NonNullable<SessionResponse['user']>;
  challenge: ServerAccountChallenge;
}

interface ServerAccountRebindCheckResponse {
  status: 'waiting' | 'verified' | 'rotated' | 'expired';
  user: NonNullable<SessionResponse['user']>;
  challenge?: ServerAccountChallenge;
}

type AccountDialog =
  | 'avatar'
  | 'preferences'
  | 'password'
  | 'pin'
  | 'server'
  | 'qqConnect'
  | 'qqLinks'
  | 'deviceApprovals'
  | 'devices'
  | 'review'
  | 'delete';

function UserAvatar({
  avatarUrl,
  fallbackUrl,
}: {
  avatarUrl: string | null;
  fallbackUrl: string | null;
}) {
  const [currentUrl, setCurrentUrl] = useState(avatarUrl);

  useEffect(() => {
    setCurrentUrl(avatarUrl);
  }, [avatarUrl]);

  if (!currentUrl) {
    return <span className="avatar" aria-hidden="true" />;
  }

  return (
    <img
      className="avatar"
      src={currentUrl}
      alt=""
      width={28}
      height={28}
      onError={() => setCurrentUrl(currentUrl === fallbackUrl ? null : fallbackUrl)}
    />
  );
}

export function AccountPanel({ initialDialog = null }: { initialDialog?: AccountDialog | null }) {
  const [session, setSession] = useState<SessionResponse['user']>(null);
  const [providerAccount, setProviderAccount] =
    useState<ProviderSessionResponse['providerAccount']>(null);
  const [devices, setDevices] = useState<AccountDevice[]>([]);
  const [deviceApprovals, setDeviceApprovals] = useState<DeviceLoginApproval[]>([]);
  const [qqLinks, setQqLinks] = useState<AccountQqLink[]>([]);
  const [qqConnectBinding, setQqConnectBinding] = useState<AccountQqConnectBinding | null>(null);
  const [isUnlinkingQqConnect, setIsUnlinkingQqConnect] = useState(false);
  const [qqLinkCode, setQqLinkCode] = useState<QqLinkCodeResponse | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [isDevicesLoading, setIsDevicesLoading] = useState(false);
  const [isDeviceApprovalsLoading, setIsDeviceApprovalsLoading] = useState(false);
  const [isQqLinksLoading, setIsQqLinksLoading] = useState(false);
  const [isGeneratingQqLinkCode, setIsGeneratingQqLinkCode] = useState(false);
  const [revokingQqLinkId, setRevokingQqLinkId] = useState<string | null>(null);
  const [isSettingPin, setIsSettingPin] = useState(false);
  const [isChangingPassword, setIsChangingPassword] = useState(false);
  const [isSavingPreferences, setIsSavingPreferences] = useState(false);
  const [isSavingAvatar, setIsSavingAvatar] = useState(false);
  const [isStartingServerRebind, setIsStartingServerRebind] = useState(false);
  const [isCheckingServerRebind, setIsCheckingServerRebind] = useState(false);
  const [isResubmittingReview, setIsResubmittingReview] = useState(false);
  const [isDeleting, setIsDeleting] = useState(false);
  const [revokingDeviceId, setRevokingDeviceId] = useState<string | null>(null);
  const [deletingDeviceId, setDeletingDeviceId] = useState<string | null>(null);
  const [resolvingApprovalId, setResolvingApprovalId] = useState<string | null>(null);
  const [serverRebindChallenge, setServerRebindChallenge] = useState<ServerAccountChallenge | null>(
    null,
  );
  const [activeDialog, setActiveDialog] = useState<AccountDialog | null>(initialDialog);

  useEffect(() => {
    let isMounted = true;

    const loadAccount = async () => {
      try {
        const [result, providerSession] = await Promise.all([
          getJson<SessionResponse>('/api/auth/session'),
          getJson<ProviderSessionResponse>('/api/providers/auth/session').catch(() => ({
            providerAccount: null,
          })),
        ]);
        if (!isMounted) {
          return;
        }

        setSession(result.user);
        setProviderAccount(providerSession.providerAccount);
        if (!result.user) {
          setMessage(
            providerSession.providerAccount
              ? '当前已登录发卡方账户，可进入发卡方后台；如需管理个人账户请先登录。'
              : '请先登录后再管理账户。',
          );
          return;
        }

        if (result.user.status !== 'Active') {
          setDevices([]);
          setDeviceApprovals([]);
          setQqLinks([]);
          setQqConnectBinding(null);
          setMessage(formatInactiveAccountMessage(result.user.status));
          return;
        }

        setIsDevicesLoading(true);
        setIsDeviceApprovalsLoading(true);
        setIsQqLinksLoading(true);
        const [devicesResult, approvalsResult, qqLinksResult, qqConnectResult] = await Promise.all([
          getJson<AccountDevicesResponse>('/api/auth/account/devices'),
          getJson<DeviceLoginApprovalsResponse>('/api/auth/account/device-login-approvals'),
          getJson<AccountQqLinksResponse>('/api/account/qq-links'),
          getJson<AccountQqConnectResponse>('/api/auth/qq/binding'),
        ]);

        if (!isMounted) {
          return;
        }

        setDevices(devicesResult.devices);
        setDeviceApprovals(approvalsResult.approvals);
        setQqLinks(qqLinksResult.links);
        setQqConnectBinding(qqConnectResult.binding);
      } catch (error) {
        if (isMounted) {
          setMessage(error instanceof Error ? error.message : '读取会话失败。');
        }
      } finally {
        if (isMounted) {
          setIsLoading(false);
          setIsDevicesLoading(false);
          setIsDeviceApprovalsLoading(false);
          setIsQqLinksLoading(false);
        }
      }
    };

    void loadAccount();

    return () => {
      isMounted = false;
    };
  }, []);

  const logout = async () => {
    await postJson('/api/auth/logout');
    window.location.href = '/login';
  };

  const logoutProvider = async () => {
    await postJson('/api/providers/auth/logout');
    window.location.href = '/provider/login';
  };

  const deleteAccount = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();

    const form = new FormData(event.currentTarget);
    const password = String(form.get('password') ?? '');
    const confirmUsername = String(form.get('confirmUsername') ?? '');
    const passwordless = session?.hasPassword === false;

    if (passwordless) {
      if (confirmUsername.trim() !== (session?.username ?? '')) {
        setMessage('请输入当前用户名后再注销账户。');
        return;
      }
    } else if (!password) {
      setMessage('请输入当前密码后再注销账户。');
      return;
    }

    if (!window.confirm('注销账户会删除当前账户并退出登录，确定继续吗？')) {
      return;
    }

    setIsDeleting(true);
    setMessage(null);

    try {
      await postJson(
        '/api/auth/account/delete',
        passwordless ? { confirmUsername: confirmUsername.trim() } : { password },
      );
      setMessage('账户已注销，正在返回注册页面。');
      window.location.href = '/register';
    } catch (error) {
      setMessage(error instanceof Error ? error.message : '注销账户失败。');
    } finally {
      setIsDeleting(false);
    }
  };

  const setPin = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();

    const formElement = event.currentTarget;
    const form = new FormData(formElement);
    const password = String(form.get('pinPassword') ?? '');
    const pin = String(form.get('pin') ?? '');

    if (!password || !pin) {
      setMessage('请输入当前密码和 PIN。');
      return;
    }

    setIsSettingPin(true);
    setMessage(null);

    try {
      await postJson('/api/auth/account/pin', {
        password,
        pin,
      });
      formElement.reset();
      setMessage('PIN 已设置，可用于确认卡券消耗等敏感操作。');
      setActiveDialog(null);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : '设置 PIN 失败。');
    } finally {
      setIsSettingPin(false);
    }
  };

  const changePassword = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();

    const formElement = event.currentTarget;
    const form = new FormData(formElement);
    const currentPassword = String(form.get('currentPassword') ?? '');
    const nextPassword = String(form.get('nextPassword') ?? '');
    const confirmPassword = String(form.get('confirmPassword') ?? '');
    const passwordless = session?.hasPassword === false;

    if ((!passwordless && !currentPassword) || !nextPassword || !confirmPassword) {
      setMessage(passwordless ? '请输入新密码。' : '请输入当前密码和新密码。');
      return;
    }

    if (nextPassword !== confirmPassword) {
      setMessage('两次输入的新密码不一致。');
      return;
    }

    setIsChangingPassword(true);
    setMessage(null);

    try {
      await postJson(
        '/api/auth/account/password',
        passwordless ? { nextPassword } : { currentPassword, nextPassword },
      );
      formElement.reset();
      setMessage(passwordless ? '密码已设置，之后也能用密码登录。' : '密码已修改，下次登录请使用新密码。');
      setActiveDialog(null);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : '修改密码失败。');
    } finally {
      setIsChangingPassword(false);
    }
  };

  const resubmitReviewInfo = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();

    const form = new FormData(event.currentTarget);
    const reviewInfo = String(form.get('reviewInfo') ?? '').trim();

    if (reviewInfo.length < 2) {
      setMessage('审核信息至少需要 2 个字符。');
      return;
    }

    setIsResubmittingReview(true);
    setMessage(null);

    try {
      const result = await postJson<ResubmitReviewResponse>('/api/auth/account/review/resubmit', {
        reviewInfo,
      });
      setSession(result.user);
      setMessage('审核信息已提交，账户重新进入待审核状态。');
      setActiveDialog(null);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : '提交审核信息失败。');
    } finally {
      setIsResubmittingReview(false);
    }
  };

  const savePreferences = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();

    const form = new FormData(event.currentTarget);
    const expirationReminderDays = Number(form.get('expirationReminderDays'));

    if (
      !Number.isInteger(expirationReminderDays) ||
      expirationReminderDays < 1 ||
      expirationReminderDays > 90
    ) {
      setMessage('过期提醒时间需要设置为 1 到 90 天之间的整数。');
      return;
    }

    setIsSavingPreferences(true);
    setMessage(null);

    try {
      const result = await postJson<AccountPreferencesResponse>('/api/auth/account/preferences', {
        expirationReminderDays,
      });
      setSession(result.user);
      setMessage('提醒偏好已保存。');
      setActiveDialog(null);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : '保存提醒偏好失败。');
    } finally {
      setIsSavingPreferences(false);
    }
  };

  const saveAvatar = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();

    const form = new FormData(event.currentTarget);
    const avatarUrl = String(form.get('avatarUrl') ?? '').trim();
    const reason = String(form.get('reason') ?? '').trim();

    if (!avatarUrl) {
      setMessage('请输入图床头像链接。');
      return;
    }

    setIsSavingAvatar(true);
    setMessage(null);

    try {
      const result = await postJson<AccountAvatarResponse>('/api/auth/account/avatar', {
        avatarUrl,
        ...(reason ? { reason } : {}),
      });
      setSession(result.user);
      setMessage(
        result.nextAction === 'pending_review'
          ? '头像链接已提交，管理员审核通过后生效。'
          : '头像已更新。',
      );
      setActiveDialog(null);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : '提交头像失败。');
    } finally {
      setIsSavingAvatar(false);
    }
  };

  const restoreDefaultAvatar = async () => {
    if (!window.confirm('恢复默认头像吗？当前自定义头像会被移除。')) {
      return;
    }

    setIsSavingAvatar(true);
    setMessage(null);

    try {
      const result = await postJson<AccountAvatarResponse>('/api/auth/account/avatar', {
        avatarUrl: '',
      });
      setSession(result.user);
      setMessage('头像已恢复为默认头像。');
      setActiveDialog(null);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : '恢复默认头像失败。');
    } finally {
      setIsSavingAvatar(false);
    }
  };

  const revokeDevice = async (device: AccountDevice) => {
    if (
      !window.confirm(
        `下线「${device.label ?? formatDeviceSystem(device.system)}」吗？该设备上的登录会话会失效。`,
      )
    ) {
      return;
    }

    setRevokingDeviceId(device.id);
    setMessage(null);

    try {
      await postJson(`/api/auth/account/devices/${device.id}/revoke`);
      const revokedAt = new Date().toISOString();
      setDevices((currentDevices) =>
        currentDevices.map((item) =>
          item.id === device.id
            ? {
                ...item,
                revokedAt,
                activeSessionCount: 0,
              }
            : item,
        ),
      );
      setMessage('设备已下线，该设备上的登录会话会失效。');
    } catch (error) {
      setMessage(error instanceof Error ? error.message : '下线设备失败。');
    } finally {
      setRevokingDeviceId(null);
    }
  };

  const deleteDevice = async (device: AccountDevice) => {
    if (
      !window.confirm(
        `删除「${device.label ?? formatDeviceSystem(device.system)}」吗？该设备的登录记录会从列表中移除。`,
      )
    ) {
      return;
    }

    setDeletingDeviceId(device.id);
    setMessage(null);

    try {
      await deleteJson(`/api/auth/account/devices/${device.id}`);
      setDevices((currentDevices) => currentDevices.filter((item) => item.id !== device.id));
      setMessage('已删除该下线设备。');
    } catch (error) {
      setMessage(error instanceof Error ? error.message : '删除设备失败。');
    } finally {
      setDeletingDeviceId(null);
    }
  };

  const startServerRebind = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();

    const form = new FormData(event.currentTarget);
    const serverId = String(form.get('serverId') ?? '').trim();

    if (!serverId) {
      setMessage('请输入要绑定的服务器 ID。');
      return;
    }

    setIsStartingServerRebind(true);
    setMessage(null);

    try {
      const result = await postJson<ServerAccountRebindStartResponse>(
        '/api/auth/account/server-account/rebind/start',
        {
          serverId,
        },
      );
      setSession(result.user);
      setServerRebindChallenge(result.challenge);
      setMessage(
        `请在服务器聊天中使用 ${result.challenge.serverId} 发送验证码 ${result.challenge.code}，有效期至 ${new Date(result.challenge.expiresAt).toLocaleString('zh-CN')}。`,
      );
    } catch (error) {
      setMessage(error instanceof Error ? error.message : '开始服务器账号换绑失败。');
    } finally {
      setIsStartingServerRebind(false);
    }
  };

  const checkServerRebind = async () => {
    if (!serverRebindChallenge) {
      return;
    }

    setIsCheckingServerRebind(true);
    setMessage(
      `正在检查 ${serverRebindChallenge.serverId} 是否发送了验证码 ${serverRebindChallenge.code}。`,
    );

    try {
      const result = await postJson<ServerAccountRebindCheckResponse>(
        `/api/auth/account/server-account/rebind/${serverRebindChallenge.id}/check`,
      );
      setSession(result.user);

      if (result.status === 'verified') {
        setServerRebindChallenge(null);
        setMessage('服务器账号已换绑，其余设备会被退出登录。');
        setActiveDialog(null);
        const devicesResult = await getJson<AccountDevicesResponse>('/api/auth/account/devices');
        setDevices(devicesResult.devices);
        return;
      }

      if (result.status === 'expired') {
        setServerRebindChallenge(null);
        setMessage('验证码已过期，请重新开始换绑。');
        return;
      }

      if (result.status === 'rotated' && result.challenge) {
        setServerRebindChallenge(result.challenge);
        setMessage(
          `验证码已更新。请改为发送 ${result.challenge.code}，有效期至 ${new Date(result.challenge.expiresAt).toLocaleString('zh-CN')}。`,
        );
        return;
      }

      setMessage(
        `还没有检测到验证码。请确认 ${serverRebindChallenge.serverId} 已发送 ${serverRebindChallenge.code}。`,
      );
    } catch (error) {
      setMessage(error instanceof Error ? error.message : '检查服务器账号换绑失败。');
    } finally {
      setIsCheckingServerRebind(false);
    }
  };

  const generateQqLinkCode = async () => {
    setIsGeneratingQqLinkCode(true);
    setMessage(null);

    try {
      const result = await postJson<QqLinkCodeResponse>('/api/account/qq-link/code');
      setQqLinkCode(result);
      setMessage('绑定码已生成，请私聊 QQ 机器人发送 /绑定 绑定码。');
    } catch (error) {
      setMessage(error instanceof Error ? error.message : '生成 QQ 绑定码失败。');
    } finally {
      setIsGeneratingQqLinkCode(false);
    }
  };

  const copyQqLinkCode = async () => {
    if (!qqLinkCode) {
      return;
    }

    try {
      await window.navigator.clipboard.writeText(qqLinkCode.code);
      setMessage('绑定码已复制。');
    } catch {
      setMessage('当前浏览器无法自动复制，请手动选择绑定码复制。');
    }
  };

  const revokeQqLink = async (link: AccountQqLink) => {
    const scopeLabel = link.scope === 'c2c' ? '单聊' : '群';
    if (
      !window.confirm(
        `解绑这个 QQ ${scopeLabel}身份吗？解绑后该 QQ 将不能再通过机器人使用此临东通账号的绑定能力。`,
      )
    ) {
      return;
    }

    setRevokingQqLinkId(link.id);
    setMessage(null);

    try {
      await deleteJson(`/api/account/qq-links/${encodeURIComponent(link.id)}`);
      setQqLinks((currentLinks) => currentLinks.filter((item) => item.id !== link.id));
      setMessage('QQ 绑定已解除。');
    } catch (error) {
      setMessage(error instanceof Error ? error.message : '解绑 QQ 失败。');
    } finally {
      setRevokingQqLinkId(null);
    }
  };

  const unlinkQqConnect = async () => {
    if (
      !window.confirm(
        '解绑这个 QQ 身份吗？解绑后将不能再用它登录临东通，需要重新点击「用 QQ 帐号登录」绑定。',
      )
    ) {
      return;
    }

    setIsUnlinkingQqConnect(true);
    setMessage(null);

    try {
      await deleteJson('/api/auth/qq/binding');
      setQqConnectBinding(null);
      setMessage('已解绑 QQ 登录。');
    } catch (error) {
      setMessage(error instanceof Error ? error.message : '解绑 QQ 登录失败。');
    } finally {
      setIsUnlinkingQqConnect(false);
    }
  };

  const resolveDeviceApproval = async (
    approval: DeviceLoginApproval,
    action: 'approve' | 'reject',
  ) => {
    setResolvingApprovalId(approval.id);
    setMessage(null);

    try {
      await postJson(`/api/auth/account/device-login-approvals/${approval.id}/${action}`);
      setDeviceApprovals((currentApprovals) =>
        currentApprovals.filter((item) => item.id !== approval.id),
      );
      setMessage(
        action === 'approve' ? '已批准新设备登录，请回到新设备继续检查。' : '已拒绝新设备登录。',
      );
    } catch (error) {
      setMessage(error instanceof Error ? error.message : '处理新设备确认失败。');
    } finally {
      setResolvingApprovalId(null);
    }
  };

  const canUseAccountSettings = session?.status === 'Active';
  const serverAccountLabel = session
    ? session.serverAccountVerified
      ? (session.serverAccountName ?? '已验证')
      : session.serverAccountName
        ? `${session.serverAccountName} · 未验证`
        : '未验证'
    : '未登录';
  const activeDeviceCount = devices.filter((device) => !device.revokedAt).length;
  const activeDialogTitle = activeDialog ? getAccountDialogTitle(activeDialog) : '';
  const isAdminAccount =
    session?.status === 'Active' && (session.role === 'admin' || session.role === 'super_admin');
  const backofficeEntrances = [
    ...(isAdminAccount
      ? [
          {
            href: '/admin',
            icon: 'admin_panel_settings',
            title: '平台管理',
            detail: `${formatUserRole(session?.role ?? 'user')} · 管理用户、发卡方和平台配置`,
          },
        ]
      : []),
    ...(providerAccount
      ? [
          {
            href: '/provider/dashboard',
            icon: 'storefront',
            title: '发卡方后台',
            detail: `${providerAccount.providerName} · ${formatProviderAccountStatus(providerAccount)}`,
          },
        ]
      : []),
  ];

  return (
    <section className="account-page" aria-labelledby="account-title">
      <div className="account-titlebar">
        <div>
          <span className="account-kicker">账户中心</span>
          <h1 id="account-title">账户</h1>
        </div>
        <div className="account-titlebar-actions">
          {backofficeEntrances.map((entry) => (
            <a className="secondary-action" href={entry.href} key={entry.href}>
              <span className="material-symbols-rounded" aria-hidden="true">
                {entry.icon}
              </span>
              <span>{entry.title}</span>
            </a>
          ))}
          <a className="secondary-action" href="/">
            返回钱包
          </a>
          <button
            className="secondary-action"
            type="button"
            onClick={() => void (session ? logout() : logoutProvider())}
          >
            {session ? '退出登录' : providerAccount ? '退出发卡方' : '退出登录'}
          </button>
        </div>
      </div>

      {message ? (
        <div className="flow-notice" role="status" aria-live="polite">
          <span>{message}</span>
        </div>
      ) : null}

      {isLoading ? <p className="empty-note">正在读取账户信息。</p> : null}

      {session ? (
        <>
          <section className="account-summary" aria-label="账户总览">
            <UserAvatar avatarUrl={session.avatarUrl} fallbackUrl={session.avatarFallbackUrl} />
            <div className="account-summary-main">
              <strong>{session.username}</strong>
              <span>{session.email}</span>
            </div>
            <dl className="account-summary-grid">
              <div>
                <dt>状态</dt>
                <dd>{session.status}</dd>
              </div>
              <div>
                <dt>服务器账号</dt>
                <dd>{serverAccountLabel}</dd>
              </div>
              <div>
                <dt>权益提醒</dt>
                <dd>提前 {session.expirationReminderDays} 天</dd>
              </div>
              <div>
                <dt>登录设备</dt>
                <dd>{isDevicesLoading ? '读取中' : `${activeDeviceCount} 台`}</dd>
              </div>
            </dl>
            {session.reviewRejectedReason ? (
              <p className="detail-status detail-status-error">
                拒绝原因：{session.reviewRejectedReason}
              </p>
            ) : null}
          </section>

          {backofficeEntrances.length ? (
            <section
              className="account-settings-grid account-backoffice-grid"
              aria-label="后台入口"
            >
              {backofficeEntrances.map((entry) => (
                <a className="account-setting-item" href={entry.href} key={entry.href}>
                  <span className="material-symbols-rounded" aria-hidden="true">
                    {entry.icon}
                  </span>
                  <div>
                    <strong>{entry.title}</strong>
                    <small>{entry.detail}</small>
                  </div>
                  <span className="material-symbols-rounded" aria-hidden="true">
                    chevron_right
                  </span>
                </a>
              ))}
            </section>
          ) : null}

          {canUseAccountSettings ? (
            <section className="account-settings-grid" aria-label="账户设置">
              <button
                className="account-setting-item"
                type="button"
                onClick={() => setActiveDialog('avatar')}
              >
                <span className="material-symbols-rounded" aria-hidden="true">
                  face
                </span>
                <div>
                  <strong>头像</strong>
                  <small>图床链接审核通过后生效</small>
                </div>
                <span className="material-symbols-rounded" aria-hidden="true">
                  chevron_right
                </span>
              </button>
              <button
                className="account-setting-item"
                type="button"
                onClick={() => setActiveDialog('preferences')}
              >
                <span className="material-symbols-rounded" aria-hidden="true">
                  notifications
                </span>
                <div>
                  <strong>提醒偏好</strong>
                  <small>权益过期前 {session.expirationReminderDays} 天提醒</small>
                </div>
                <span className="material-symbols-rounded" aria-hidden="true">
                  chevron_right
                </span>
              </button>
              <button
                className="account-setting-item"
                type="button"
                onClick={() => setActiveDialog('pin')}
              >
                <span className="material-symbols-rounded" aria-hidden="true">
                  pin
                </span>
                <div>
                  <strong>PIN</strong>
                  <small>用于确认核销、充值等敏感操作</small>
                </div>
                <span className="material-symbols-rounded" aria-hidden="true">
                  chevron_right
                </span>
              </button>
              <button
                className="account-setting-item"
                type="button"
                onClick={() => setActiveDialog('password')}
              >
                <span className="material-symbols-rounded" aria-hidden="true">
                  password
                </span>
                <div>
                  <strong>密码</strong>
                  <small>使用当前密码确认后自助修改</small>
                </div>
                <span className="material-symbols-rounded" aria-hidden="true">
                  chevron_right
                </span>
              </button>
              <button
                className="account-setting-item"
                type="button"
                onClick={() => setActiveDialog('server')}
              >
                <span className="material-symbols-rounded" aria-hidden="true">
                  verified_user
                </span>
                <div>
                  <strong>服务器账号</strong>
                  <small>{serverAccountLabel}</small>
                </div>
                <span className="material-symbols-rounded" aria-hidden="true">
                  chevron_right
                </span>
              </button>
              <button
                className="account-setting-item"
                type="button"
                onClick={() => setActiveDialog('qqConnect')}
              >
                <span className="material-symbols-rounded" aria-hidden="true">
                  link
                </span>
                <div>
                  <strong>QQ 登录</strong>
                  <small>
                    {qqConnectBinding
                      ? `已绑定：${qqConnectBinding.nickname ?? 'QQ 用户'}`
                      : '未绑定，可绑定后用 QQ 登录'}
                  </small>
                </div>
                <span className="material-symbols-rounded" aria-hidden="true">
                  chevron_right
                </span>
              </button>
              <button
                className="account-setting-item"
                type="button"
                onClick={() => setActiveDialog('qqLinks')}
              >
                <span className="material-symbols-rounded" aria-hidden="true">
                  forum
                </span>
                <div>
                  <strong>QQ 绑定</strong>
                  <small>
                    {isQqLinksLoading
                      ? '读取中'
                      : qqLinks.length > 0
                        ? `${qqLinks.length} 个 QQ 身份已绑定`
                        : '未绑定 QQ'}
                  </small>
                </div>
                <span className="material-symbols-rounded" aria-hidden="true">
                  chevron_right
                </span>
              </button>
              <button
                className="account-setting-item"
                type="button"
                onClick={() => setActiveDialog('deviceApprovals')}
              >
                <span className="material-symbols-rounded" aria-hidden="true">
                  mobile_lock
                </span>
                <div>
                  <strong>新设备确认</strong>
                  <small>
                    {isDeviceApprovalsLoading ? '读取中' : `${deviceApprovals.length} 个待处理`}
                  </small>
                </div>
                <span className="material-symbols-rounded" aria-hidden="true">
                  chevron_right
                </span>
              </button>
              <button
                className="account-setting-item"
                type="button"
                onClick={() => setActiveDialog('devices')}
              >
                <span className="material-symbols-rounded" aria-hidden="true">
                  devices
                </span>
                <div>
                  <strong>登录设备</strong>
                  <small>{isDevicesLoading ? '读取中' : `${devices.length} 条记录`}</small>
                </div>
                <span className="material-symbols-rounded" aria-hidden="true">
                  chevron_right
                </span>
              </button>
              <a className="account-setting-item" href="/api/auth/account/export" download>
                <span className="material-symbols-rounded" aria-hidden="true">
                  download
                </span>
                <div>
                  <strong>导出我的数据</strong>
                  <small>下载账户、卡券、流水与绑定信息的 JSON 副本</small>
                </div>
                <span className="material-symbols-rounded" aria-hidden="true">
                  chevron_right
                </span>
              </a>
              <button
                className="account-setting-item account-setting-danger"
                type="button"
                onClick={() => setActiveDialog('delete')}
              >
                <span className="material-symbols-rounded" aria-hidden="true">
                  delete
                </span>
                <div>
                  <strong>注销账户</strong>
                  <small>删除当前账户并退出登录</small>
                </div>
                <span className="material-symbols-rounded" aria-hidden="true">
                  chevron_right
                </span>
              </button>
            </section>
          ) : (
            <section className="account-state-panel" aria-labelledby="inactive-account-title">
              <div>
                <h2 id="inactive-account-title">账户暂未激活</h2>
                <p>{formatInactiveAccountMessage(session.status)}</p>
                {session.reviewRejectedReason ? (
                  <p>管理员反馈：{session.reviewRejectedReason}</p>
                ) : null}
              </div>
              <div className="form-actions compact-actions">
                {session.status === 'Rejected' || session.status === 'PendingReview' ? (
                  <button
                    className="primary-action"
                    type="button"
                    onClick={() => setActiveDialog('review')}
                  >
                    补充审核信息
                  </button>
                ) : null}
                <a className="secondary-action" href="/register">
                  返回注册流程
                </a>
                <button
                  className="secondary-action"
                  type="button"
                  onClick={() => setActiveDialog('delete')}
                >
                  注销账户
                </button>
              </div>
            </section>
          )}
        </>
      ) : !isLoading ? (
        <div className="form-actions">
          {providerAccount ? (
            <a className="primary-action" href="/provider/dashboard">
              <span className="material-symbols-rounded" aria-hidden="true">
                storefront
              </span>
              <span>进入发卡方后台</span>
            </a>
          ) : null}
          <a className="primary-action" href="/login">
            <span className="material-symbols-rounded" aria-hidden="true">
              login
            </span>
            <span>去登录</span>
          </a>
        </div>
      ) : null}

      {activeDialog && session ? (
        <DialogPortal>
          <div
            className="detail-module-slot account-dialog is-dialog"
            role="dialog"
            aria-modal="true"
            aria-label={activeDialogTitle}
          >
            <button
              className="detail-module-backdrop"
              type="button"
              aria-label="关闭弹窗"
              onClick={() => setActiveDialog(null)}
            />
            <div className="detail-module-panel account-dialog-panel">
              <div className="detail-module-toolbar">
                <strong>{activeDialogTitle}</strong>
                <button
                  className="detail-close-button"
                  type="button"
                  aria-label="关闭"
                  onClick={() => setActiveDialog(null)}
                >
                  <span className="material-symbols-rounded" aria-hidden="true">
                    close
                  </span>
                </button>
              </div>

              {activeDialog === 'avatar' ? (
                <form className="stacked-form" onSubmit={saveAvatar} noValidate>
                  <label>
                    <span>图床头像链接</span>
                    <input
                      type="url"
                      name="avatarUrl"
                      placeholder="https://example.com/avatar.png"
                      maxLength={1000}
                    />
                  </label>
                  <label>
                    <span>申请说明</span>
                    <textarea name="reason" rows={3} maxLength={1000} />
                  </label>
                  <div className="form-actions">
                    <button className="primary-action" type="submit" disabled={isSavingAvatar}>
                      {isSavingAvatar ? '提交中' : '提交审核'}
                    </button>
                    <button
                      className="secondary-action"
                      type="button"
                      disabled={isSavingAvatar}
                      onClick={() => void restoreDefaultAvatar()}
                    >
                      恢复默认头像
                    </button>
                  </div>
                </form>
              ) : null}

              {activeDialog === 'preferences' ? (
                <form className="stacked-form" onSubmit={savePreferences} noValidate>
                  <label>
                    <span>过期前提醒天数</span>
                    <input
                      type="number"
                      name="expirationReminderDays"
                      min={1}
                      max={90}
                      step={1}
                      inputMode="numeric"
                      defaultValue={session.expirationReminderDays}
                      required
                    />
                  </label>
                  <div className="form-actions">
                    <button className="primary-action" type="submit" disabled={isSavingPreferences}>
                      {isSavingPreferences ? '保存中' : '保存'}
                    </button>
                  </div>
                </form>
              ) : null}

              {activeDialog === 'pin' ? (
                <form className="stacked-form" onSubmit={setPin} noValidate>
                  <label>
                    <span>当前密码</span>
                    <input
                      type="password"
                      name="pinPassword"
                      autoComplete="current-password"
                      required
                    />
                  </label>
                  <label>
                    <span>PIN</span>
                    <input
                      type="password"
                      name="pin"
                      inputMode="numeric"
                      pattern="[0-9]{4,12}"
                      autoComplete="off"
                      required
                    />
                  </label>
                  <div className="form-actions">
                    <button className="primary-action" type="submit" disabled={isSettingPin}>
                      {isSettingPin ? '保存中' : '保存'}
                    </button>
                  </div>
                </form>
              ) : null}

              {activeDialog === 'password' ? (
                <form className="stacked-form" onSubmit={changePassword} noValidate>
                  {session.hasPassword === false ? (
                    <p className="empty-note">
                      这个账号是通过 QQ 登录自动开通的，还没有设置密码。设置后可以用用户名和密码登录。
                    </p>
                  ) : (
                    <label>
                      <span>当前密码</span>
                      <input
                        type="password"
                        name="currentPassword"
                        autoComplete="current-password"
                        required
                      />
                    </label>
                  )}
                  <label>
                    <span>新密码</span>
                    <input
                      type="password"
                      name="nextPassword"
                      autoComplete="new-password"
                      minLength={8}
                      required
                    />
                  </label>
                  <label>
                    <span>确认新密码</span>
                    <input
                      type="password"
                      name="confirmPassword"
                      autoComplete="new-password"
                      minLength={8}
                      required
                    />
                  </label>
                  <div className="form-actions">
                    <button className="primary-action" type="submit" disabled={isChangingPassword}>
                      {isChangingPassword ? '保存中' : '保存'}
                    </button>
                  </div>
                </form>
              ) : null}

              {activeDialog === 'server' ? (
                <form className="stacked-form" onSubmit={startServerRebind} noValidate>
                  <label>
                    <span>新的服务器 ID</span>
                    <input
                      type="text"
                      name="serverId"
                      maxLength={64}
                      defaultValue={session.serverAccountName ?? ''}
                      required
                    />
                  </label>
                  {serverRebindChallenge ? (
                    <div className="flow-notice" role="status" aria-live="polite">
                      <strong>{serverRebindChallenge.code}</strong>
                      <span>
                        请在服务器聊天中用 {serverRebindChallenge.serverId} 发送上面的验证码。
                      </span>
                      <div className="form-actions">
                        <button
                          className="secondary-action"
                          type="button"
                          disabled={isCheckingServerRebind}
                          onClick={() => void checkServerRebind()}
                        >
                          {isCheckingServerRebind ? '检查中' : '我已发送，检查'}
                        </button>
                      </div>
                    </div>
                  ) : null}
                  <div className="form-actions">
                    <button
                      className="primary-action"
                      type="submit"
                      disabled={isStartingServerRebind}
                    >
                      {isStartingServerRebind ? '发送中' : '开始换绑'}
                    </button>
                  </div>
                </form>
              ) : null}

              {activeDialog === 'qqConnect' ? (
                <section className="stacked-form" aria-label="QQ 登录">
                  <p className="empty-note">
                    绑定 QQ 后可以直接用 QQ 账号登录临东通。登录时只获取 QQ 昵称、头像与
                    openid，不会获取好友列表、群聊或空间内容。
                  </p>

                  {qqConnectBinding ? (
                    <div className="account-device-list">
                      <article className="account-device-item">
                        <div>
                          <strong>{qqConnectBinding.nickname ?? 'QQ 用户'}</strong>
                          <span>绑定时间：{formatAccountDate(qqConnectBinding.createdAt)}</span>
                          <span>
                            最近登录：
                            {qqConnectBinding.lastLoginAt
                              ? formatAccountDate(qqConnectBinding.lastLoginAt)
                              : '尚未通过 QQ 登录'}
                          </span>
                        </div>
                        {qqConnectBinding.avatarUrl ? (
                          <img
                            className="avatar"
                            src={qqConnectBinding.avatarUrl}
                            alt=""
                            width={40}
                            height={40}
                          />
                        ) : null}
                      </article>
                    </div>
                  ) : (
                    <p className="empty-note">当前没有绑定 QQ 登录。</p>
                  )}

                  <div className="form-actions compact-actions">
                    {qqConnectBinding ? (
                      <button
                        className="danger-action"
                        type="button"
                        disabled={isUnlinkingQqConnect}
                        onClick={() => void unlinkQqConnect()}
                      >
                        {isUnlinkingQqConnect ? '解绑中' : '解绑 QQ 登录'}
                      </button>
                    ) : (
                      <a
                        className="primary-action"
                        href="/api/auth/qq/start?redirect=%2Faccount&origin=%2Faccount"
                      >
                        <span className="material-symbols-rounded" aria-hidden="true">
                          link
                        </span>
                        <span>绑定 QQ</span>
                      </a>
                    )}
                  </div>
                </section>
              ) : null}

              {activeDialog === 'qqLinks' ? (
                <section className="stacked-form" aria-label="QQ 绑定">
                  <p className="empty-note">
                    绑定后可通过 QQ
                    官方机器人使用临东通相关指令。单聊请私聊机器人发送 /绑定；群聊请在群内
                    @机器人 发送 /绑定，按网页提示回群发送 /确认 确认码。
                  </p>

                  {isQqLinksLoading ? <p className="empty-note">正在读取 QQ 绑定。</p> : null}

                  {!isQqLinksLoading && qqLinks.length === 0 ? (
                    <p className="empty-note">当前没有已绑定的 QQ 身份。</p>
                  ) : null}

                  {qqLinks.length > 0 ? (
                    <div className="account-device-list">
                      {qqLinks.map((link) => (
                        <article className="account-device-item" key={link.id}>
                          <div>
                            <strong>{link.scope === 'c2c' ? '单聊已绑定' : '群身份已绑定'}</strong>
                            <span>绑定时间：{formatAccountDate(link.createdAt)}</span>
                            <span>
                              最近使用：
                              {link.lastSeenAt ? formatAccountDate(link.lastSeenAt) : '尚未使用'}
                            </span>
                            {link.groupOpenId ? <span>群标识：{link.groupOpenId}</span> : null}
                          </div>
                          <button
                            className="danger-action"
                            type="button"
                            disabled={revokingQqLinkId === link.id}
                            onClick={() => void revokeQqLink(link)}
                          >
                            {revokingQqLinkId === link.id ? '解绑中' : '解绑'}
                          </button>
                        </article>
                      ))}
                    </div>
                  ) : null}

                  {qqLinkCode ? (
                    <div className="flow-notice" role="status" aria-live="polite">
                      <strong>{qqLinkCode.code}</strong>
                      <span>有效期至 {formatAccountDate(qqLinkCode.expiresAt)}。</span>
                      <span>请私聊 QQ 机器人发送 /绑定 {qqLinkCode.code}</span>
                      <div className="form-actions compact-actions">
                        <button
                          className="secondary-action"
                          type="button"
                          onClick={() => void copyQqLinkCode()}
                        >
                          <span className="material-symbols-rounded" aria-hidden="true">
                            content_copy
                          </span>
                          <span>复制绑定码</span>
                        </button>
                        <button
                          className="secondary-action"
                          type="button"
                          disabled={isGeneratingQqLinkCode}
                          onClick={() => void generateQqLinkCode()}
                        >
                          {isGeneratingQqLinkCode ? '生成中' : '重新生成'}
                        </button>
                      </div>
                    </div>
                  ) : (
                    <div className="form-actions compact-actions">
                      <button
                        className="primary-action"
                        type="button"
                        disabled={isGeneratingQqLinkCode}
                        onClick={() => void generateQqLinkCode()}
                      >
                        <span className="material-symbols-rounded" aria-hidden="true">
                          key
                        </span>
                        <span>{isGeneratingQqLinkCode ? '生成中' : '生成绑定码'}</span>
                      </button>
                    </div>
                  )}
                </section>
              ) : null}

              {activeDialog === 'deviceApprovals' ? (
                <section className="stacked-form" aria-label="新设备登录确认">
                  {isDeviceApprovalsLoading ? (
                    <p className="empty-note">正在读取新设备请求。</p>
                  ) : null}
                  {!isDeviceApprovalsLoading && deviceApprovals.length === 0 ? (
                    <p className="empty-note">暂无待确认的新设备登录。</p>
                  ) : null}
                  <div className="account-device-list">
                    {deviceApprovals.map((approval) => (
                      <article className="account-device-item" key={approval.id}>
                        <div>
                          <strong>
                            {approval.deviceLabel ?? formatDeviceSystem(approval.deviceSystem)}
                          </strong>
                          <span>
                            {formatDeviceSystem(approval.deviceSystem)} · IP{' '}
                            {approval.ipAddress ?? '未知'} · 属地：
                            {formatIpRegion(approval.ipRegion)}
                          </span>
                          <span>
                            发起时间：{new Date(approval.createdAt).toLocaleString('zh-CN')}
                          </span>
                          <span>
                            有效期至：{new Date(approval.expiresAt).toLocaleString('zh-CN')}
                          </span>
                        </div>
                        <div className="form-actions compact-actions">
                          <button
                            className="secondary-action"
                            type="button"
                            disabled={resolvingApprovalId === approval.id}
                            onClick={() => void resolveDeviceApproval(approval, 'reject')}
                          >
                            拒绝
                          </button>
                          <button
                            className="primary-action"
                            type="button"
                            disabled={resolvingApprovalId === approval.id}
                            onClick={() => void resolveDeviceApproval(approval, 'approve')}
                          >
                            批准
                          </button>
                        </div>
                      </article>
                    ))}
                  </div>
                </section>
              ) : null}

              {activeDialog === 'devices' ? (
                <section className="stacked-form" aria-label="登录设备">
                  {isDevicesLoading ? <p className="empty-note">正在读取设备列表。</p> : null}
                  <div className="account-device-list">
                    {devices.map((device) => (
                      <article className="account-device-item" key={device.id}>
                        <div>
                          <strong>{device.label ?? formatDeviceSystem(device.system)}</strong>
                          <span>
                            {formatDeviceSystem(device.system)} ·{' '}
                            {device.revokedAt
                              ? '已下线'
                              : `${device.activeSessionCount} 个活动会话`}
                          </span>
                          <span>
                            最近登录：IP {device.lastLoginIp ?? '未知'} · 属地：
                            {formatIpRegion(device.lastLoginIpRegion)}
                          </span>
                          <span>
                            最近更新：{new Date(device.updatedAt).toLocaleString('zh-CN')}
                          </span>
                        </div>
                        {device.revokedAt ? (
                          <button
                            className="danger-action"
                            type="button"
                            disabled={deletingDeviceId === device.id}
                            onClick={() => void deleteDevice(device)}
                          >
                            {deletingDeviceId === device.id ? '删除中' : '删除'}
                          </button>
                        ) : (
                          <button
                            className="secondary-action"
                            type="button"
                            disabled={revokingDeviceId === device.id}
                            onClick={() => void revokeDevice(device)}
                          >
                            {revokingDeviceId === device.id ? '下线中' : '下线'}
                          </button>
                        )}
                      </article>
                    ))}
                  </div>
                </section>
              ) : null}

              {activeDialog === 'review' ? (
                <form className="stacked-form" onSubmit={resubmitReviewInfo} noValidate>
                  <label>
                    <span>审核信息</span>
                    <textarea
                      name="reviewInfo"
                      rows={5}
                      maxLength={2000}
                      defaultValue={session.reviewInfo ?? ''}
                      required
                    />
                  </label>
                  <div className="form-actions">
                    <button
                      className="primary-action"
                      type="submit"
                      disabled={isResubmittingReview}
                    >
                      {isResubmittingReview ? '提交中' : '提交'}
                    </button>
                  </div>
                </form>
              ) : null}

              {activeDialog === 'delete' ? (
                <form className="stacked-form danger-zone" onSubmit={deleteAccount} noValidate>
                  <p>注销后当前账号将被删除，已有关联记录会按系统规则保留或脱敏用于审计。</p>
                  {session.hasPassword === false ? (
                    <label>
                      <span>输入当前用户名确认（{session.username}）</span>
                      <input type="text" name="confirmUsername" autoComplete="off" required />
                    </label>
                  ) : (
                    <label>
                      <span>当前密码</span>
                      <input
                        type="password"
                        name="password"
                        autoComplete="current-password"
                        required
                      />
                    </label>
                  )}
                  <div className="form-actions">
                    <button className="danger-action" type="submit" disabled={isDeleting}>
                      <span className="material-symbols-rounded" aria-hidden="true">
                        delete
                      </span>
                      <span>{isDeleting ? '注销中' : '注销账户'}</span>
                    </button>
                  </div>
                </form>
              ) : null}
            </div>
          </div>
        </DialogPortal>
      ) : null}
    </section>
  );
}

function getAccountDialogTitle(dialog: AccountDialog): string {
  const labels: Record<AccountDialog, string> = {
    avatar: '头像',
    preferences: '提醒偏好',
    password: '密码',
    pin: 'PIN',
    server: '服务器账号',
    qqConnect: 'QQ 登录',
    qqLinks: 'QQ 绑定',
    deviceApprovals: '新设备确认',
    devices: '登录设备',
    review: '审核信息',
    delete: '注销账户',
  };

  return labels[dialog];
}

function formatDeviceSystem(system: AccountDevice['system']): string {
  const labels: Record<AccountDevice['system'], string> = {
    android: 'Android',
    ios: 'iOS',
    windows: 'Windows',
    macos: 'macOS',
    linux: 'Linux',
    other: '其他系统',
  };

  return labels[system];
}

function formatAccountDate(value: string | null): string {
  if (!value) {
    return '未知';
  }

  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? '未知' : date.toLocaleString('zh-CN');
}

function formatIpRegion(region: IpRegionLike | null): string {
  if (!region) {
    return '未知';
  }

  const parts = [region.country, region.provinceOrState, region.city, region.address]
    .map((part) => part?.trim())
    .filter((part): part is string => Boolean(part));

  return parts.length > 0 ? Array.from(new Set(parts)).join(' / ') : '未知';
}

function formatUserRole(role: NonNullable<SessionResponse['user']>['role']): string {
  const labels: Record<NonNullable<SessionResponse['user']>['role'], string> = {
    user: '普通账户',
    admin: '管理员',
    super_admin: '超级管理员',
  };

  return labels[role];
}

function formatProviderAccountStatus(
  account: NonNullable<ProviderSessionResponse['providerAccount']>,
): string {
  const accountStatus = formatShortStatus(account.status);
  const providerStatus = formatShortStatus(account.providerStatus);

  return account.status === account.providerStatus
    ? accountStatus
    : `账号 ${accountStatus} / 发卡方 ${providerStatus}`;
}

function formatShortStatus(status: string): string {
  const labels: Record<string, string> = {
    Active: '可用',
    PendingReview: '待审核',
    Rejected: '已驳回',
    Suspended: '已停用',
    Archived: '已归档',
  };

  return labels[status] ?? status;
}

function formatInactiveAccountMessage(status: string): string {
  const labels: Record<string, string> = {
    PendingReview: '账户注册申请正在等待管理员审核，通过后才能使用卡包和账户安全设置。',
    Rejected: '账户注册申请未通过，请根据管理员反馈补充信息后重新提交。',
    WaitingServerVerification: '账户正在等待服务器账号验证，请回到注册流程完成验证。',
    CodeRotated: '服务器验证码已更新，请使用最新验证码完成验证。',
    Verified: '服务器账号已验证，账户正在完成激活，请稍后刷新。',
    Approved: '账户已通过审核，正在完成激活，请稍后刷新。',
    Suspended:
      '账户已被管理员封禁，暂不能使用卡包、设备设置和敏感操作。你仍可以退出登录或注销账户。',
    Deleted: '账户已被删除，暂不能继续使用。你可以退出登录或联系管理员确认处理结果。',
    Draft: '账户注册信息尚未提交完成。',
    Failed: '账户注册流程失败，请重新提交注册申请或联系管理员。',
  };

  return labels[status] ?? `账户当前状态为 ${status}，暂不能使用卡包和账户安全设置。`;
}
