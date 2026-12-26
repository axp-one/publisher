// Apart from the checks in money.ts, because it also runs in a browser.
export const DECIMALS = 6;
/** "0.01 test USDC". Never a dollar sign: this money is not real. */
export function showMoney(amount: bigint): string {
  const s = amount.toString().padStart(DECIMALS + 1, '0');
  const fraction = s.slice(-DECIMALS).replace(/0+$/, '').padEnd(2, '0');
  return `${s.slice(0, -DECIMALS)}.${fraction} test USDC`;
}
