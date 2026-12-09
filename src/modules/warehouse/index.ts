import { TaktisModule } from '@/core/modules/types';
import { registerPartyMergePort } from '@/core/parties/merge-registry';
import { warehousePartyMergePort } from './ports/party-merge';

export const warehouseModule: TaktisModule = {
  id: 'warehouse',
  name: '01 Warehouse & Stock',
  version: '0.1.0',
  navItems: [{ label: 'Gudang', href: '/warehouse', icon: 'boxes' }],
  register: () => {
    registerPartyMergePort('warehouse', warehousePartyMergePort);
  },
};
