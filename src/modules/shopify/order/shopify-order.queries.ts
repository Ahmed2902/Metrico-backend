export const ORDER_HISTORY_BULK_QUERY = `#graphql
  {
    orders(sortKey: CREATED_AT) {
      edges {
        node {
          id
          name
          createdAt
          processedAt
          updatedAt
          cancelledAt
          cancelReason
          sourceName
      cartToken
      customAttributes { key value }
          test
          currencyCode
          presentmentCurrencyCode
          taxesIncluded
          displayFinancialStatus
          displayFulfillmentStatus
          fulfillments { status trackingInfo { number } }
          paymentGatewayNames
          currentSubtotalLineItemsQuantity
          currentSubtotalPriceSet { ...MoneyBagFields }
          currentShippingPriceSet { ...MoneyBagFields }
          currentTotalDiscountsSet { ...MoneyBagFields }
          currentTotalTaxSet { ...MoneyBagFields }
          currentTotalPriceSet { ...MoneyBagFields }
          originalTotalPriceSet { ...MoneyBagFields }
          edited
          purchasingEntity { __typename }
          discountCodes
          customerJourneySummary {
            customerOrderIndex
            daysToConversion
            ready
          }

          refunds {
            id
            createdAt
            processedAt
            updatedAt
            totalRefundedSet { ...MoneyBagFields }
          }

          lineItems {
            edges {
              node {
                id
                sku
                title
                variantTitle
                quantity
                currentQuantity
                refundableQuantity
                requiresShipping
                restockable
                product { id }
                variant { id }
                originalUnitPriceSet { ...MoneyBagFields }
                originalTotalSet { ...MoneyBagFields }
                discountedTotalSet(withCodeDiscounts: true) { ...MoneyBagFields }
                discountedUnitPriceAfterAllDiscountsSet { ...MoneyBagFields }
                totalDiscountSet { ...MoneyBagFields }
                discountAllocations {
                  allocatedAmountSet { ...MoneyBagFields }
                }
                taxLines { title ratePercentage priceSet { shopMoney { amount currencyCode } } channelLiable }
                priceAfterAllDiscountsBeforeTaxesSet { ...MoneyBagFields }
              }
            }
          }

          shippingLines {
            edges {
              node {
                id
                isRemoved
                taxLines { title ratePercentage priceSet { shopMoney { amount currencyCode } } channelLiable }
              }
            }
          }
        }
      }
    }
  }

  fragment MoneyBagFields on MoneyBag {
    shopMoney { amount currencyCode }
    presentmentMoney { amount currencyCode }
  }
`;

export const UPDATED_ORDERS_QUERY = `#graphql
  query UpdatedOrders($first: Int!, $after: String, $query: String!) {
    orders(first: $first, after: $after, query: $query, sortKey: UPDATED_AT) {
      nodes {
        id
        updatedAt
      }
      pageInfo { hasNextPage endCursor }
    }
  }
`;

/** Only the tracking numbers, newest orders first: for orders read before Metrico asked for them, and for a number added without a webhook. */
export const ORDER_TRACKING_QUERY = `#graphql
  query OrderTracking($first: Int!, $after: String, $query: String!) {
    orders(first: $first, after: $after, query: $query, sortKey: CREATED_AT, reverse: true) {
      nodes {
        id
        createdAt
        fulfillments(first: 10) { status trackingInfo(first: 5) { number } }
      }
      pageInfo { hasNextPage endCursor }
    }
  }
`;

export const ORDER_DETAILS_QUERY = `#graphql
  query WebhookOrder($id: ID!, $first: Int!, $after: String) {
    order(id: $id) {
      id
      name
      checkoutToken
      createdAt
      processedAt
      updatedAt
      cancelledAt
      cancelReason
      sourceName
      cartToken
      customAttributes { key value }
      test
      currencyCode
      presentmentCurrencyCode
      taxesIncluded
      displayFinancialStatus
      displayFulfillmentStatus
      fulfillments(first: 10) { status trackingInfo(first: 5) { number } }
      paymentGatewayNames
      currentSubtotalLineItemsQuantity
      currentSubtotalPriceSet { ...MoneyBagFields }
      currentShippingPriceSet { ...MoneyBagFields }
      currentTotalDiscountsSet { ...MoneyBagFields }
      currentTotalTaxSet { ...MoneyBagFields }
      currentTotalPriceSet { ...MoneyBagFields }
          originalTotalPriceSet { ...MoneyBagFields }
          edited
          purchasingEntity { __typename }
      discountCodes
      customerJourneySummary {
        customerOrderIndex
        daysToConversion
        ready
        firstVisit { occurredAt landingPage referrerUrl utmParameters { source medium campaign content term } }
        lastVisit { occurredAt landingPage referrerUrl utmParameters { source medium campaign content term } }
      }
      refunds {
        id
        createdAt
        processedAt
        updatedAt
        totalRefundedSet { ...MoneyBagFields }
      }
      lineItems(first: $first, after: $after) {
        nodes {
          id
          sku
          title
          variantTitle
          quantity
          currentQuantity
          refundableQuantity
          requiresShipping
          restockable
          product { id }
          variant { id }
          originalUnitPriceSet { ...MoneyBagFields }
          originalTotalSet { ...MoneyBagFields }
          discountedTotalSet(withCodeDiscounts: true) { ...MoneyBagFields }
          discountedUnitPriceAfterAllDiscountsSet { ...MoneyBagFields }
          totalDiscountSet { ...MoneyBagFields }
          discountAllocations { allocatedAmountSet { ...MoneyBagFields } }
          taxLines { title ratePercentage priceSet { shopMoney { amount currencyCode } } channelLiable }
          priceAfterAllDiscountsBeforeTaxesSet { ...MoneyBagFields }
        }
        pageInfo { hasNextPage endCursor }
      }
      shippingLines(first: 10) {
        nodes {
          id
          isRemoved
          taxLines { title ratePercentage priceSet { shopMoney { amount currencyCode } } channelLiable }
        }
        pageInfo { hasNextPage }
      }
    }
  }

  fragment MoneyBagFields on MoneyBag {
    shopMoney { amount currencyCode }
    presentmentMoney { amount currencyCode }
  }
`;

// Shopify Bulk Operations cannot place a connection under Order.refunds because
// refunds is a list rather than a connection. Refund headers therefore come
// from the bulk file and this focused query loads their line items afterward.
export const REFUND_DETAILS_QUERY = `#graphql
  query RefundDetails($refundId: ID!, $first: Int!, $after: String) {
    refund(id: $refundId) {
      id
      createdAt
      processedAt
      updatedAt
      totalRefundedSet { ...MoneyBagFields }
      refundLineItems(first: $first, after: $after) {
        nodes {
          id
          quantity
          restocked
          restockType
          lineItem { id }
          location { id }
          priceSet { ...MoneyBagFields }
          subtotalSet { ...MoneyBagFields }
          totalTaxSet { ...MoneyBagFields }
        }
        pageInfo { hasNextPage endCursor }
      }
      refundShippingLines(first: 10) {
        nodes {
          shippingLine { id }
          subtotalAmountSet { ...MoneyBagFields }
          taxAmountSet { ...MoneyBagFields }
        }
        pageInfo { hasNextPage }
      }
    }
  }

  fragment MoneyBagFields on MoneyBag {
    shopMoney { amount currencyCode }
    presentmentMoney { amount currencyCode }
  }
`;

// Refund transactions are the proof that money was (or was not) returned. They paginate on their
// own cursor, separately from refund line items.
export const REFUND_TRANSACTIONS_QUERY = `#graphql
  query RefundTransactions($refundId: ID!, $first: Int!, $after: String) {
    refund(id: $refundId) {
      id
      transactions(first: $first, after: $after) {
        nodes {
          id
          kind
          status
          gateway
          createdAt
          processedAt
          parentTransaction { id }
          amountSet { ...MoneyBagFields }
        }
        pageInfo { hasNextPage endCursor }
      }
    }
  }

  fragment MoneyBagFields on MoneyBag {
    shopMoney { amount currencyCode }
    presentmentMoney { amount currencyCode }
  }
`;
