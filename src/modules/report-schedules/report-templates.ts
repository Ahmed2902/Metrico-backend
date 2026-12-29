/**
 * Ready-made scheduled reports (AHM-294). Each is a preset of report type, frequency, send time and format; "Turn on" makes a
 * normal schedule from it that the merchant can edit like any other. One config, so more can be added here.
 * Report types are the ones the Reports module can make today.
 */
export interface ReportTemplate {
  key: string;
  title: string;
  description: string;
  reportType: string;
  frequency: 'DAILY' | 'WEEKLY' | 'MONTHLY';
  /** 1 Monday .. 7 Sunday, for WEEKLY. */
  weekday: number | null;
  dayOfMonth: number | null;
  /** HH:MM in the store time zone. */
  sendTime: string;
  format: 'EMAIL_PDF' | 'EMAIL_LINK';
  needsCourier: boolean;
  /** Needs a connected ad account. */
  needsAds?: boolean;
  /** The heading it stands under. */
  group: ReportTemplateGroup;
}
export type ReportTemplateGroup = 'BUSINESS' | 'MONEY' | 'ADS' | 'STOCK_AND_PRODUCTS' | 'CUSTOMERS' | 'DELIVERY';

export const REPORT_TEMPLATES: readonly ReportTemplate[] = [
  {
    key: 'DAILY_BRIEF',
    group: 'BUSINESS',
    title: 'Daily brief',
    description: 'Every morning: yesterday against the day before, best sellers and what needs a decision.',
    reportType: 'DAILY_BRIEF',
    frequency: 'DAILY',
    weekday: null,
    dayOfMonth: null,
    sendTime: '04:00',
    format: 'EMAIL_LINK',
    needsCourier: false,
  },
  {
    key: 'WEEKLY_REVIEW',
    group: 'BUSINESS',
    title: 'Weekly review',
    description: 'Every Sunday at 04:00, after the nightly sync: last week (Sunday to Saturday) against the week before, best sellers, products that need a decision and your goals.',
    reportType: 'WEEKLY_REVIEW',
    frequency: 'WEEKLY',
    weekday: 7,
    dayOfMonth: null,
    sendTime: '04:00',
    format: 'EMAIL_LINK',
    needsCourier: false,
  },
  {
    key: 'MONTHLY_REVIEW',
    group: 'BUSINESS',
    title: 'Monthly review',
    description: 'On the 1st: last month against the month before, best sellers, products that need a decision and progress to the monthly goal.',
    reportType: 'MONTHLY_REVIEW',
    frequency: 'MONTHLY',
    weekday: null,
    dayOfMonth: 1,
    sendTime: '04:00',
    format: 'EMAIL_LINK',
    needsCourier: false,
  },
  {
    key: 'MORNING_PROFIT_BRIEF',
    group: 'MONEY',
    title: 'Morning profit brief',
    description: 'Every morning: yesterday’s sales, costs and profit.',
    reportType: 'MONEY_SUMMARY',
    frequency: 'DAILY',
    weekday: null,
    dayOfMonth: null,
    sendTime: '09:00',
    format: 'EMAIL_LINK',
    needsCourier: false,
  },
  {
    key: 'MONTHLY_PROFIT_AND_LOSS',
    group: 'MONEY',
    title: 'Monthly profit and loss',
    description: 'On the 1st: last month from sales down to net profit, against the month before, as a PDF.',
    reportType: 'PROFIT_AND_LOSS',
    frequency: 'MONTHLY',
    weekday: null,
    dayOfMonth: 1,
    sendTime: '09:00',
    format: 'EMAIL_PDF',
    needsCourier: false,
  },
  {
    key: 'MONTH_END_PACK',
    group: 'MONEY',
    title: 'Month-end pack',
    description: 'On the 3rd, for whoever does your books: last month’s profit and loss, every cost and bill behind it, and who owes what, as a PDF.',
    reportType: 'MONTH_END_PACK',
    frequency: 'MONTHLY',
    weekday: null,
    dayOfMonth: 3,
    sendTime: '09:00',
    format: 'EMAIL_PDF',
    needsCourier: false,
  },
  {
    key: 'ADS_REPORT',
    group: 'ADS',
    title: 'Weekly ads report',
    description: 'Every Sunday: what each channel and campaign cost, the sales Metrico could link to it, and which campaigns are below break-even.',
    reportType: 'ADS_REPORT',
    frequency: 'WEEKLY',
    weekday: 7,
    dayOfMonth: null,
    sendTime: '09:00',
    format: 'EMAIL_LINK',
    needsCourier: false,
    needsAds: true,
  },
  {
    key: 'STOCK_REPORT',
    group: 'STOCK_AND_PRODUCTS',
    title: 'Weekly stock and reorder',
    description: 'Every Sunday: what to order, how many and by when, and the money sitting in slow stock.',
    reportType: 'STOCK_REPORT',
    frequency: 'WEEKLY',
    weekday: 7,
    dayOfMonth: null,
    sendTime: '09:00',
    format: 'EMAIL_LINK',
    needsCourier: false,
  },
  {
    key: 'PRODUCT_REPORT',
    group: 'STOCK_AND_PRODUCTS',
    title: 'Weekly product profit',
    description: 'Every Sunday: what each product earned after its cost, and the products to look at.',
    reportType: 'PRODUCT_REPORT',
    frequency: 'WEEKLY',
    weekday: 7,
    dayOfMonth: null,
    sendTime: '09:00',
    format: 'EMAIL_LINK',
    needsCourier: false,
  },
  {
    key: 'CUSTOMER_REPORT',
    group: 'CUSTOMERS',
    title: 'Monthly customers',
    description: 'On the 1st: new and returning customers, what a new one costs in ads, and which first product brings people back.',
    reportType: 'CUSTOMER_REPORT',
    frequency: 'MONTHLY',
    weekday: null,
    dayOfMonth: 1,
    sendTime: '09:00',
    format: 'EMAIL_LINK',
    needsCourier: false,
  },
  {
    key: 'WEEKLY_REFUSAL_WATCH',
    group: 'DELIVERY',
    title: 'Weekly refusal watch',
    description: 'Every Sunday: how the week’s orders ended with the courier, by region and product.',
    reportType: 'DELIVERY_SUMMARY',
    frequency: 'WEEKLY',
    weekday: 7,
    dayOfMonth: null,
    sendTime: '09:00',
    format: 'EMAIL_LINK',
    needsCourier: true,
  },
];

export const findReportTemplate = (key: string) => REPORT_TEMPLATES.find((t) => t.key === key) ?? null;
