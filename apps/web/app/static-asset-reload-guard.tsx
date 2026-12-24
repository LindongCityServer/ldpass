import { staticAssetRecoveryScript } from './static-asset-recovery';

export function StaticAssetReloadGuard() {
  return <script dangerouslySetInnerHTML={{ __html: staticAssetRecoveryScript }} />;
}
