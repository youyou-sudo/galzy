let balances = { alice: 2, bob: 2 };
export const transfer = (from: "alice" | "bob", to: "alice" | "bob", amount: 1 | 2) => { if (balances[from] < amount) return; balances[from] -= amount; balances[to] += amount; };
export const noOverdraft = () => balances.alice >= 0 && balances.bob >= 0;
