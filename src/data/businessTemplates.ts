import type { BusinessType, CurrencyCode, ReportingPeriod } from '../types/finance.ts';

export interface BusinessTypeTemplate {
  id: BusinessType;
  label: string;
  shortLabel: string;
  description: string;
  incomeCategories: string[];
  expenseCategories: string[];
  defaultLowCashThreshold: number;
  defaultPaymentTermsDays: number;
}

export const BUSINESS_TYPE_TEMPLATES: Record<BusinessType, BusinessTypeTemplate> = {
  wholesale_distribution: {
    id: 'wholesale_distribution',
    label: 'Wholesale & Distribution',
    shortLabel: 'Wholesale & Distribution',
    description: 'Bulk FMCG, beverage, building materials, and trade distribution businesses.',
    incomeCategories: [
      'Wholesale Goods Sales',
      'Distributor Rebates & Incentives',
      'Credit Invoice Settlement',
      'Bulk Order Deposits',
      'Other Operating Income',
    ],
    expenseCategories: [
      'Inventory & Stock Purchase',
      'Haulage & Transport',
      'Power, Diesel & Utilities',
      'Warehouse & Shop Rent',
      'Staff Salaries & Loaders',
      'Bank & POS Charges',
      'Vehicle & Equipment Maintenance',
      'Tax & Regulatory Levies',
      'Sales Commissions & Marketing',
    ],
    defaultLowCashThreshold: 2000000,
    defaultPaymentTermsDays: 14,
  },
  retail_store: {
    id: 'retail_store',
    label: 'Retail & Supermarket',
    shortLabel: 'Retail',
    description: 'Supermarkets, pharmacies, fashion outlets, electronics, and multi-branch stores.',
    incomeCategories: [
      'POS & Counter Sales',
      'Online & Transfer Orders',
      'Corporate Supply Sales',
      'Gift & Loyalty Sales',
      'Other Retail Income',
    ],
    expenseCategories: [
      'Merchandise Restocking',
      'Shop Rent & Service Charge',
      'Power, Diesel & Solar',
      'Store Staff Payroll',
      'POS & Bank Settlement Fees',
      'Packaging & Delivery',
      'Marketing & Promotions',
      'Tax & Municipal Permits',
    ],
    defaultLowCashThreshold: 800000,
    defaultPaymentTermsDays: 7,
  },
  professional_services: {
    id: 'professional_services',
    label: 'Professional & B2B Services',
    shortLabel: 'Services',
    description: 'Consulting firms, agencies, engineering contractors, clinics, and tech studios.',
    incomeCategories: [
      'Client Retainer Fees',
      'Project Milestone Billing',
      'Advisory & Service Revenue',
      'Reimbursed Expenses',
    ],
    expenseCategories: [
      'Staff Salaries & Contractors',
      'Office Rent & Co-working',
      'Software, Cloud & Telecoms',
      'Power & Internet',
      'Client Travel & Dispatch',
      'Business Development',
      'Tax, WHT & Statutory Remittances',
      'Bank Charges',
    ],
    defaultLowCashThreshold: 1200000,
    defaultPaymentTermsDays: 30,
  },
  hospitality_food: {
    id: 'hospitality_food',
    label: 'Hospitality & Food Service',
    shortLabel: 'Hospitality',
    description: 'Restaurants, hotels, catering outfits, bakeries, and quick-service kitchens.',
    incomeCategories: [
      'Dine-in & Counter Sales',
      'Event & Corporate Catering',
      'Delivery & Takeaway Orders',
      'Room & Venue Bookings',
    ],
    expenseCategories: [
      'Kitchen Ingredients & Beverages',
      'Cooking Gas, Diesel & Power',
      'Kitchen & Service Payroll',
      'Premises Lease & Facility',
      'Packaging & Rider Dispatch',
      'Equipment Repairs',
      'Bank & POS Charges',
      'Licensing & Sanitation Levies',
    ],
    defaultLowCashThreshold: 750000,
    defaultPaymentTermsDays: 7,
  },
  logistics_transport: {
    id: 'logistics_transport',
    label: 'Logistics & Fleet Operations',
    shortLabel: 'Logistics',
    description: 'Interstate haulage, last-mile dispatch riders, cold-chain, and courier fleets.',
    incomeCategories: [
      'Interstate Freight Contracts',
      'Last-Mile Delivery Fees',
      'Dedicated Fleet Retainers',
      'Warehousing & Handling Fees',
    ],
    expenseCategories: [
      'Diesel & Fuel',
      'Fleet Repairs & Tyres',
      'Driver Wages & Trip Allowances',
      'Park, Toll & Road Levies',
      'Insurance & Vehicle Licensing',
      'Depot Rent & Utilities',
      'Bank Charges',
    ],
    defaultLowCashThreshold: 1500000,
    defaultPaymentTermsDays: 21,
  },
  agro_manufacturing: {
    id: 'agro_manufacturing',
    label: 'Agro-Processing & Light Manufacturing',
    shortLabel: 'Manufacturing',
    description: 'Food processing, packaging plants, milling, and local production SMEs.',
    incomeCategories: [
      'Finished Goods Sales',
      'Distributor Bulk Contracts',
      'By-product Sales',
      'Export / Regional Trade Receipts',
    ],
    expenseCategories: [
      'Raw Materials & Inputs',
      'Packaging Materials',
      'Factory Diesel & Power',
      'Factory Labour & Supervisors',
      'Outbound Haulage',
      'Machinery Maintenance',
      'Factory Rent',
      'Regulatory & NAFDAC/SON Fees',
    ],
    defaultLowCashThreshold: 2500000,
    defaultPaymentTermsDays: 21,
  },
};

export const CURRENCY_OPTIONS: Array<{ code: CurrencyCode; label: string; symbol: string }> = [
  { code: 'NGN', label: 'Nigerian Naira (NGN)', symbol: '₦' },
  { code: 'USD', label: 'US Dollar (USD)', symbol: '$' },
  { code: 'GBP', label: 'British Pound (GBP)', symbol: '£' },
  { code: 'EUR', label: 'Euro (EUR)', symbol: '€' },
];

export const REPORTING_PERIOD_OPTIONS: Array<{ value: ReportingPeriod; label: string }> = [
  { value: '30d', label: 'Last 30 Days' },
  { value: 'this_month', label: 'This Month' },
  { value: 'last_month', label: 'Last Month' },
  { value: '90d', label: 'Last 90 Days' },
  { value: 'ytd', label: 'Year to Date' },
  { value: 'all', label: 'All Recorded Dates' },
];

export function getAllCategoriesForBusinessType(businessType: BusinessType): {
  income: string[];
  expense: string[];
  all: string[];
} {
  const tpl = BUSINESS_TYPE_TEMPLATES[businessType] ?? BUSINESS_TYPE_TEMPLATES.wholesale_distribution;
  return {
    income: tpl.incomeCategories,
    expense: tpl.expenseCategories,
    all: [...tpl.incomeCategories, ...tpl.expenseCategories],
  };
}
