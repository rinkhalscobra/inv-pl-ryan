import { CFD_INSTRUMENTS } from "../../../src/constants/tradingPairs.ts";

// Keep a retired market priced until its final position/order is settled.
// Only the server-owned exposure query may opt retired markets back in.
export const getCfdQuoteInstruments = (retiredSymbolsInUse: readonly string[] = []) => {
  const inUse = new Set(retiredSymbolsInUse);
  return CFD_INSTRUMENTS.filter(instrument =>
    (instrument.active && instrument.tradable !== false)
    || (instrument.retired && inUse.has(instrument.symbol))
  );
};
