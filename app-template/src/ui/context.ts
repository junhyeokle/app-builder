// The token context on its own, so parts can read it without importing TokenProvider (which imports parts).
import { createContext, useContext } from 'react';
import type { Tokens } from './tokens';

export const TokensContext = createContext<Tokens | null>(null);

export function useTokens(): Tokens {
  const t = useContext(TokensContext);
  if (!t) throw new Error('useTokens: wrap the app in <TokenProvider mood="..."> (src/app/_layout.tsx)');
  return t;
}
