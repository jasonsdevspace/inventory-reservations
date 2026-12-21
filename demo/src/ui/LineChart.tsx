import { useId, useLayoutEffect, useRef, useState } from 'react';

export interface Series {
    readonly name: string;
    /** A CSS color, from the validated series tokens. */
    readonly color: string;
    readonly values: readonly number[];
}

interface Props {
    readonly title: string;
    readonly unit: string;
    /** The unit as it follows a number above the plot, short so a point's numbers fit one line. */
    readonly suffix: string;
    /** The x positions, evenly spaced, such as shopper counts that double. */
    readonly categories: readonly number[];
    readonly categoryLabel: string;
    /** One x position in words, such as "1 shopper" or "32 shoppers". */
    readonly counted: (category: number) => string;
    readonly series: readonly Series[];
}

const FULL_WIDTH = 360;
const HEIGHT = 200;
const PAD = { top: 12, right: 92, left: 44 };

/*
 * The drawing scales with its column, its words with it. A column narrower than FULL_COLUMN, the
 * least one in styles.css where the screen has the room, would shrink them past reading. So there
 * the drawing itself is narrower, which keeps the words their size and gives the lines less room.
 * LEAST_WIDTH is as narrow as it goes, which still leaves the shopper counts clear of one another.
 * Only a visitor's larger text makes a column that narrow in rem, so the words are drawn larger
 * there, with more room under the lines to hold them.
 */
const FULL_COLUMN = 19;
const LEAST_WIDTH = 240;
const USUAL = { words: 12, bottom: 30 };
const LARGE = { words: 16, bottom: 44 };

/** How wide to draw, in the drawing's own units, for a column as wide as this many rem. */
const drawnWidth = (rem: number): number =>
    Math.min(FULL_WIDTH, Math.max(LEAST_WIDTH, Math.round((rem / FULL_COLUMN) * FULL_WIDTH)));

/** A list as it is said, such as "1, 2 and 4". */
const spoken = (items: readonly string[]): string =>
    items.length < 2
        ? items.join('')
        : `${items.slice(0, -1).join(', ')} and ${items.at(-1) ?? ''}`;

/** A round upper bound and tick step for an axis that starts at zero. */
const niceScale = (max: number): { top: number; step: number } => {
    const raw = Math.max(max, 1) / 4;
    const magnitude = 10 ** Math.floor(Math.log10(raw));
    const step = [1, 2, 2.5, 5, 10].map((m) => m * magnitude).find((s) => s >= raw) ?? raw;
    return { top: Math.ceil(max / step) * step, step };
};

const format = (value: number) =>
    value >= 1000 ? value.toLocaleString('en-US') : String(Math.round(value));

/**
 * One measure against one axis, with the numbers for any point on a line above the plot.
 *
 * Lines end in a direct label as well as appearing in the legend, so no
 * series is identified by color alone.
 *
 * The line of numbers is left out for a screen reader. The points answer only to a pointer, and the
 * drawing's own label says every number on it.
 */
export const LineChart = ({
    title,
    unit,
    suffix,
    categories,
    categoryLabel,
    counted,
    series,
}: Props) => {
    const id = useId();
    const [chosen, setChosen] = useState<number | undefined>(undefined);
    const { top, step } = niceScale(Math.max(...series.flatMap((s) => s.values)));
    const frame = useRef<HTMLElement>(null);
    const [width, setWidth] = useState(FULL_WIDTH);
    // Measured before the first paint, so a narrow screen never sees the wide drawing.
    useLayoutEffect(() => {
        const box = frame.current;
        if (!box) return undefined;
        const measure = () => {
            const rem = parseFloat(getComputedStyle(document.documentElement).fontSize);
            setWidth(drawnWidth(box.clientWidth / rem));
        };
        measure();
        const resized = new ResizeObserver(measure);
        resized.observe(box);
        return () => resized.disconnect();
    }, []);
    const { words, bottom } = width === LEAST_WIDTH ? LARGE : USUAL;
    const plotW = width - PAD.left - PAD.right;
    const plotH = HEIGHT - PAD.top - bottom;
    const x = (i: number) =>
        PAD.left + (categories.length === 1 ? 0 : (i / (categories.length - 1)) * plotW);
    const y = (v: number) => PAD.top + plotH - (v / top) * plotH;
    const ticks = Array.from({ length: Math.round(top / step) + 1 }, (_, i) => i * step);

    return (
        <figure
            className="chart"
            ref={frame}
            aria-labelledby={`${id}-title`}
            onMouseLeave={() => setChosen(undefined)}
        >
            <figcaption id={`${id}-title`}>
                <span className="chart-title">{title}</span>
                <span className="legend">
                    {series.map((s) => (
                        <span key={s.name}>
                            <i style={{ background: s.color }} aria-hidden="true" />
                            {s.name}
                        </span>
                    ))}
                </span>
            </figcaption>
            {/* Every point's numbers are laid out in the one place and only one shows, so the place is
                always tall enough for the longest and the plot never moves. */}
            <div className="chart-numbers" aria-hidden="true">
                <p className={chosen === undefined ? 'shown' : undefined}>
                    Point or tap here, or open &ldquo;Show the numbers&rdquo;
                </p>
                {categories.map((category, i) => (
                    <p key={category} className={chosen === i ? 'shown' : undefined}>
                        <span>{counted(category)}</span>
                        {series.map((s) => (
                            <span key={s.name}>
                                {s.name} <b>{`${format(s.values[i] ?? 0)}${suffix}`}</b>
                            </span>
                        ))}
                    </p>
                ))}
            </div>
            <svg
                viewBox={`0 0 ${width} ${HEIGHT}`}
                fontSize={words}
                role="img"
                aria-label={`${title}, at ${spoken(categories.map(String))} ${categoryLabel.toLowerCase()}. ${series
                    .map((s) => `${s.name}: ${s.values.map(format).join(', ')} ${unit}`)
                    .join('. ')}`}
            >
                {ticks.map((tick) => (
                    <g key={tick}>
                        <line
                            className="grid"
                            x1={PAD.left}
                            x2={PAD.left + plotW}
                            y1={y(tick)}
                            y2={y(tick)}
                        />
                        <text
                            className="axis"
                            x={PAD.left - 6}
                            y={y(tick) + words / 3}
                            textAnchor="end"
                        >
                            {format(tick)}
                        </text>
                    </g>
                ))}
                {categories.map((category, i) => (
                    <text
                        key={category}
                        className="axis"
                        x={x(i)}
                        y={HEIGHT - bottom + words + 4}
                        textAnchor="middle"
                    >
                        {category}
                    </text>
                ))}
                <text className="axis" x={PAD.left + plotW / 2} y={HEIGHT - 2} textAnchor="middle">
                    {categoryLabel}
                </text>

                {chosen !== undefined && (
                    <line
                        className="crosshair"
                        x1={x(chosen)}
                        x2={x(chosen)}
                        y1={PAD.top}
                        y2={PAD.top + plotH}
                    />
                )}

                {series.map((s) => (
                    <g key={s.name}>
                        <polyline
                            fill="none"
                            stroke={s.color}
                            strokeWidth={2}
                            strokeLinejoin="round"
                            strokeLinecap="round"
                            points={s.values.map((v, i) => `${x(i)},${y(v)}`).join(' ')}
                        />
                        {s.values.map((v, i) => (
                            <circle
                                key={i}
                                className="marker"
                                cx={x(i)}
                                cy={y(v)}
                                r={chosen === i ? 5 : 4}
                                fill={s.color}
                            />
                        ))}
                        <text
                            className="end-label"
                            x={x(s.values.length - 1) + 8}
                            y={y(s.values.at(-1) ?? 0) + words / 3}
                        >
                            {s.name}
                        </text>
                    </g>
                ))}

                {categories.map((category, i) => (
                    <rect
                        key={category}
                        className="hit"
                        x={x(i) - plotW / (2 * Math.max(categories.length - 1, 1))}
                        y={PAD.top}
                        width={plotW / Math.max(categories.length - 1, 1)}
                        height={plotH}
                        onMouseEnter={() => setChosen(i)}
                    />
                ))}
            </svg>
        </figure>
    );
};
