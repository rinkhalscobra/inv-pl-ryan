/** Monetary position values come from the server's settlement calculation. */
export interface ValuedPosition {
  margin?: number;
  marginType?: string;
  margin_type?: string;
  unrealizedPnl?: number;
  unrealized_pnl?: number;
}

export const positionNetPnl = (position: ValuedPosition): number => {
  const value = Number(position.unrealizedPnl ?? position.unrealized_pnl ?? 0);
  return Number.isFinite(value) ? value : 0;
};

export const sumPositionPnl = (positions: readonly ValuedPosition[]): number => (
  positions.reduce((sum, position) => sum + positionNetPnl(position), 0)
);

/** Percentage controls must round sizes down so they never exceed the budget. */
export const positionSizeForMargin = (margin: number, leverage: number, notionalPerUnit: number, decimals = 8): number => {
  if (![margin, leverage, notionalPerUnit].every(value => Number.isFinite(value) && value > 0)) return 0;
  const factor = 10 ** decimals;
  return Math.floor((margin * leverage / notionalPerUnit) * factor) / factor;
};

export const configuredSpreadCost = (spread: { spreadPercentage: number; minSpread: number; maxSpread: number }, notional: number): number => (
  notional > 0 && Number.isFinite(notional) ? Math.min(Math.max(notional * spread.spreadPercentage, spread.minSpread), spread.maxSpread) : 0
);

/** Preliminary price before costs; open positions use the server's net estimate. */
export const estimateDerivativeLiquidationPrice = (
  side: 'long' | 'short',
  entryPrice: number,
  leverage: number,
  marginType: 'isolated' | 'cross' = 'isolated',
  amount = 0,
  crossCollateral = 0,
): number => {
  const maintenanceRate = marginType === 'isolated' ? 0 : 0.005;
  if (!(entryPrice > 0) || !(leverage > 0)) return 0;
  if (marginType === 'cross' && amount > 0 && crossCollateral > 0) {
    const denominator = amount * (side === 'long' ? 1 - maintenanceRate : 1 + maintenanceRate);
    const numerator = entryPrice * amount + (side === 'long' ? -crossCollateral : crossCollateral);
    return Math.max(numerator / denominator, 0.00000001);
  }
  const price = side === 'long'
    ? entryPrice * (1 - 1 / leverage) / (1 - maintenanceRate)
    : entryPrice * (1 + 1 / leverage) / (1 + maintenanceRate);
  return Math.max(price, 0.00000001);
};
