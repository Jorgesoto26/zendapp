// src/lib/supabase.js
import { createClient } from '@supabase/supabase-js';
import 'react-native-url-polyfill/auto';
import AsyncStorage from '@react-native-async-storage/async-storage';

import { SUPABASE_URL, SUPABASE_ANON_KEY } from '../config/env';

export { SUPABASE_URL, SUPABASE_ANON_KEY };

export const supabase = createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
  auth: {
    persistSession: true,
    autoRefreshToken: true,
    detectSessionInUrl: false,
    storage: AsyncStorage,
  },
});

let activeRefreshPromise = null;

/**
 * Obtiene una sesión válida, renovando el token automáticamente si está expirado o próximo a expirar.
 * Evita fallos de "No autenticado" por sesiones desfasadas o timers dormidos en móvil,
 * y usa un lock (single-flight) para evitar condiciones de carrera al rotar el refresh token.
 */
export async function ensureAuthenticatedSession() {
  try {
    const isLoggedOut = await AsyncStorage.getItem('app_logged_out');
    if (isLoggedOut === 'true') {
      return null;
    }

    const { data: { session } } = await supabase.auth.getSession();
    if (session) {
      const nowSec = Math.floor(Date.now() / 1000);
      if (session.expires_at && session.expires_at >= nowSec + 120) {
        return session;
      }
      console.log('Token de sesión próximo a expirar o expirado, renovando con Supabase...');
    }

    if (!activeRefreshPromise) {
      activeRefreshPromise = (async () => {
        try {
          const { data: refreshData, error: refreshErr } = await supabase.auth.refreshSession();
          if (!refreshErr && refreshData?.session) {
            return refreshData.session;
          }
          return null;
        } finally {
          activeRefreshPromise = null;
        }
      })();
    }

    return await activeRefreshPromise;
  } catch (err) {
    console.log('ensureAuthenticatedSession error:', err);
  }
  return null;
}
