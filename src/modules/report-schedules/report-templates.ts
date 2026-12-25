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
}

export const REPORT_TEMPLATES: readonly ReportTemplate[] = [
  {
    key: 'DAILY_BRIEF',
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
    key: 'WEEKLY_REFUSAL_WATCH',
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
  {
    key: 'MONTHLY_PROFIT_AND_LOSS',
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
];

export const findReportTemplate = (key: string) => REPORT_TEMPLATES.find((t) => t.key === key) ?? null;
