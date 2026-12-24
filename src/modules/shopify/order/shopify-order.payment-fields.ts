/** The query without the payment gateways, so orders still import when Shopify rejects the field. Their gateway stays Unknown. */
export const withoutOrderPaymentGateways = (query: string): string => query.replace(/\n\s*paymentGatewayNames(?=\n)/g, '');
