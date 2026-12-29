import { createClient } from '@supabase/supabase-js';

const url = import.meta.env.VITE_SUPABASE_URL;
const anonKey = import.meta.env.VITE_SUPABASE_ANON_KEY;

export const isConfigured = Boolean(url && anonKey);
export const configMissing = !url || !anonKey;

export const supabase = configMissing
  ? null
  : createClient(url, anonKey, {
      auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true },
    });

export const SUPABASE_URL = url || '';
/** Public by design: the same key is in every page of the app. */
export const SUPABASE_ANON_KEY = anonKey || '';
