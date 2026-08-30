// Pricing constants in picodollars ($10^-12 USD)
// All pricing uses BigInt integers for precision money math.
export const PRICING = {
  API_CALL: 1000000n, // $1.00 per million API calls = $0.000001 per call = 1,000,000 picodollars
  TOKEN: {
    INPUT: 75000n,        // $0.075 per million tokens = $0.000000075 per token = 75,000 picodollars
    CACHED_INPUT: 18750n, // $0.01875 per million tokens = $0.00000001875 per token = 18,750 picodollars
    OUTPUT: 300000n,      // $0.30 per million tokens = $0.00000030 per token = 300,000 picodollars
    REASONING: 300000n    // $0.30 per million tokens = $0.00000030 per token = 300,000 picodollars
  }
};
