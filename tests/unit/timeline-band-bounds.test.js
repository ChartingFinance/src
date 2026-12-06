/**
 * timeline-band-bounds.test.js — Your Timeline phase rectangles enclose the full
 * value curve and area shading, with no overhang past the right edge.
 */

import { describe, it, expect } from 'vitest';
import { FinplanTimeline } from '../../js/components/finplan-timeline.js';
import { LifeEvent } from '../../js/life-event.js';
import { Metric } from '../../js/metric.js';
import { Instrument } from '../../js/instruments/instrument.js';
import { DateInt } from '../../js/utils/date-int.js';

function textOf(part) {
    if (Array.isArray(part)) return part.map(textOf).join('');
    if (part?.strings && part?.values) {
        return part.strings.map((s, i) =>
            s + (i < part.values.length ? textOf(part.values[i]) : '')).join('');
    }
    return part == null || typeof part === 'symbol' ? '' : String(part);
}

function makeTimeline({ startAge, retirementAge, finishAge, firstDateInt, birthYear, months, lifeEvents }) {
    const values = Array.from({ length: months + 1 }, (_, i) => 1_000_000 * (1.004 ** i));
    const portfolio = {
        firstDateInt,
        config: { birthYear },
        modelAssets: [{ instrument: Instrument.BANK, getHistory: () => values }],
        monthlyPriceIndex: null,
    };
    const fields = {
        portfolio,
        metricName: Metric.VALUE,
        selectedIndex: 0,
        dollarMode: 'nominal',
        startAge,
        retirementAge,
        finishAge,
        lifeEvents,
    };
    return Object.create(FinplanTimeline.prototype, Object.fromEntries(
        Object.entries(fields).map(([k, value]) => [k, { value, writable: true }])));
}

describe('<finplan-timeline> phase band bounds', () => {
    it('encloses the full curve through December of finishAge for a single-phase Retire plan', () => {
        // Mirrors screenshot: age 57-87 (birthYear 1969), plan runs Apr 2026 through Dec 2056 (age 87.92)
        const el = makeTimeline({
            startAge: 57,
            retirementAge: 57,
            finishAge: 87,
            firstDateInt: DateInt.from(2026, 4),
            birthYear: 1969,
            months: 368, // Apr 2026 + 368 months = Dec 2056 (age 87 + 11/12)
            lifeEvents: [
                { type: LifeEvent.ACCUMULATE, displayName: 'Accumulate', triggerAge: 57 },
                { type: LifeEvent.RETIRE, displayName: 'Retire', triggerAge: 57 },
            ],
        });

        const series = el._buildSeries();
        const spans = el._phaseSpans;
        expect(spans).toHaveLength(1);

        const { x0, x1 } = el._phaseBandBounds(spans[0], spans, series);
        const curveStartX = el._ageToX(el._ageAtIndex(0));
        const curveEndX = el._ageToX(el._ageAtIndex(series.lastIdx));

        expect(x0).toBeLessThanOrEqual(curveStartX + 1e-6);
        expect(x1).toBeGreaterThanOrEqual(curveEndX - 1e-6);
        // Right edge matches the plotted curve end rather than stopping a year early at finishAge 87.0
        expect(x1).toBeCloseTo(curveEndX, 3);
        expect(x1).toBeGreaterThan(el._ageToX(87) + 15);
    });

    it('encloses both ends when a two-phase plan starts before startAge and runs through December of finishAge', () => {
        const el = makeTimeline({
            startAge: 45,
            retirementAge: 62,
            finishAge: 90,
            firstDateInt: DateInt.from(2025, 6), // earlier than 2026 (age 45)
            birthYear: 1981,
            months: 558, // Jun 2025 + 558 months = Dec 2071 (age 90 + 11/12)
            lifeEvents: [
                { type: LifeEvent.ACCUMULATE, displayName: 'Accumulate', triggerAge: 45 },
                { type: LifeEvent.RETIRE, displayName: 'Retire', triggerAge: 62 },
            ],
        });

        const series = el._buildSeries();
        const spans = el._phaseSpans;
        expect(spans).toHaveLength(2);

        const acc = el._phaseBandBounds(spans[0], spans, series);
        const ret = el._phaseBandBounds(spans[1], spans, series);
        const curveStartX = el._ageToX(el._ageAtIndex(0));
        const curveEndX = el._ageToX(el._ageAtIndex(series.lastIdx));

        expect(acc.x0).toBeLessThanOrEqual(curveStartX + 1e-6);
        expect(acc.x1).toBeCloseTo(ret.x0, 6);
        expect(ret.x1).toBeCloseTo(curveEndX, 3);
    });

    it('clips each phase area fill to its matching rounded phase rectangle', () => {
        const el = makeTimeline({
            startAge: 57,
            retirementAge: 57,
            finishAge: 87,
            firstDateInt: DateInt.from(2026, 4),
            birthYear: 1969,
            months: 368,
            lifeEvents: [
                { type: LifeEvent.RETIRE, displayName: 'Retire', triggerAge: 57 },
            ],
        });

        const series = el._buildSeries();
        const spans = el._phaseSpans;
        const Y = (v) => 180 - ((v - series.min) / (series.max - series.min)) * 138;

        const svgText = textOf(el._svgAreasAndCurve(spans, series, Y));
        expect(svgText).toContain('<clipPath id=finplan-band-clip-0>');
        expect(svgText).toContain('clip-path="url(#finplan-band-clip-0)"');
    });
});
