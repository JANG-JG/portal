'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const { DEFAULT_SERVICES, DEFAULT_RULES } = require('../services/notification/schema.service');

test('DEFAULT_RULES has unique non-empty event_type entries mapped to valid DEFAULT_SERVICES', () => {
    const serviceKeys = new Set(DEFAULT_SERVICES.map((s) => s.service_key));
    const seen = new Set();

    for (const rule of DEFAULT_RULES) {
        assert.ok(rule.event_type && typeof rule.event_type === 'string', 'event_type must be non-empty');
        assert.equal(seen.has(rule.event_type), false, `duplicate event_type: ${rule.event_type}`);
        seen.add(rule.event_type);
        assert.equal(serviceKeys.has(rule.service_key), true, `unknown service_key: ${rule.service_key}`);
        assert.doesNotThrow(() => JSON.parse(rule.default_channels));
    }
});

test('DEFAULT_RULES includes all core notification events', () => {
    const keys = new Set(DEFAULT_RULES.map((r) => r.event_type));
    const required = [
        'health.med_refill_low',
        'album.reaction',
        'study.weekly_digest',
        'asset.market_open',
        'asset.market_close'
    ];
    for (const key of required) {
        assert.equal(keys.has(key), true, `missing required event_type: ${key}`);
    }
});
