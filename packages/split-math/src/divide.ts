// The only place in split-math allowed to divide. BigInt in, BigInt out.
// Precondition: dividend ≥ 0 and divisor > 0, so this is floor division with a non-negative
// remainder. Every caller guarantees it (inputs are validated as non-negative cents first);
// a zero divisor still throws, because BigInt division by zero does.
export function divMod(dividend: bigint, divisor: bigint): { quotient: bigint; remainder: bigint } {
  return { quotient: dividend / divisor, remainder: dividend % divisor };
}
