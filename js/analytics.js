/**
 * analytics.js
 *
 * Thin Google Tag Manager (`window.dataLayer`) analytics target for UI events.
 *
 * Keeps event emission decoupled from UI orchestration, stays strictly on the
 * browser side of the engine/UI boundary, and enforces a privacy-by-construction
 * payload: asset events carry only the event name and instrument type — never
 * asset display names, dollar balances, dates, or other financial details.
 */

export const AnalyticsEvent = Object.freeze({
    ASSET_ADDED: 'asset_added',
    ASSET_MODIFIED: 'asset_modified',
    ASSET_REMOVED: 'asset_removed',
});

/**
 * Push a structured event onto Google Tag Manager's `window.dataLayer`.
 * Safe no-op in headless/Node environments or if `dataLayer` is unavailable.
 *
 * @param {string} event
 * @param {Record<string, unknown>} [params]
 * @returns {boolean} true if the event was pushed, false otherwise
 */
export function trackEvent(event, params = {}) {
    if (!event || typeof window === 'undefined') return false;
    try {
        if (window.dataLayer == null) window.dataLayer = [];
        if (typeof window.dataLayer.push !== 'function') return false;
        window.dataLayer.push({ event, ...params });
        return true;
    } catch {
        return false;
    }
}

/**
 * Build the minimal, non-sensitive payload for an asset lifecycle event.
 * Accepts either a ModelAsset-like object or a bare instrument string.
 *
 * @param {{ instrument?: string } | string | null | undefined} assetOrInstrument
 * @returns {{ instrument?: string }}
 */
function assetPayload(assetOrInstrument) {
    const instrument = typeof assetOrInstrument === 'string'
        ? assetOrInstrument
        : assetOrInstrument?.instrument;
    return typeof instrument === 'string' && instrument.length > 0
        ? { instrument }
        : {};
}

/**
 * Track the addition of a new asset to the plan.
 * @param {{ instrument?: string } | string | null | undefined} asset
 * @returns {boolean}
 */
export function trackAssetAdded(asset) {
    return trackEvent(AnalyticsEvent.ASSET_ADDED, assetPayload(asset));
}

/**
 * Track modification of an existing asset via the asset edit form.
 * @param {{ instrument?: string } | string | null | undefined} asset
 * @returns {boolean}
 */
export function trackAssetModified(asset) {
    return trackEvent(AnalyticsEvent.ASSET_MODIFIED, assetPayload(asset));
}

/**
 * Track removal of an asset from the plan.
 * @param {{ instrument?: string } | string | null | undefined} asset
 * @returns {boolean}
 */
export function trackAssetRemoved(asset) {
    return trackEvent(AnalyticsEvent.ASSET_REMOVED, assetPayload(asset));
}
