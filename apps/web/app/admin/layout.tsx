import { AdminLayoutClient } from './admin-layout-client';

export const dynamic = 'force-dynamic';

export default function AdminLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return <AdminLayoutClient>{children}</AdminLayoutClient>;
}
