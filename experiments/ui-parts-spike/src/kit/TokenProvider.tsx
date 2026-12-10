import React, { createContext, useContext, useMemo } from 'react';
import { buildTokens, Density, Scheme, Tokens } from './tokens';

const Ctx = createContext<Tokens | null>(null);

/** Wrap the app once. Everything in the kit reads tokens from here. */
export function TokenProvider({ mood, scheme, density = 'comfortable', children }: { mood: string; scheme: Scheme; density?: Density; children: React.ReactNode }) {
  const value = useMemo(() => buildTokens(mood, scheme, density), [mood, scheme, density]);
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useTokens(): Tokens {
  const t = useContext(Ctx);
  if (!t) throw new Error('useTokens: wrap the app in <TokenProvider>');
  return t;
}

/** Gallery only: forces the pressed or focused look so every state can be shown at once. */
export const ForceStateContext = createContext<{ pressed?: boolean; focused?: boolean }>({});
export const useForceState = () => useContext(ForceStateContext);
