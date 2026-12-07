// src/services/currencyService.js
import AsyncStorage from '@react-native-async-storage/async-storage';

const CACHE_KEY = 'zenda_cop_exchange_rates_v1';
const CACHE_TTL_MS = 15 * 60 * 1000; // 15 minutos

const CURRENCY_SYMBOLS = {
  COP: '$',
  BRL: 'R$',
  USD: 'US$',
  MXN: 'MX$',
  PEN: 'S/',
  CLP: 'CLP$',
  ARS: 'AR$',
  EUR: '€',
  DOP: 'RD$',
  BOB: 'Bs',
  PYG: '₲',
  GTQ: 'Q',
  CRC: '₡',
  VES: 'Bs.',
};

export async function fetchCopExchangeRates(forceRefresh = false) {
  if (!forceRefresh) {
    try {
      const cachedRaw = await AsyncStorage.getItem(CACHE_KEY);
      if (cachedRaw) {
        const cached = JSON.parse(cachedRaw);
        if (cached?.rates && Date.now() - cached.fetchedAt < CACHE_TTL_MS) {
          return cached;
        }
      }
    } catch {}
  }

  let rates = null;
  let updatedAt = new Date().toISOString();

  try {
    const res = await fetch('https://open.er-api.com/v6/latest/COP');
    if (res.ok) {
      const json = await res.json();
      if (json?.result === 'success' && json?.rates) {
        rates = json.rates;
        updatedAt = json.time_last_update_utc || updatedAt;
      }
    }
  } catch {}

  if (!rates) {
    try {
      const res = await fetch(
        'https://cdn.jsdelivr.net/npm/@fawazahmed0/currency-api@latest/v1/currencies/cop.json'
      );
      if (res.ok) {
        const json = await res.json();
        if (json?.cop) {
          const upperRates = {};
          Object.entries(json.cop).forEach(([k, v]) => {
            upperRates[k.toUpperCase()] = v;
          });
          rates = upperRates;
          updatedAt = json.date || updatedAt;
        }
      }
    } catch {}
  }

  if (rates) {
    rates.COP = 1;
    const payload = { rates, updatedAt, fetchedAt: Date.now() };
    try {
      await AsyncStorage.setItem(CACHE_KEY, JSON.stringify(payload));
    } catch {}
    return payload;
  }

  try {
    const cachedRaw = await AsyncStorage.getItem(CACHE_KEY);
    if (cachedRaw) return JSON.parse(cachedRaw);
  } catch {}

  return { rates: { COP: 1 }, updatedAt: null, fetchedAt: Date.now() };
}

export function convertFromCop(amountCop, targetCurrency = 'COP', rates = {}) {
  const num = Number(amountCop || 0);
  const code = String(targetCurrency || 'COP').toUpperCase();
  if (code === 'COP') return num;
  const rate = Number(rates?.[code]);
  if (!rate || isNaN(rate)) return null;
  return num * rate;
}

export function formatConvertedCurrency(amount, currencyCode = 'COP') {
  if (amount === null || amount === undefined || isNaN(amount)) return null;
  const code = String(currencyCode || 'COP').toUpperCase();
  const symbol = CURRENCY_SYMBOLS[code] || `${code} `;
  const isZeroDecimal = code === 'COP' || code === 'CLP' || code === 'PYG';
  const formatted = Number(amount).toLocaleString('es-CO', {
    minimumFractionDigits: isZeroDecimal ? 0 : 2,
    maximumFractionDigits: isZeroDecimal ? 0 : 2,
  });
  return `${symbol} ${formatted} ${code}`;
}
