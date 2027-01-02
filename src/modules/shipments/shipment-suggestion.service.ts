import { shipmentLinkRepository, type ShipmentLinkRepository } from './shipment-link.repository.js';
import { canSuggestFor, suggestOrders, type Suggestion } from './shipment-suggestion.js';
import { shipmentSuggestionRepository, SUGGESTION_ORDER_LIMIT, SUGGESTION_PARCEL_LIMIT, type ShipmentSuggestionRepository, type SuggestionShipment } from './shipment-suggestion.repository.js';

export type SuggestionChoice = { shipmentId: string; orderId: string };
/** `CHANGED`: the order is no longer suggested for this shipment, so nothing was done. */
export type SuggestionAnswer = SuggestionChoice & { result: 'LINKED' | 'REFUSED' | 'CHANGED' };

export class ShipmentSuggestionService {
  constructor(
    private readonly repository: ShipmentSuggestionRepository = shipmentSuggestionRepository,
    private readonly links: Pick<ShipmentLinkRepository, 'writeLink' | 'refuseOrder'> = shipmentLinkRepository,
  ) {}

  async forShipments(storeId: string, rows: readonly SuggestionShipment[]): Promise<Map<string, Suggestion[]>> {
    const eligible = rows.filter(canSuggestFor);
    if (eligible.length === 0) return new Map();
    const parcels = await this.repository.parcels(storeId, eligible);
    const orders = await this.repository.orders(storeId, parcels);
    if (orders.length === 0) return new Map();
    const rivals = await this.repository.rivals(storeId, parcels);
    const complete = orders.length < SUGGESTION_ORDER_LIMIT && rivals.length < SUGGESTION_PARCEL_LIMIT;
    return suggestOrders(parcels, orders, await this.repository.parcels(storeId, rivals), complete);
  }

  /** Links each shipment to the order a person confirmed, when Metrico still suggests it. Audited as a link by hand, with the reasons. */
  confirm(storeId: string, choices: readonly SuggestionChoice[], actorUserId: string): Promise<SuggestionAnswer[]> {
    return this.answer(storeId, choices, async ({ shipmentId, orderId }, suggestion) => {
      const written = await this.links.writeLink({
        storeId, shipmentId, orderId, expectCurrent: null, method: 'MANUAL', actorUserId,
        reason: 'Confirmed the order Metrico suggested', evidence: { suggestion: suggestion.strength, reasons: suggestion.reasons },
      });
      return written ? 'LINKED' : 'CHANGED';
    });
  }

  /** "Not this order": it is not suggested for the shipment again. The shipment keeps waiting. */
  refuse(storeId: string, choices: readonly SuggestionChoice[], actorUserId: string): Promise<SuggestionAnswer[]> {
    return this.answer(storeId, choices, async ({ shipmentId, orderId }, suggestion) => {
      await this.links.refuseOrder({ storeId, shipmentId, orderId, actorUserId, evidence: { suggestion: suggestion.strength, reasons: suggestion.reasons } });
      return 'REFUSED';
    });
  }

  /** Every choice is checked against what is suggested now, one order for one shipment, so a stale page links nothing wrong. */
  private async answer(storeId: string, choices: readonly SuggestionChoice[], act: (choice: SuggestionChoice, suggestion: Suggestion) => Promise<SuggestionAnswer['result']>) {
    const suggested = await this.forShipments(storeId, await this.repository.findWaiting(storeId, [...new Set(choices.map((c) => c.shipmentId))]));
    const answers: SuggestionAnswer[] = [];
    for (const choice of choices) {
      const suggestion = suggested.get(choice.shipmentId)?.find((s) => s.orderId === choice.orderId);
      answers.push({ ...choice, result: suggestion ? await act(choice, suggestion) : 'CHANGED' });
    }
    return answers;
  }
}

export const shipmentSuggestionService = new ShipmentSuggestionService();
