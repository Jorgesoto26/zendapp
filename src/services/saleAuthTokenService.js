// src/services/saleAuthTokenService.js
import AsyncStorage from '@react-native-async-storage/async-storage';
import { parseMoneyToNumeric } from '../utils/utilities';

const TOKEN_SECRET_SALT = 'ZENDA_OFFLINE_SALE_AUTH_V1_2026_SECRET';
const MAX_TOKEN_ATTEMPTS = 3;
const USED_TOKENS_KEY = 'zenda_used_offline_sale_tokens';
const ATTEMPTS_PREFIX = 'zenda_sale_token_attempts_';

/**
 * Retorna el bucket de fecha y hora actual: YYYY-MM-DD-HH
 */
export function getCurrentFechaHoraBucket(date = new Date()) {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  const h = String(date.getHours()).padStart(2, '0');
  return `${y}-${m}-${d}-${h}`;
}

/**
 * Normaliza estrictamente los parámetros de la venta para garantizar que
 * Vendedor y Admin generen exactamente el mismo token.
 */
export function normalizeSaleAuthParams({
  tipoOperacion = 'venta',
  vendedorId,
  documento = '',
  descripcion = '',
  monto,
  interes = 0,
  numCuotas = 0,
  currencyCode = 'COP',
  fechaHora = null,
  nonce = 1,
}) {
  const cleanTipo = String(tipoOperacion || 'venta').trim().toLowerCase() === 'gasto' ? 'gasto' : 'venta';
  const cleanVendedorId = String(vendedorId || '').trim().toLowerCase();
  const cleanDoc = String(documento || '').replace(/\s+/g, '').trim().toUpperCase();
  const cleanDesc = String(descripcion || '').replace(/\s+/g, ' ').trim().toUpperCase();

  let numericMonto = 0;
  if (typeof monto === 'number') {
    numericMonto = Number.isFinite(monto) ? monto : 0;
  } else {
    numericMonto = parseMoneyToNumeric(String(monto || '0'), currencyCode) || 0;
  }
  const normalizedMonto = Number(numericMonto).toFixed(2);

  const cleanInteresRaw = String(interes ?? '0').replace(/[^0-9.,]/g, '').replace(',', '.');
  const numericInteres = parseFloat(cleanInteresRaw);
  const normalizedInteres = (Number.isFinite(numericInteres) ? numericInteres : 0).toFixed(2);

  const cleanCuotas = parseInt(String(numCuotas ?? '0').replace(/[^0-9]/g, ''), 10);
  const normalizedCuotas = String(Number.isFinite(cleanCuotas) && cleanCuotas > 0 ? cleanCuotas : 0);

  const normalizedFechaHora = String(fechaHora || getCurrentFechaHoraBucket()).trim();
  const normalizedNonce = Math.max(1, parseInt(String(nonce || 1), 10) || 1);

  return {
    tipoOperacion: cleanTipo,
    vendedorId: cleanVendedorId,
    documento: cleanDoc,
    descripcion: cleanDesc,
    monto: normalizedMonto,
    montoNumeric: parseFloat(normalizedMonto),
    interes: normalizedInteres,
    interesNumeric: parseFloat(normalizedInteres),
    numCuotas: normalizedCuotas,
    cuotasNumeric: parseInt(normalizedCuotas, 10),
    fechaHora: normalizedFechaHora,
    nonce: normalizedNonce,
  };
}

/**
 * Genera un token numérico determinístico de exactamente 8 dígitos (00000000 - 99999999)
 */
export function generateOfflineSaleToken(params) {
  const norm = normalizeSaleAuthParams(params);
  const canonical =
    norm.tipoOperacion === 'gasto'
      ? [
          TOKEN_SECRET_SALT,
          norm.vendedorId,
          norm.fechaHora,
          String(norm.nonce),
          'GASTO',
          norm.monto,
          norm.descripcion,
        ].join('|')
      : [
          TOKEN_SECRET_SALT,
          norm.vendedorId,
          norm.fechaHora,
          String(norm.nonce),
          norm.documento,
          norm.monto,
          norm.interes,
          norm.numCuotas,
        ].join('|');

  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  for (let i = 0; i < canonical.length; i++) {
    const ch = canonical.charCodeAt(i);
    h1 ^= ch;
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= ch + ((i + 1) * 31);
    h2 = Math.imul(h2, 0x85ebca6b);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 0x45d9f3b);
  h2 = Math.imul(h2 ^ (h2 >>> 13), 0xc2b2ae35);

  const combined = ((h1 >>> 0) ^ (h2 >>> 0)) >>> 0;
  const eightDigits = combined % 100000000;
  return String(eightDigits).padStart(8, '0');
}

/**
 * Serializa los datos de la venta en un JSON compacto para compartir por texto/WhatsApp (Modo 1)
 */
export function serializeSaleAuthRequest(params) {
  const norm = normalizeSaleAuthParams(params);
  if (norm.tipoOperacion === 'gasto') {
    return JSON.stringify({
      v: 1,
      tipo: 'gasto',
      vid: norm.vendedorId,
      desc: norm.descripcion,
      val: norm.montoNumeric,
      fh: norm.fechaHora,
      n: norm.nonce,
    });
  }
  return JSON.stringify({
    v: 1,
    tipo: 'venta',
    vid: norm.vendedorId,
    doc: norm.documento,
    val: norm.montoNumeric,
    int: norm.interesNumeric,
    cuo: norm.cuotasNumeric,
    fh: norm.fechaHora,
    n: norm.nonce,
  });
}

/**
 * Parsea el JSON pegado por el administrador (Modo 1)
 */
export function parseSaleAuthRequest(rawText) {
  if (!rawText || typeof rawText !== 'string') {
    throw new Error('Pega el texto/JSON generado por el vendedor.');
  }
  const trimmed = rawText.trim();
  const startIdx = trimmed.indexOf('{');
  const endIdx = trimmed.lastIndexOf('}');
  if (startIdx === -1 || endIdx === -1 || endIdx <= startIdx) {
    throw new Error('El texto pegado no contiene un formato JSON válido.');
  }

  let parsed;
  try {
    parsed = JSON.parse(trimmed.slice(startIdx, endIdx + 1));
  } catch {
    throw new Error('No se pudo leer el JSON. Verifica que esté completo.');
  }

  const tipoOp = parsed?.tipo === 'gasto' ? 'gasto' : 'venta';
  if (tipoOp === 'gasto') {
    if (!parsed || parsed.val == null) {
      throw new Error('Faltan datos obligatorios en el JSON del gasto (valor).');
    }
    return {
      tipoOperacion: 'gasto',
      vendedorId: parsed.vid || '',
      descripcion: String(parsed.desc || ''),
      documento: '',
      monto: Number(parsed.val),
      interes: 0,
      numCuotas: 0,
      fechaHora: parsed.fh || getCurrentFechaHoraBucket(),
      nonce: Number(parsed.n || 1),
    };
  }

  if (!parsed || !parsed.doc || parsed.val == null || parsed.cuo == null) {
    throw new Error('Faltan datos obligatorios en el JSON (documento, valor o cuotas).');
  }

  return {
    tipoOperacion: 'venta',
    vendedorId: parsed.vid || '',
    documento: String(parsed.doc),
    descripcion: '',
    monto: Number(parsed.val),
    interes: Number(parsed.int ?? 0),
    numCuotas: Number(parsed.cuo),
    fechaHora: parsed.fh || getCurrentFechaHoraBucket(),
    nonce: Number(parsed.n || 1),
  };
}

function getAttemptStorageKey(norm) {
  const ref = norm.tipoOperacion === 'gasto' ? `GASTO_${norm.descripcion}` : norm.documento;
  return `${ATTEMPTS_PREFIX}${norm.vendedorId}_${norm.fechaHora}_${norm.nonce}_${ref}_${norm.monto}`;
}

export async function getTokenAttemptsInfo(params) {
  const norm = normalizeSaleAuthParams(params);
  const key = getAttemptStorageKey(norm);
  try {
    const raw = await AsyncStorage.getItem(key);
    const used = parseInt(raw || '0', 10) || 0;
    return {
      attemptsUsed: used,
      attemptsRemaining: Math.max(0, MAX_TOKEN_ATTEMPTS - used),
      locked: used >= MAX_TOKEN_ATTEMPTS,
      maxAttempts: MAX_TOKEN_ATTEMPTS,
    };
  } catch {
    return {
      attemptsUsed: 0,
      attemptsRemaining: MAX_TOKEN_ATTEMPTS,
      locked: false,
      maxAttempts: MAX_TOKEN_ATTEMPTS,
    };
  }
}

async function isTokenAlreadyUsed(signature) {
  try {
    const raw = await AsyncStorage.getItem(USED_TOKENS_KEY);
    if (!raw) return false;
    const list = JSON.parse(raw);
    return Array.isArray(list) && list.includes(signature);
  } catch {
    return false;
  }
}

async function markTokenAsUsed(signature) {
  try {
    const raw = await AsyncStorage.getItem(USED_TOKENS_KEY);
    const list = raw ? JSON.parse(raw) : [];
    const next = Array.isArray(list) ? [...list.slice(-199), signature] : [signature];
    await AsyncStorage.setItem(USED_TOKENS_KEY, JSON.stringify(next));
  } catch {}
}

/**
 * Valida el token de 8 dígitos ingresado por el vendedor con límite estricto de 3 intentos.
 */
export async function verifyOfflineSaleToken(params, inputToken) {
  const cleanInput = String(inputToken || '').replace(/[^0-9]/g, '');
  if (cleanInput.length !== 8) {
    return {
      valid: false,
      locked: false,
      error: 'El token debe tener exactamente 8 dígitos numéricos.',
    };
  }

  const norm = normalizeSaleAuthParams(params);
  const attemptKey = getAttemptStorageKey(norm);
  const info = await getTokenAttemptsInfo(norm);

  if (info.locked) {
    return {
      valid: false,
      locked: true,
      attemptsUsed: info.attemptsUsed,
      attemptsRemaining: 0,
      error: 'Superaste los 3 intentos permitidos. Genera una nueva solicitud de token.',
    };
  }

  const expectedToken = generateOfflineSaleToken(norm);
  const signature = `${expectedToken}_${norm.fechaHora}_${norm.nonce}_${norm.tipoOperacion === 'gasto' ? norm.descripcion : norm.documento}`;

  if (await isTokenAlreadyUsed(signature)) {
    return {
      valid: false,
      locked: false,
      attemptsUsed: info.attemptsUsed,
      attemptsRemaining: info.attemptsRemaining,
      error: 'Este token ya fue utilizado anteriormente.',
    };
  }

  if (cleanInput === expectedToken) {
    await markTokenAsUsed(signature);
    try {
      await AsyncStorage.removeItem(attemptKey);
    } catch {}
    return {
      valid: true,
      locked: false,
      token: expectedToken,
      attemptsUsed: info.attemptsUsed,
      attemptsRemaining: info.attemptsRemaining,
    };
  }

  const nextUsed = info.attemptsUsed + 1;
  try {
    await AsyncStorage.setItem(attemptKey, String(nextUsed));
  } catch {}

  const locked = nextUsed >= MAX_TOKEN_ATTEMPTS;
  return {
    valid: false,
    locked,
    attemptsUsed: nextUsed,
    attemptsRemaining: Math.max(0, MAX_TOKEN_ATTEMPTS - nextUsed),
    error: locked
      ? 'Token incorrecto. Superaste los 3 intentos permitidos; debes generar un nuevo token.'
      : `Token incorrecto. Te quedan ${MAX_TOKEN_ATTEMPTS - nextUsed} intento(s).`,
  };
}
