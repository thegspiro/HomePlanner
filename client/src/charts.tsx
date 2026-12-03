const DAY_MS = 86_400_000;
const WIDTH = 320;
const HEIGHT = 176;
const MIN_PLOT_LEFT = 42;
const PLOT_RIGHT = 12;
const PLOT_TOP = 22;
const PLOT_BOTTOM = 36;
const PLOT_HEIGHT = HEIGHT - PLOT_TOP - PLOT_BOTTOM;
const CHART_TEXT_SIZE = 14;
const AXIS_LABEL_GAP = 6;
const AXIS_EDGE_PADDING = 4;
const AXIS_CHARACTER_WIDTH = CHART_TEXT_SIZE * 0.64;

export type TrendDatum = {
  day: string;
  value: number;
};

export type PairedBarDatum = {
  day: string;
  eaten: number;
  burned?: number;
};

function dayNumber(day: string): number | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return null;
  const value = Date.parse(`${day}T00:00:00.000Z`);
  return Number.isFinite(value) ? Math.floor(value / DAY_MS) : null;
}

function shortDay(day: string): string {
  return new Date(`${day}T12:00:00.000Z`).toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    timeZone: 'UTC',
  });
}

export function trainingNumberText(value: number): string {
  return new Intl.NumberFormat('en-US', { maximumFractionDigits: 1 }).format(value);
}

function coordinate(value: number): string {
  return value.toFixed(2).replace(/\.00$/, '');
}

function chartLayout(axisLabels: readonly string[]) {
  const widestLabel = Math.max(
    0,
    ...axisLabels.map((axisLabel) => Array.from(axisLabel).length * AXIS_CHARACTER_WIDTH),
  );
  const plotLeft = Math.max(
    MIN_PLOT_LEFT,
    Math.ceil(AXIS_EDGE_PADDING + widestLabel + AXIS_LABEL_GAP),
  );

  return {
    axisLabelX: plotLeft - AXIS_LABEL_GAP,
    plotLeft,
    plotWidth: WIDTH - plotLeft - PLOT_RIGHT,
  };
}

function orderedTrend(series: readonly TrendDatum[]) {
  return series
    .map((point) => ({ ...point, ordinal: dayNumber(point.day) }))
    .filter(
      (point): point is TrendDatum & { ordinal: number } =>
        point.ordinal !== null && Number.isFinite(point.value),
    )
    .sort((a, b) => a.ordinal - b.ordinal);
}

export function TrendLine({
  series,
  label,
  formatValue = trainingNumberText,
}: {
  series: readonly TrendDatum[];
  label: string;
  formatValue?: (value: number) => string;
}) {
  const points = orderedTrend(series);
  if (points.length === 0) return null;

  const firstDay = points[0]!.ordinal;
  const lastDay = points[points.length - 1]!.ordinal;
  const daySpan = Math.max(1, lastDay - firstDay);
  const values = points.map(({ value }) => value);
  const minimum = Math.min(...values);
  const maximum = Math.max(...values);
  const valueSpan = maximum - minimum;
  const maximumLabel = formatValue(maximum);
  const minimumLabel = formatValue(minimum);
  const { axisLabelX, plotLeft, plotWidth } = chartLayout([
    maximumLabel,
    minimumLabel,
  ]);
  const xFor = (ordinal: number) =>
    firstDay === lastDay
      ? plotLeft + plotWidth / 2
      : plotLeft + ((ordinal - firstDay) / daySpan) * plotWidth;
  const yFor = (value: number) =>
    valueSpan === 0
      ? PLOT_TOP + PLOT_HEIGHT / 2
      : PLOT_TOP + ((maximum - value) / valueSpan) * PLOT_HEIGHT;

  const segments: (typeof points)[] = [];
  for (const point of points) {
    const current = segments[segments.length - 1];
    const previous = current?.[current.length - 1];
    if (!current || (previous && point.ordinal - previous.ordinal > 1)) {
      segments.push([point]);
    } else {
      current.push(point);
    }
  }

  return (
    <svg
      className="training-chart"
      data-chart="trend-line"
      data-chart-left-gutter={plotLeft}
      viewBox={`0 0 ${WIDTH} ${HEIGHT}`}
      role="img"
      aria-label={label}
      focusable="false"
      fontSize={CHART_TEXT_SIZE}
    >
      <title>{label}</title>
      <line className="training-chart-grid" x1={plotLeft} y1={PLOT_TOP} x2={plotLeft} y2={PLOT_TOP + PLOT_HEIGHT} />
      <line className="training-chart-grid" x1={plotLeft} y1={PLOT_TOP + PLOT_HEIGHT} x2={WIDTH - PLOT_RIGHT} y2={PLOT_TOP + PLOT_HEIGHT} />
      <text className="training-chart-axis" x={axisLabelX} y={PLOT_TOP + 3} textAnchor="end">
        {maximumLabel}
      </text>
      {minimum !== maximum ? <text className="training-chart-axis" x={axisLabelX} y={PLOT_TOP + PLOT_HEIGHT + 3} textAnchor="end">
        {minimumLabel}
      </text> : null}
      <text className="training-chart-axis" x={plotLeft} y={HEIGHT - 10}>
        {shortDay(points[0]!.day)}
      </text>
      {firstDay !== lastDay ? <text className="training-chart-axis" x={WIDTH - PLOT_RIGHT} y={HEIGHT - 10} textAnchor="end">
        {shortDay(points[points.length - 1]!.day)}
      </text> : null}
      {segments.map((segment, index) => (
        <path
          className="training-chart-line"
          data-chart-segment="true"
          key={`${segment[0]!.day}:${index}`}
          d={segment
            .map((point, pointIndex) =>
              `${pointIndex === 0 ? 'M' : 'L'} ${coordinate(xFor(point.ordinal))} ${coordinate(yFor(point.value))}`,
            )
            .join(' ')}
        />
      ))}
      {points.map((point, index) => (
        <circle
          className="training-chart-point"
          data-chart-point="true"
          data-day={point.day}
          key={`${point.day}:${index}`}
          cx={coordinate(xFor(point.ordinal))}
          cy={coordinate(yFor(point.value))}
          r="3.5"
        >
          <title>{`${shortDay(point.day)}: ${formatValue(point.value)}`}</title>
        </circle>
      ))}
    </svg>
  );
}

export function PairedBars({
  series,
  label,
}: {
  series: readonly PairedBarDatum[];
  label: string;
}) {
  const points: Array<PairedBarDatum & { ordinal: number }> = [];
  for (const point of series) {
    const ordinal = dayNumber(point.day);
    if (ordinal === null || !Number.isFinite(point.eaten)) continue;
    points.push({
      day: point.day,
      eaten: point.eaten,
      ...(point.burned !== undefined && Number.isFinite(point.burned)
        ? { burned: point.burned }
        : {}),
      ordinal,
    });
  }
  points.sort((a, b) => a.ordinal - b.ordinal);
  if (points.length === 0) return null;

  const firstDay = points[0]!.ordinal;
  const lastDay = points[points.length - 1]!.ordinal;
  const slots = Math.max(1, lastDay - firstDay + 1);
  const maximum = Math.max(
    1,
    ...points.flatMap(({ eaten, burned }) =>
      burned === undefined ? [eaten] : [eaten, burned],
    ),
  );
  const maximumLabel = trainingNumberText(maximum);
  const minimumLabel = '0';
  const { axisLabelX, plotLeft, plotWidth } = chartLayout([
    maximumLabel,
    minimumLabel,
  ]);
  const slotWidth = plotWidth / slots;
  const barWidth = Math.max(2, Math.min(14, slotWidth * 0.3));
  const xFor = (ordinal: number) =>
    plotLeft + (ordinal - firstDay + 0.5) * slotWidth;
  const heightFor = (value: number) => (Math.max(0, value) / maximum) * PLOT_HEIGHT;
  const latestComplete = [...points].reverse().find(({ burned }) => burned !== undefined);
  const latestDifference = latestComplete?.burned === undefined
    ? null
    : latestComplete.burned - latestComplete.eaten;

  return (
    <svg
      className="training-chart training-bars"
      data-chart="paired-bars"
      data-chart-left-gutter={plotLeft}
      viewBox={`0 0 ${WIDTH} ${HEIGHT}`}
      role="img"
      aria-label={label}
      focusable="false"
      fontSize={CHART_TEXT_SIZE}
    >
      <title>{label}</title>
      <text className="training-chart-legend training-chart-legend-eaten" x={plotLeft} y="12">Eaten</text>
      <text className="training-chart-legend training-chart-legend-burned" x={plotLeft + 50} y="12">Burned</text>
      <line className="training-chart-grid" x1={plotLeft} y1={PLOT_TOP} x2={plotLeft} y2={PLOT_TOP + PLOT_HEIGHT} />
      <line className="training-chart-grid" x1={plotLeft} y1={PLOT_TOP + PLOT_HEIGHT} x2={WIDTH - PLOT_RIGHT} y2={PLOT_TOP + PLOT_HEIGHT} />
      <text className="training-chart-axis" x={axisLabelX} y={PLOT_TOP + 3} textAnchor="end">
        {maximumLabel}
      </text>
      <text className="training-chart-axis" x={axisLabelX} y={PLOT_TOP + PLOT_HEIGHT + 3} textAnchor="end">{minimumLabel}</text>
      <text className="training-chart-axis" x={plotLeft} y={HEIGHT - 10}>
        {shortDay(points[0]!.day)}
      </text>
      <text className="training-chart-axis" x={WIDTH - PLOT_RIGHT} y={HEIGHT - 10} textAnchor="end">
        {shortDay(points[points.length - 1]!.day)}
      </text>
      {points.map((point, index) => {
        const center = xFor(point.ordinal);
        const eatenHeight = heightFor(point.eaten);
        const burnedHeight = point.burned === undefined ? null : heightFor(point.burned);
        const difference = point.burned === undefined ? null : point.burned - point.eaten;
        const pointTitle = point.burned === undefined
          ? `${shortDay(point.day)}: ${trainingNumberText(point.eaten)} eaten, no burn data`
          : `${shortDay(point.day)}: ${trainingNumberText(point.eaten)} eaten, ${trainingNumberText(point.burned)} burned, ${trainingNumberText(Math.abs(difference!))} ${difference! >= 0 ? 'deficit' : 'above burn'}`;
        return (
          <g data-chart-pair="true" data-day={point.day} key={`${point.day}:${index}`}>
            <title>{pointTitle}</title>
            <rect
              className="training-chart-bar training-chart-bar-eaten"
              data-chart-bar="eaten"
              x={coordinate(center - barWidth - 1)}
              y={coordinate(PLOT_TOP + PLOT_HEIGHT - eatenHeight)}
              width={coordinate(barWidth)}
              height={coordinate(eatenHeight)}
              rx="1.5"
            />
            {burnedHeight === null ? null : (
              <rect
                className="training-chart-bar training-chart-bar-burned"
                data-chart-bar="burned"
                x={coordinate(center + 1)}
                y={coordinate(PLOT_TOP + PLOT_HEIGHT - burnedHeight)}
                width={coordinate(barWidth)}
                height={coordinate(burnedHeight)}
                rx="1.5"
              />
            )}
          </g>
        );
      })}
      {latestDifference === null ? null : (
        <text className="training-chart-delta" x={WIDTH - PLOT_RIGHT} y="12" textAnchor="end">
          {trainingNumberText(Math.abs(latestDifference))} kcal {latestDifference >= 0 ? 'deficit' : 'above burn'}
        </text>
      )}
    </svg>
  );
}
