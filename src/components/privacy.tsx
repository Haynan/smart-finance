'use client';
import { createContext, useContext } from 'react';
export const HiddenValues = createContext(false);

export function VisibilityField() {
  const hidden = useContext(HiddenValues);
  return <input type="hidden" name="ocultar" value={hidden ? '1' : '0'} />;
}
