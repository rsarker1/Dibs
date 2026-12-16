// The only place in split-math allowed to divide. BigInt in, BigInt out:
// floor division with a non-negative remainder, for non-negative operands.
export function divMod(dividend: bigint, divisor: bigint): { quotient: bigint; remainder: bigint } {
  if (divisor <= 0n) throw new RangeError("divisor must be positive");
  if (dividend < 0n) throw new RangeError("dividend must be non-negative");
  return { quotient: dividend / divisor, remainder: dividend % divisor };
}
