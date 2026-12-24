/** True when Shopify rejected an order query because of `paymentGatewayNames`, not because of anything else in it. */
export const paymentGatewaysRejected = (message: string): boolean =>
  /Access denied for paymentGatewayNames field|Field 'paymentGatewayNames' doesn't exist/i.test(message);

/** The same query without the payment gateways, so orders still import when Shopify rejects the field. Their gateway stays Unknown. */
export const withoutOrderPaymentGateways = (query: string): string => query.replace(/\n\s*paymentGatewayNames(?=\n)/g, '');
