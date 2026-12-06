/**
 * analytics.test.js — GTM dataLayer analytics target for asset lifecycle events.
 *
 * Verifies:
 *   1. `asset_added`, `asset_modified`, and `asset_removed` push onto `window.dataLayer`
 *      with only the event name and `instrument` type (never names, balances, or dates).
 *   2. Missing/headless `window` and unavailable/throwing `dataLayer` fail safely.
 *   3. `js/finplan-app.js` wires all three trackers on the expected UI handlers.
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
    AnalyticsEvent,
    trackEvent,
    trackAssetAdded,
    trackAssetModified,
    trackAssetRemoved,
} from '../../js/analytics.js';

const HERE = dirname(fileURLToPath(import.meta.url));

describe('analytics (GTM dataLayer target)', () => {
    const originalWindow = globalThis.window;

    beforeEach(() => {
        globalThis.window = { dataLayer: [] };
    });

    afterEach(() => {
        if (originalWindow === undefined) delete globalThis.window;
        else globalThis.window = originalWindow;
    });

    it('pushes asset_added, asset_modified, and asset_removed with instrument only', () => {
        const sensitiveAsset = {
            id: 'asset-123',
            instrument: '401K',
            displayName: 'Jane Secret 401(k)',
            startCurrency: { amount: 425000 },
            startBasisCurrency: { amount: 200000 },
            startDateInt: { year: 2026, month: 1 },
            finishDateInt: { year: 2055, month: 12 },
            fundingConfig: { sourceId: 'bank-1' },
            oneTimeEvents: [{ amount: 50000 }],
        };

        expect(trackAssetAdded(sensitiveAsset)).toBe(true);
        expect(trackAssetModified({ ...sensitiveAsset, instrument: 'rothIRA' })).toBe(true);
        expect(trackAssetRemoved({ ...sensitiveAsset, instrument: 'realEstate' })).toBe(true);

        expect(window.dataLayer).toEqual([
            { event: AnalyticsEvent.ASSET_ADDED, instrument: '401K' },
            { event: AnalyticsEvent.ASSET_MODIFIED, instrument: 'rothIRA' },
            { event: AnalyticsEvent.ASSET_REMOVED, instrument: 'realEstate' },
        ]);

        // Privacy check: none of the pushed entries contain names, IDs, dates, or dollar values
        for (const entry of window.dataLayer) {
            expect(Object.keys(entry).sort()).toEqual(['event', 'instrument']);
        }
    });

    it('initializes window.dataLayer when absent and preserves existing GTM entries', () => {
        delete window.dataLayer;
        expect(trackAssetAdded('bank')).toBe(true);
        expect(window.dataLayer).toEqual([{ event: 'asset_added', instrument: 'bank' }]);

        window.dataLayer = [{ 'gtm.start': 12345, event: 'gtm.js' }];
        expect(trackAssetRemoved('mortgage')).toBe(true);
        expect(window.dataLayer).toEqual([
            { 'gtm.start': 12345, event: 'gtm.js' },
            { event: 'asset_removed', instrument: 'mortgage' },
        ]);
    });

    it('omits instrument when missing or empty instead of emitting undefined', () => {
        expect(trackAssetAdded(null)).toBe(true);
        expect(trackAssetModified({ instrument: '' })).toBe(true);
        expect(trackAssetRemoved({})).toBe(true);

        expect(window.dataLayer).toEqual([
            { event: 'asset_added' },
            { event: 'asset_modified' },
            { event: 'asset_removed' },
        ]);
    });

    it('is a safe no-op in headless environments without window', () => {
        delete globalThis.window;
        expect(trackAssetAdded({ instrument: 'bank' })).toBe(false);
        expect(trackAssetModified({ instrument: 'bank' })).toBe(false);
        expect(trackAssetRemoved({ instrument: 'bank' })).toBe(false);
    });

    it('never throws when dataLayer is malformed or push throws', () => {
        window.dataLayer = 'not-an-array';
        expect(trackAssetAdded({ instrument: 'cash' })).toBe(false);

        window.dataLayer = {
            push() {
                throw new Error('blocked');
            },
        };
        expect(trackAssetAdded({ instrument: 'cash' })).toBe(false);
        expect(trackEvent('')).toBe(false);
    });
});

describe('finplan-app asset analytics wiring', () => {
    const appSource = readFileSync(resolve(HERE, '../../js/finplan-app.js'), 'utf8');

    it('imports and invokes all three asset lifecycle trackers', () => {
        expect(appSource).toMatch(/import\s*\{[^}]*trackAssetAdded[^}]*trackAssetModified[^}]*trackAssetRemoved[^}]*\}\s*from\s*['"]\.\/analytics\.js['"]/);
        // Added in both direct asset form create and funded future real-estate create
        expect((appSource.match(/\btrackAssetAdded\(/g) || []).length).toBe(2);
        // Modified in asset form edit
        expect((appSource.match(/\btrackAssetModified\(/g) || []).length).toBe(1);
        // Removed in asset-list remove handler
        expect((appSource.match(/\btrackAssetRemoved\(/g) || []).length).toBe(1);
    });
});
