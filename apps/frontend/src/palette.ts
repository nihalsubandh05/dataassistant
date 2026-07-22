// Validated categorical palette (dataviz skill reference instance), fixed order.
// Single-series magnitude charts use PRIMARY for every mark; multi-series and
// pie charts assign these slots in order (never cycled — we cap instead).
export const CATEGORICAL = [
  '#2a78d6', // blue
  '#eb6834', // orange
  '#1baf7a', // aqua
  '#eda100', // yellow
  '#e87ba4', // magenta
  '#008300', // green
  '#4a3aa7', // violet
  '#e34948', // red
] as const;

export const PRIMARY = CATEGORICAL[0];
