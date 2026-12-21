'use client';

import { useState } from 'react';
import {
  login as loginRequest,
  registrar as registrarRequest,
  loginWithGoogleCredential,
  type User,
} from './auth';

export function useAuth() {
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function intentar(accion: () => Promise<User>): Promise<User | null> {
    setLoading(true);
    setError(null);
    try {
      return await accion();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Error');
      return null;
    } finally {
      setLoading(false);
    }
  }

  const login = (email: string, password: string) => intentar(() => loginRequest(email, password));
  const registrar = (datos: { nombre: string; email: string; password: string; celular?: string }) =>
    intentar(() => registrarRequest(datos));
  const loginWithGoogleIdToken = (idToken: string) => intentar(() => loginWithGoogleCredential(idToken));

  return { login, registrar, loginWithGoogleIdToken, loading, error, setError };
}
