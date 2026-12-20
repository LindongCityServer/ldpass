import { brandAssets } from '@ldpass/ui';
import { ThemeSettings } from '../../theme-provider';
import { TopbarMaterialLayers } from '../../topbar-material-layers';
import { LdbuildMcpPanel } from './ldbuild-mcp-panel';

export default function AccountMcpPage() {
  return (
    <main className="wallet-shell account-shell">
      <header className="topbar">
        <TopbarMaterialLayers />
        <a className="brand auth-brand" href="/" aria-label="返回钱包">
          <img src={brandAssets.colorLogo} alt="" width={36} height={36} />
          <span>临东通</span>
        </a>
        <nav className="topbar-actions" aria-label="账户页面操作">
          <a className="icon-button" href="/account" aria-label="返回账户" title="返回账户">
            <span className="material-symbols-rounded" aria-hidden="true">
              arrow_back
            </span>
          </a>
          <ThemeSettings />
        </nav>
      </header>

      <LdbuildMcpPanel />
    </main>
  );
}
