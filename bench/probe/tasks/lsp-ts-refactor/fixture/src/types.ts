export interface LineItem {
  sku: string;
  qty: number;
  unitPrice: number;
  currency: string;
}

export interface Order {
  id: string;
  customerEmail: string;
  items: LineItem[];
  status: string;
  discountPct?: number;
}
