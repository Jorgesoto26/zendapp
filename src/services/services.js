import NetInfo from '@react-native-community/netinfo';
import AsyncStorage from '@react-native-async-storage/async-storage';
/**
 * services.js - Capa de servicios de Supabase para Zendapp
 *
 * Auditoria Fase 2:
 * - Eliminado codigo muerto (createPay, createClientInvoice stub)
 * - Corregidos nombres de columnas: monto_inicial->saldo_inicial, monto_final->saldo_final
 * - Eliminada referencia a tabla Odoo legacy 'cash_register'
 * - saveInvoice: eliminada referencia a tabla legacy 'detallescaja'
 */
import { updateData, insertOrReplaceData, getDbConnection, getData, insertTables } from '../database/db';
import { supabase } from '../lib/supabase';
import { getCajaActual, saveCajaLocal, saveMovimientoLocal, getPendingSyncCount, getDeviceTimezone } from './cajaService';
import { clearAllLocalData } from '../utils/clearLocal';
import { EvaluationDataSend } from '../utils/utilities';
import { setAuthServiceRunning } from '../context/AuthContext';

import { SUPABASE_URL } from '../config/env';

export function hashOfflinePassword(pwd) {
  if (!pwd) return '';
  let h1 = 0xdeadbeef, h2 = 0x41c64e6d;
  const str = 'zenda_auth_salt_v1_' + pwd;
  for (let i = 0; i < str.length; i++) {
    const ch = str.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return String(4294967296 * (2097151 & h2) + (h1 >>> 0));
}

export const AuthService = async (db, email, password) => {
  setAuthServiceRunning(true);
  try {
    const cleanEmail = (email || '').toLowerCase().trim();
    const cleanPassword = (password || '').trim();

    // 1. Verificar conectividad a internet
    let isConnected = true;
    try {
      const net = await NetInfo.fetch();
      isConnected = !!net.isConnected && (net.isInternetReachable !== false);
    } catch (e) {
      console.log('Error verificando NetInfo:', e);
    }

    let onlineAuthResult = null;
    let isOfflineLogin = false;

    if (isConnected) {
      try {
        const { data, error } = await supabase.auth.signInWithPassword({ email: cleanEmail, password: cleanPassword });
        if (error) {
          const msg = (error.message || '').toLowerCase();
          if (msg.includes('network') || msg.includes('fetch') || msg.includes('timeout') || msg.includes('connection')) {
            isOfflineLogin = true;
          } else {
            return { success: false, message: error.message || 'Usuario o contrasena incorrectos' };
          }
        } else if (data?.session) {
          onlineAuthResult = data;
        }
      } catch (errAuth) {
        console.log('Error de red durante signInWithPassword:', errAuth);
        isOfflineLogin = true;
      }
    } else {
      isOfflineLogin = true;
    }

    // =========================================================================
    // CASO A: INICIO DE SESION OFFLINE (Sin internet o falla de red)
    // =========================================================================
    if (isOfflineLogin) {
      console.log('Iniciando sesion en modo OFFLINE para:', cleanEmail);

      const params = await getData(db, `SELECT id, valor FROM parametrizacion WHERE id IN (2, 3, 4, 5, 6, 7, 8, 10, 11, 12, 13, 14, 15)`);
      const pMap = {};
      params?.forEach(p => { pMap[p.id] = p.valor; });

      const cachedToken = pMap[2];
      const cachedEmail = (pMap[3] || '').toLowerCase().trim();
      const cachedHash = pMap[4];
      const cachedUserId = pMap[5];
      const cachedRol = pMap[6] || 'vendedor';
      const cachedNombre = pMap[7] || 'Usuario';
      const cachedSuperiorId = pMap[8];
      const cachedModoApertura = pMap[10] || 'admin_masivo';
      const cachedCountryId = pMap[11] || 'CO';
      const cachedCurrencyCode = pMap[12] || 'COP';
      const cachedLocale = pMap[13] || 'es-CO';
      const cachedTimezone = pMap[14] || 'America/Bogota';
      const cachedCityId = pMap[15] || null;

      if (!cachedUserId || !cachedEmail) {
        return {
          success: false,
          message: 'No hay datos de sesion guardados en este dispositivo. Debes conectarte a internet al menos una vez para iniciar sesion.',
        };
      }

      if (cleanEmail !== cachedEmail) {
        return {
          success: false,
          message: 'No tienes conexion a internet. Para iniciar sesion con una cuenta diferente debes conectarte a internet.',
        };
      }

      const inputHash = hashOfflinePassword(cleanPassword);
      if (cachedHash && inputHash !== cachedHash) {
        return {
          success: false,
          message: 'Contrasena incorrecta (modo sin conexion).',
        };
      }

      const isAdmin = cachedRol === 'admin' || cachedRol === 'superadmin';
      let tieneCajaAbierta = false;
      let localCaja = null;
      try {
        const cajas = await getData(
          db,
          `SELECT * FROM cajas WHERE estado = 'abierta' ORDER BY fecha_apertura DESC LIMIT 1`
        );
        if (cajas && cajas.length > 0) {
          tieneCajaAbierta = true;
          localCaja = cajas[0];
        }
      } catch (e) {
        console.log('Error verificando caja local offline:', e);
      }

      if (!isAdmin && !tieneCajaAbierta) {
        return {
          success: false,
          message: 'No tienes una caja abierta en este telefono para trabajar sin conexion. Conectate a internet para que tu administrador realice la apertura de tu caja.',
        };
      }

      let cachedProfile = null;
      try {
        const pStr = await AsyncStorage.getItem('cached_profile');
        if (pStr) cachedProfile = JSON.parse(pStr);
      } catch {}

      const offlineProfile = cachedProfile || {
        id: cachedUserId,
        nombre: cachedNombre,
        rol: cachedRol,
        superior_id: cachedSuperiorId,
        activo: true,
        country_id: cachedCountryId,
        currency_code: cachedCurrencyCode,
        locale: cachedLocale,
        timezone: cachedTimezone,
        city_id: cachedCityId,
      };

      if (!offlineProfile.currency_code) {
        offlineProfile.country_id = cachedCountryId;
        offlineProfile.currency_code = cachedCurrencyCode;
        offlineProfile.locale = cachedLocale;
        offlineProfile.timezone = cachedTimezone;
        offlineProfile.city_id = cachedCityId;
      }

      const offlineSession = {
        access_token: cachedToken || `offline_token_${cachedUserId}`,
        user: {
          id: cachedUserId,
          email: cachedEmail,
        },
        isOffline: true,
      };

      try {
        await AsyncStorage.removeItem('app_logged_out');
      } catch {}

      return {
        success: true,
        user: offlineSession.user,
        session: offlineSession,
        profile: offlineProfile,
        isOffline: true,
      };
    }

    // =========================================================================
    // CASO B: INICIO DE SESION ONLINE (Conexion exitosa con Supabase)
    // =========================================================================
    const { access_token } = onlineAuthResult.session;
    const userId = onlineAuthResult.user.id;

    // 1. Deteccion y proteccion de cambio de usuario
    let prevUserId = null;
    try {
      const pUser = await getData(db, `SELECT valor FROM parametrizacion WHERE id = 5 LIMIT 1`);
      prevUserId = pUser?.[0]?.valor;
    } catch (e) {
      console.log('Error leyendo usuario previo de parametrizacion:', e);
    }

    if (prevUserId && prevUserId !== userId) {
      const hasPendingData = await EvaluationDataSend();
      const pendingCount = await getPendingSyncCount();
      if (hasPendingData || pendingCount > 0) {
        await supabase.auth.signOut();
        return {
          success: false,
          message: 'Hay datos del usuario anterior sin sincronizar en este dispositivo. Para evitar perdida de informacion contable o mezcla de dinero, inicia sesion con la cuenta anterior y realiza la sincronizacion antes de cambiar de usuario.',
        };
      }
      await clearAllLocalData();
      if (onlineAuthResult?.session) {
        try {
          await supabase.auth.setSession({
            access_token: onlineAuthResult.session.access_token,
            refresh_token: onlineAuthResult.session.refresh_token,
          });
        } catch (eSet) {
          console.log('Error re-setting session after clearAllLocalData:', eSet);
        }
      }
    }

    // Guardar credenciales de sesion en parametrizacion (incluyendo login y hash para offline login)
    await Promise.all([
      updateData(db, 'parametrizacion', { id: 2, valor: access_token }),
      updateData(db, 'parametrizacion', { id: 3, valor: cleanEmail }),
      updateData(db, 'parametrizacion', { id: 4, valor: hashOfflinePassword(cleanPassword) }),
      updateData(db, 'parametrizacion', { id: 5, valor: userId }),
    ]);

    const response = await fetch(`${SUPABASE_URL}/functions/v1/get-user-profile`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${access_token}` },
      body: JSON.stringify({ id: userId }),
    });
    if (!response.ok) {
      const errorResult = await response.json().catch(() => ({}));
      return { success: false, message: errorResult.error || 'Error al obtener el perfil' };
    }
    const result = await response.json();
    let { profile, concepts, caja, movimientos } = result;

    // Refrescar permisos actualizados directamente desde la tabla profiles (Requisito 5)
    try {
      const { data: dbProf, error: dbProfErr } = await supabase
        .from('profiles')
        .select('*')
        .eq('id', userId)
        .single();
      if (!dbProfErr && dbProf) {
        profile = { ...profile, ...dbProf };
      }
    } catch (eProf) {
      console.log('Error refrescando permisos directo de profiles:', eProf);
    }

    if (profile && profile.activo === false) {
      await supabase.auth.signOut();
      return {
        success: false,
        message: 'Tu cuenta ha sido inhabilitada por el administrador. Contacta a tu administrador para mas informacion.',
      };
    }

    const isAdmin = profile?.rol === 'admin' || profile?.rol === 'superadmin';
    let tieneCajaAbierta = false;
    const tz = getDeviceTimezone();

    // Transición JIT en login: verifica caja abierta, auto-cierra si es de día previo
    // y crea la de hoy (con cascada al admin si es vendedor para que nunca quede bloqueado)
    try {
      const { data: jitRes, error: jitErr } = await supabase.rpc('rpc_check_or_open_caja', {
        p_user_id: userId,
        p_timezone: tz,
      });

      if (!jitErr && jitRes?.success && jitRes?.caja) {
        tieneCajaAbierta = true;
        caja = jitRes.caja;
      } else if (jitRes?.caja_cerrada_hoy) {
        await supabase.auth.signOut();
        return {
          success: false,
          message: jitRes.message || 'Tu caja del día de hoy ya se encuentra cerrada. Solo tu administrador puede realizar la reapertura de tu caja.',
        };
      }
    } catch (eAuto) {
      console.log('Error en rpc_check_or_open_caja durante login:', eAuto);
    }

    if (!tieneCajaAbierta) {
      try {
        const { data: dbCaja } = await supabase
          .from('cajas')
          .select('*')
          .eq('usuario_id', userId)
          .eq('estado', 'abierta')
          .order('fecha_apertura', { ascending: false })
          .limit(1)
          .maybeSingle();
        if (dbCaja) {
          tieneCajaAbierta = true;
          caja = dbCaja;
        }
      } catch (e) {
        console.log('Error verificando caja abierta fallback:', e);
      }
    }

    if (!isAdmin && !tieneCajaAbierta) {
      await supabase.auth.signOut();
      return {
        success: false,
        message: 'No puedes iniciar sesión porque no tienes una caja abierta ni se pudo auto-abrir tu jornada. Verifica tu conexión a internet o contacta al administrador.',
      };
    }

    if (profile) {
      await Promise.all([
        updateData(db, 'parametrizacion', { id: 6, valor: profile.rol }),
        updateData(db, 'parametrizacion', { id: 7, valor: profile.nombre }),
        updateData(db, 'parametrizacion', { id: 8, valor: profile.superior_id }),
        updateData(db, 'parametrizacion', { id: 10, valor: profile.modo_apertura_caja || 'admin_masivo' }),
        updateData(db, 'parametrizacion', { id: 11, valor: profile.country_id || 'CO' }),
        updateData(db, 'parametrizacion', { id: 12, valor: profile.currency_code || 'COP' }),
        updateData(db, 'parametrizacion', { id: 13, valor: profile.locale || 'es-CO' }),
        updateData(db, 'parametrizacion', { id: 14, valor: profile.timezone || 'America/Bogota' }),
        updateData(db, 'parametrizacion', { id: 15, valor: profile.city_id || '' }),
      ]);
      try {
        await AsyncStorage.setItem('cached_profile', JSON.stringify(profile));
      } catch {}
    }
    if (caja && caja.id) {
      await saveCajaLocal(db, caja, userId);
    }

    if (Array.isArray(movimientos) && movimientos.length > 0) {
      for (const m of movimientos) {
        if (!m || !m.id) continue;
        const movCajaId = m.caja_id || m.idCaja || null;
        await saveMovimientoLocal(db, m, movCajaId, 'sincronizado');
      }
    }

    if (concepts?.length) {
      try { await insertOrReplaceData(db, 'concepts', concepts); } catch {}
    }
    const invoicesOk = await getInvoice(userId, access_token);
    console.log('Facturas cargadas:', invoicesOk);
    try {
      await AsyncStorage.removeItem('app_logged_out');
    } catch {}
    return { success: true, user: onlineAuthResult.user, session: onlineAuthResult.session, profile, isOffline: false };
  } catch (err) {
    console.error('Error en AuthService:', err);
    return { success: false, message: err.message || 'Error desconocido' };
  } finally {
    setAuthServiceRunning(false);
  }
};

export const getInvoice = async (userId, access_token) => {
  // 1. Intentar primero con la Database Function (RPC) nativa (ultra rápida, sin cold starts)
  try {
    const { data, error } = await supabase.rpc('get_invoices_vendedor', {
      p_vendedor_id: userId,
    });
    if (!error && Array.isArray(data)) {
      return saveInvoice(data);
    }
    if (error) {
      console.log('RPC get_invoices_vendedor error, usando fallback:', error.message || error);
    }
  } catch (rpcErr) {
    console.log('RPC get_invoices_vendedor catch, usando fallback:', rpcErr);
  }

  // 2. Fallback a la Edge Function de respaldo
  const response = await fetch(`${SUPABASE_URL}/functions/v1/RequestInvoce`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${access_token}` },
    body: JSON.stringify({ vendedorId: userId }),
  });
  if (!response.ok) {
    const errorText = await response.text();
    throw new Error(`Error al obtener facturas: ${response.status} - ${errorText}`);
  }
  const result = await response.json();
  return saveInvoice(result.data || []);
};

export const saveInvoice = async (invoices) => {
  if (!invoices || invoices.length === 0) return true;
  const db = await getDbConnection();

  // Determinar facturas tramitadas en la caja actual para NO revertirlas a pendiente
  let tramitadasEnEstaCaja = new Set();
  let localConsecutivos = {};
  let localOrdenRuta = {};
  let localCoords = {};
  try {
    const cajaActual = await getCajaActual();
    const currentCajaId = cajaActual?.id || null;

    let queryPagos = `SELECT DISTINCT idFactura FROM pagos WHERE 1=1`;
    let params = [];
    if (currentCajaId) {
      queryPagos += ` AND (idCaja = ? OR date(substr(horaDispositivo,1,10)) = date('now','localtime') OR estadoMovil IN ('actualizado', 'enviando'))`;
      params.push(currentCajaId);
    } else {
      queryPagos += ` AND (date(substr(horaDispositivo,1,10)) = date('now','localtime') OR estadoMovil IN ('actualizado', 'enviando'))`;
    }
    const pagosRows = await getData(db, queryPagos, params);
    if (pagosRows) {
      for (const p of pagosRows) {
        if (p.idFactura) tramitadasEnEstaCaja.add(String(p.idFactura));
      }
    }

    // Preservar consecutivoTramitado solo para las facturas que siguen tramitadas en esta caja/jornada
    const localActualizadas = await getData(db, `SELECT id, consecutivoTramitado FROM facturas WHERE estadoMovil = 'actualizado'`);
    if (localActualizadas) {
      for (const a of localActualizadas) {
        if (a.id && a.consecutivoTramitado) {
          localConsecutivos[String(a.id)] = a.consecutivoTramitado;
        }
      }
    }

    // Preservar ordenRuta persistente de cada factura para mantener el orden de visita entre jornadas
    try {
      const rowsOrden = await getData(db, `SELECT id, ordenRuta FROM facturas WHERE ordenRuta IS NOT NULL AND ordenRuta > 0`);
      if (rowsOrden) {
        for (const ro of rowsOrden) {
          if (ro.id) localOrdenRuta[String(ro.id)] = Number(ro.ordenRuta);
        }
      }
    } catch {}

    // Preservar coordenadas existentes localmente para no sobreescribirlas si el servidor devuelve null
    try {
      const rowsCoords = await getData(db, `SELECT id, latitud, longitud FROM facturas WHERE latitud IS NOT NULL AND latitud != ''`);
      if (rowsCoords) {
        for (const rc of rowsCoords) {
          if (rc.id) localCoords[String(rc.id)] = { latitud: rc.latitud, longitud: rc.longitud };
        }
      }
    } catch {}

    // Si estamos online y hay caja abierta, consultar también movimientos del servidor para esta caja
    if (currentCajaId) {
      try {
        const { data: serverMovements } = await supabase
          .from('cash_movements')
          .select('id, descripcion')
          .eq('caja_id', currentCajaId);
        if (serverMovements) {
          for (const sm of serverMovements) {
            const match = (sm.descripcion || '').match(/factura\s+([a-f0-9\-]+)/i);
            if (match && match[1]) {
              tramitadasEnEstaCaja.add(String(match[1]));
            }
          }
        }
      } catch (errSup) {
        console.log('saveInvoice: error consultando cash_movements remotos:', errSup);
      }
    }
  } catch (err) {
    console.log('saveInvoice: error recopilando tramitadas:', err);
  }

  const tableContent = invoices.map(element => {
    let pagosStr = '[]';
    let ultimoPago = null;
    if (Array.isArray(element.pagos)) {
      pagosStr = JSON.stringify(element.pagos);
      ultimoPago = element.pagos[element.pagos.length - 1]?.payment_date || null;
    } else if (typeof element.pagos === 'string') {
      pagosStr = element.pagos;
      try {
        const parsed = JSON.parse(element.pagos);
        if (Array.isArray(parsed) && parsed.length > 0) {
          ultimoPago = parsed[parsed.length - 1]?.payment_date || null;
        }
      } catch {}
    }

    const invoiceIdStr = String(element.id);
    const isTramitada = tramitadasEnEstaCaja.has(invoiceIdStr);

    return {
      id: invoiceIdStr,
      apellidoUno: element.apellidoCliente || null,
      apellidoDos: null,
      celular: element.telefonocliente || null,
      cuotasPagas: Number(element.cuotasPagas) || 0,
      cuotasVencidas: Number(element.cuotasVencidas) || 0,
      detalles: element.detalles ? (typeof element.detalles === 'string' ? element.detalles : JSON.stringify([element.detalles])) : '[]',
      direccion: element.direccion || null,
      barrio: null,
      estado: element.estado || 'pendiente',
      estadoUsuario: element.estadoUsuario || null,
      facturaWriteDate: element.facturaWriteDate || null,
      latitud: element.latitud || localCoords[invoiceIdStr]?.latitud || null,
      longitud: element.longitud || localCoords[invoiceIdStr]?.longitud || null,
      nombreUno: element.nombreCliente || null,
      renovado: 'false',
      nombreUsuario: element.nombreUsuario || null,
      pagos: pagosStr,
      partnerId: element.partnerId || null,
      paymentTermId: element.paymentTermId || null,
      saldo: Number(element.saldo) || 0,
      saldoVencido: Number(element.saldoVencido) || 0,
      usuarioId: element.usuarioId || null,
      valorCuota: Number(element.valorCuota) || 0,
      valorInicial: Number(element.valorInicial) || 0,
      estadoMovil: isTramitada ? 'actualizado' : 'pendiente',
      fecha_vencimiento: element.fecha_vencimiento || null,
      fecha: element.fecha || null,
      alias: element.aliasCliente || null,
      documento: element.documentoCliente || null,
      num_cuotas: element.num_cuotas != null ? String(element.num_cuotas) : null,
      periodicidad: element.periodicidad || 'diario',
      tasa_interes: Number(element.tasa_interes) || 0,
      pago_adelantado: element.pago_adelantado ? 1 : 0,
      foto_documento_path: element.foto_documento_path || null,
      ultimo_pago: ultimoPago,
      consecutivoTramitado: isTramitada ? (localConsecutivos[invoiceIdStr] || 1) : 0,
      ordenRuta: localOrdenRuta[invoiceIdStr] || Number(element.ordenRuta) || 0,
    };
  });

  try {
    const cols = Object.keys(tableContent[0]);
    const placeholders = cols.map(() => '?').join(',');
    const sql = `INSERT OR REPLACE INTO facturas (${cols.join(',')}) VALUES (${placeholders})`;

    // Envolver en transacción atómica de SQLite para máximo rendimiento (de 10s a 50ms)
    await db.executeSql('BEGIN TRANSACTION');
    try {
      for (const item of tableContent) {
        await db.executeSql(sql, Object.values(item));
      }

      // Persistir cuotas si vienen en el payload remoto y no hay pagos locales pendientes
      for (const raw of invoices) {
        if (Array.isArray(raw.cuotas) && raw.cuotas.length > 0 && raw.id) {
          const invIdStr = String(raw.id);
          const pendRows = await getData(db, `SELECT COUNT(*) as c FROM pagos WHERE idFactura = ? AND estadoMovil != 'sincronizado'`, [invIdStr]);
          const hasPend = Number(pendRows?.[0]?.c || 0) > 0;
          if (!hasPend) {
            for (const c of raw.cuotas) {
              await db.executeSql(
                `INSERT OR REPLACE INTO cuotas (id, invoice_id, numero, fecha_vencimiento, monto, estado, monto_pagado)
                 VALUES (?, ?, ?, ?, ?, ?, ?)`,
                [String(c.id), invIdStr, c.numero, c.fecha_vencimiento, Number(c.monto), c.estado || 'pendiente', Number(c.monto_pagado || 0)]
              );
            }
            if (Array.isArray(raw.pagos) && raw.pagos.length > 0) {
              for (const p of raw.pagos) {
                if (!p || !p.id) continue;
                const pSyncId = String(p.id);
                const existingPago = await getData(db, `SELECT id FROM pagos WHERE sync_id = ? LIMIT 1`, [pSyncId]);
                if (existingPago && existingPago.length > 0) continue;
                const pValor = Number(p.amount != null ? p.amount : (p.valor != null ? p.valor : 0)) || 0;
                const pTipo = p.method === 'nopago' ? 'nopago' : (p.tipo || 'pago');
                const pFecha = p.hora_dispositivo || p.payment_date || p.created_at || new Date().toISOString();
                await db.executeSql(
                  `INSERT INTO pagos (sync_id, tipo, valor, horaDispositivo, idFactura, estadoMovil, nombre)
                   VALUES (?, ?, ?, ?, ?, 'sincronizado', ?)`,
                  [pSyncId, pTipo, pValor, pFecha, invIdStr, raw.nombreCliente || null]
                );
              }
            }
          }
        }
      }
      await db.executeSql('COMMIT');
    } catch (txErr) {
      try { await db.executeSql('ROLLBACK'); } catch {}
      throw txErr;
    }

    console.log(`Guardadas ${tableContent.length} facturas en SQLite (transacción completada)`);

    // Cachear en ligero los créditos saldados del vendedor para Renovación offline
    try {
      const uid = invoices?.[0]?.usuarioId || null;
      if (uid) {
        await db.executeSql(
          `CREATE TABLE IF NOT EXISTS paid_clients_cache (
            id TEXT PRIMARY KEY,
            nombre TEXT,
            apellido TEXT,
            alias TEXT,
            documento TEXT,
            celular TEXT,
            direccion TEXT
          )`
        );
        try { await db.executeSql(`ALTER TABLE paid_clients_cache ADD COLUMN apellido TEXT`); } catch {}
        try { await db.executeSql(`ALTER TABLE paid_clients_cache ADD COLUMN alias TEXT`); } catch {}
        try { await db.executeSql(`ALTER TABLE paid_clients_cache ADD COLUMN documento TEXT`); } catch {}
        try { await db.executeSql(`ALTER TABLE paid_clients_cache ADD COLUMN celular TEXT`); } catch {}
        try { await db.executeSql(`ALTER TABLE paid_clients_cache ADD COLUMN direccion TEXT`); } catch {}

        const { data: paidInvs } = await supabase
          .from('invoice')
          .select('id, clients(nombre, apellido, alias, documento, telefono, direccion)')
          .eq('usuario_id', uid)
          .lte('saldo', 0)
          .order('created_at', { ascending: false })
          .limit(200);
        if (Array.isArray(paidInvs)) {
          await db.executeSql(`DELETE FROM paid_clients_cache`);
          for (const pi of paidInvs) {
            if (!pi?.id) continue;
            const c = pi.clients || {};
            await db.executeSql(
              `INSERT OR REPLACE INTO paid_clients_cache (id, nombre, apellido, alias, documento, celular, direccion) VALUES (?, ?, ?, ?, ?, ?, ?)`,
              [String(pi.id), c.nombre || 'Cliente', c.apellido || '', c.alias || '', c.documento || '', c.telefono || '', c.direccion || '']
            );
          }
        }
      }

      // Cachear documentos castigados de toda la organización para bloqueo offline en Nueva Venta
      await db.executeSql(
        `CREATE TABLE IF NOT EXISTS castigados_cache (
          documento TEXT PRIMARY KEY,
          nombre TEXT,
          apellido TEXT
        )`
      );
      try {
        const { data: castDocs, error: castErr } = await supabase.rpc('get_castigados_docs_org');
        if (!castErr && Array.isArray(castDocs)) {
          await db.executeSql(`DELETE FROM castigados_cache`);
          for (const cd of castDocs) {
            const docKey = (cd?.documento || '').trim();
            if (!docKey) continue;
            await db.executeSql(
              `INSERT OR REPLACE INTO castigados_cache (documento, nombre, apellido) VALUES (?, ?, ?)`,
              [docKey, cd.nombre || '', cd.apellido || '']
            );
          }
        }
      } catch (eCast) {
        console.log('Error cacheando documentos castigados:', eCast);
      }
    } catch (ePaid) {
      console.log('Error cacheando clientes saldados:', ePaid);
    }

    return true;
  } catch (err) {
    console.error('Error en saveInvoice:', err);
    return false;
  }
};

