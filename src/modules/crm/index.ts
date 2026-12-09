import { TaktisModule } from '@/core/modules/types';

export const crmModule: TaktisModule = {
  id: 'crm',
  name: '06 CRM & Database',
  version: '1.0.0',
  navItems: [
    { label: 'Customers (CRM)', href: '/crm', icon: 'users' },
  ],
  register: () => {},
};
