import { describe, expect, it } from 'vitest';

import { bostaWebhookSchema, bostaConnectSchema } from '../../../src/modules/bosta/bosta.schema.js';
import { bostaKind, mapBostaState } from '../../../src/modules/bosta/bosta.status.js';

describe('bostaKind', () => {
  it('maps the documented types and leaves anything else unknown', () => {
    expect(bostaKind('SEND')).toBe('FORWARD');
    expect(bostaKind('fxf_send')).toBe('FORWARD');
    expect(bostaKind('EXCHANGE')).toBe('EXCHANGE');
    expect(bostaKind('CUSTOMER_RETURN_PICKUP')).toBe('CUSTOMER_RETURN');
    expect(bostaKind('RTO')).toBe('RETURN_TO_SENDER');
    expect(bostaKind('SIGN_AND_RETURN')).toBe('UNKNOWN');
    expect(bostaKind(undefined)).toBe('UNKNOWN');
  });
});

describe('mapBostaState', () => {
  it('reads state 41 by type: out for delivery, or a return on its way', () => {
    expect(mapBostaState('SEND', 41)).toMatchObject({ status: 'OUT_FOR_DELIVERY', mapped: true });
    expect(mapBostaState('RTO', 41)).toMatchObject({ status: 'RETURN_IN_PROGRESS', mapped: true });
  });

  it('only a forward shipment can be delivered; a return completes as returned', () => {
    expect(mapBostaState('SEND', 45).status).toBe('DELIVERED');
    expect(mapBostaState('RTO', 45)).toMatchObject({ status: 'UNKNOWN', mapped: false });
    expect(mapBostaState('RTO', 46).status).toBe('RETURNED');
    expect(mapBostaState('SEND', 46)).toMatchObject({ status: 'UNKNOWN', mapped: false });
  });

  it('keeps the current status for the archive marker', () => {
    expect(mapBostaState('SEND', 104)).toEqual({ kind: 'FORWARD', status: null, mapped: true });
  });

  it('never guesses: an unknown state or type stays unknown (SHP-10)', () => {
    expect(mapBostaState('SEND', 999)).toMatchObject({ status: 'UNKNOWN', mapped: false });
    expect(mapBostaState('SIGN_AND_RETURN', 45)).toMatchObject({ status: 'UNKNOWN', mapped: false });
    expect(mapBostaState(undefined, 45)).toMatchObject({ status: 'UNKNOWN', mapped: false });
  });

  it.each([47, 100, 101, 102, 105])('treats exception state %i as an exception', (state) => {
    expect(mapBostaState('SEND', state).status).toBe('EXCEPTION');
  });
});

describe('bostaWebhookSchema', () => {
  it('accepts the documented examples, with a numeric tracking number', () => {
    const parsed = bostaWebhookSchema.parse({
      _id: '15LmfpKYp0YILntA3jbyd',
      trackingNumber: 48089608,
      state: 24,
      type: 'SEND',
      timeStamp: 1689252908261,
      deliveryPromiseDate: '13-07-2023',
      numberOfAttempts: 0,
    });
    expect(parsed.trackingNumber).toBe('48089608');
  });

  it('rejects a body with no shipment id, state or timestamp', () => {
    expect(bostaWebhookSchema.safeParse({ state: 45, timeStamp: 1 }).success).toBe(false);
    expect(bostaWebhookSchema.safeParse({ _id: 'a', timeStamp: 1 }).success).toBe(false);
    expect(bostaWebhookSchema.safeParse({ _id: 'a', state: 45 }).success).toBe(false);
  });
});

describe('bostaConnectSchema', () => {
  it('trims the key and refuses spaces, control characters and very short values', () => {
    expect(bostaConnectSchema.parse({ apiKey: '  abcdefgh12345  ' }).apiKey).toBe('abcdefgh12345');
    expect(bostaConnectSchema.safeParse({ apiKey: 'short' }).success).toBe(false);
    expect(bostaConnectSchema.safeParse({ apiKey: 'has space inside' }).success).toBe(false);
    expect(bostaConnectSchema.safeParse({ apiKey: 'abcdefgh\n12345' }).success).toBe(false);
  });
});
