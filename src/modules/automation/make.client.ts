import { z } from 'zod';
import { AppError } from '../../errors/app-error.js';

export const makeZoneSchema = z.enum(['eu1', 'eu2', 'us1', 'us2']);
export type MakeZone = z.infer<typeof makeZoneSchema>;
export type JsonObject = Record<string, unknown>;
export const object = (v: unknown): JsonObject =>
  v && typeof v === 'object' && !Array.isArray(v) ? (v as JsonObject) : {};

// Only Make's fixed regional hosts are reachable. Never accept callback/status URLs from a
// remote response, follow redirects, log authorization headers or expose upstream bodies.
export class MakeClient {
  constructor(
    readonly zone: MakeZone,
    private readonly token: string,
    private readonly request: typeof fetch = fetch,
  ) {
    makeZoneSchema.parse(zone);
  }
  async call(path: string, method = 'GET', body?: unknown): Promise<JsonObject> {
    if (
      !/^\/(?:users\/me|teams(?:\/[1-9]\d*)?(?:\?[^#]*)?|connections(?:\/[1-9]\d*)?(?:\?[^#]*)?|scenarios(?:\/[1-9]\d*(?:\/(?:blueprint|interface|run|start|stop))?)?(?:\?[^#]*)?)$/.test(
        path,
      )
    )
      throw new Error('Unsupported Make API path');
    let response: Response;
    try {
      response = await this.request(`https://${this.zone}.make.com/api/v2${path}`, {
        method,
        redirect: 'error',
        signal: AbortSignal.timeout(45_000),
        headers: { Authorization: `Token ${this.token}`, 'Content-Type': 'application/json' },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
    } catch {
      throw new AppError(
        'Make did not return a result. The scenario may still be running; automatic retries are delayed.',
        502,
        'MAKE_RESULT_UNKNOWN',
      );
    }
    if (!response.ok) {
      await response.body?.cancel();
      throw new AppError(
        response.status === 401 || response.status === 403
          ? 'Make rejected access. Check the region, API plan and token scopes, then reconnect.'
          : response.status === 429
            ? 'Make is rate limited or its usage allowance is exhausted. Requests are paused.'
            : 'Make could not complete this action. Inspect the scenario in your Make workspace.',
        response.status === 429 ? 429 : 502,
        response.status === 429 ? 'MAKE_RATE_LIMITED' : 'MAKE_ACCESS_FAILED',
      );
    }
    // Bounded streaming read: a malicious/accidental report cannot exhaust the API process.
    const reader = response.body?.getReader();
    if (!reader) throw new AppError('Make returned an empty result.', 502, 'MAKE_EMPTY_RESULT');
    const chunks: Uint8Array[] = [];
    let bytes = 0;
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        bytes += value.length;
        if (bytes > 8_000_000) {
          await reader.cancel();
          throw new Error('size');
        }
        chunks.push(value);
      }
      return object(JSON.parse(Buffer.concat(chunks).toString('utf8')));
    } catch {
      throw new AppError(
        'Make returned an invalid or oversized result.',
        502,
        'MAKE_INVALID_RESULT',
      );
    }
  }
  async run(id: number, data: JsonObject) {
    const result = await this.call(`/scenarios/${id}/run`, 'POST', { data, responsive: true });
    if (String(result.status) !== '1')
      throw new AppError(
        'Make did not confirm a successful execution. Check its execution history.',
        502,
        'MAKE_EXECUTION_FAILED',
      );
    const outputs = object(result.outputs);
    if (!Object.keys(outputs).length)
      throw new AppError(
        'Make returned no scenario outputs. Check the scenario interface and Return outputs module.',
        502,
        'MAKE_OUTPUTS_MISSING',
      );
    return outputs;
  }
}
