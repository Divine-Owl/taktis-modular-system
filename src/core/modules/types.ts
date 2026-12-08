export type ModuleId =
  | 'warehouse'
  | 'production'
  | 'sales'
  | 'content'
  | 'crm'
  | 'chatbot';

export interface NavItem {
  label: string;
  href: string;
  icon: string;
  requiredPermission?: string;
}

export interface TaktisModule {
  id: ModuleId;
  name: string;
  version: string;
  navItems: NavItem[];
  register: () => void;
}
