import { TaktisModule } from '@/core/modules/types';
import { registerPartyMergePort } from '@/core/parties/merge-registry';
import { salesPartyMergePort } from './ports/party-merge';

export const salesModule: TaktisModule = {
  id: 'sales',
  name: '04 Sales & Orders',
  version: '0.1.0',
  navItems: [{ label: 'Penjualan', href: '/sales', icon: 'trending-up' }],
  register: () => {
    registerPartyMergePort('sales', salesPartyMergePort);
  },
};
