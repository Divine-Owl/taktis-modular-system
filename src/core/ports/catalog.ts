import type { PortResult } from './result';

export interface CatalogProduct {
  productId: string;
  sku: string;
  name: string;
  unit: string;
  priceIdr: number;
  hppIdr: number;
  active: boolean;
}

export interface CatalogPort {
  get(productId: string): Promise<PortResult<CatalogProduct>>;
  getBySku(sku: string): Promise<PortResult<CatalogProduct>>;
  listBySkus(skus: string[]): Promise<PortResult<CatalogProduct[]>>;
}
