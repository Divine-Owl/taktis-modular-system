import { TaktisModule } from '@/core/modules/types';
import { registerPartyMergePort } from '@/core/parties/merge-registry';
import { crmPartyMergePort } from './merge';

export const crmModule: TaktisModule = {
  id: 'crm',
  name: '06 CRM & Database',
  version: '0.1.0',
  navItems: [{ label: 'Pelanggan', href: '/crm', icon: 'users' }],
  register: () => {
    registerPartyMergePort('crm', crmPartyMergePort);
  },
};
