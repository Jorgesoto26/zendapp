import NetInfo from '@react-native-community/netinfo';
import { getDbConnection, getData, updateData } from '../database/db';
import { supabase, ensureAuthenticatedSession } from '../lib/supabase';
import { Alert } from 'react-native';
import Toast from 'react-native-toast-message';
import { appAlert } from '../components/AppAlert';
import { saveCajaLocal, saveMovimientoLocal } from '../services/cajaService';
import { syncPendingEvidencias } from '../services/multimediaService';
import { eventBus, EVENTS } from './eventBus';
import { EvaluationDataSend, generateUUID } from './utilities';

// Colecciones en memoria para el lote actual
let globalSyncCollection = [];
let idCounter = -1;
let idMapping = new Map();

// =====================================================================
// COORDINADOR DE CONCURRENCIA EN MEMORIA (Requisitos 1 y 2)
// Evita ejecuciones simultaneas sin colisiones asincronas de AsyncStorage
// Agende pasadas pendientes cuando llegan solicitudes durante una sync activa
// =====================================================================
let isSyncing = false;
let hasPendingSync = false;
let activeSyncPromise = null;

export const isSyncingActive = async () => {
  return isSyncing;
};

export const resetSyncLock = async () => {
  isSyncing = false;
  hasPendingSync = false;
  activeSyncPromise = null;
};

/**
 * Funcion principal de sincronizacion con Supabase.
 * Todas las llamadas dentro del proceso comparten el mismo coordinador.
 */
export const SyncWithSupabase = async (toas = true, callLoading = () => { }) => {
  if (isSyncing) {
    console.log('SyncWithSupabase: sincronizacion en curso. Se agenda pasada pendiente.');
    hasPendingSync = true;
    if (activeSyncPromise) {
      try {
        const res = await activeSyncPromise;
        callLoading(res);
        return res;
      } catch {
        callLoading(false);
        return false;
      }
    }
    callLoading(false);
    return false;
  }

  isSyncing = true;
  hasPendingSync = false;

  const runCoordination = async () => {
    let finalResult = false;
    try {
      finalResult = await executeSyncRun(toas);
      while (hasPendingSync && (await EvaluationDataSend())) {
        hasPendingSync = false;
        finalResult = await executeSyncRun(false);
      }
      return finalResult;
    } finally {
      isSyncing = false;
      hasPendingSync = false;
      activeSyncPromise = null;
      eventBus.emit(EVENTS.SYNC_COMPLETED);
    }
  };

  activeSyncPromise = runCoordination();

  try {
    const res = await activeSyncPromise;
    callLoading(res);
    return res;
  } catch (err) {
    console.log('SyncWithSupabase error:', err);
    callLoading(false);
    return false;
  }
};

/**
 * Ejecuta un ciclo de sincronizacion (Ventas -> Pagos -> Movimientos -> Caja)
 */
const executeSyncRun = async (toas) => {
  try {
    const state = await NetInfo.fetch();
    console.log('Se ejecuta ciclo de sincronizacion');

    if (!state.isConnected) {
      toas && Toast.show({
        text1: 'Sin senal de internet',
        text2: 'Tus datos siguen guardados seguros en el telefono'
      });
      return false;
    }

    // 1. Obtener y renovar sesión de forma segura y transparente
    const session = await ensureAuthenticatedSession();
    if (!session?.user?.id) {
      console.warn('SyncWithSupabase: Sesión expirada o no autenticado.');
      toas && Toast.show({
        type: 'error',
        text1: 'Sesión expirada',
        text2: 'No fue posible autenticar con el servidor. Inicia sesión nuevamente.',
      });
      return false;
    }

    // Validar si la cuenta del usuario esta inhabilitada
    const { data: profCheck } = await supabase
      .from('profiles')
      .select('activo')
      .eq('id', session.user.id)
      .maybeSingle();

    if (profCheck && profCheck.activo === false) {
      console.warn('SyncWithSupabase: Usuario inhabilitado. No puede sincronizar.');
      toas && Toast.show({
        text1: 'Cuenta inhabilitada',
        text2: 'Tu cuenta ha sido inhabilitada por el administrador',
        type: 'error'
      });
      return false;
    }

    // Reiniciar colecciones del lote
    globalSyncCollection = [];
    idCounter = -1;
    idMapping.clear();

    // 1. Enviar ventas pendientes
    const ventasResult = await SendVentas();

    // 2. Enviar pagos locales pendientes
    await SendPay();

    // 3. Enviar movimientos locales de caja
    await SendMovimientos();

    // 3.1. Enviar trazabilidad y auditorías de movimientos pendientes (Requisito 6)
    try {
      await SendMovementAudits();
    } catch (eAudit) {
      console.log('SendMovementAudits error:', eAudit);
    }

    // 4. Enviar lote recolectado
    const collectedResult = await sendCollectedItems(session);

    // 5. Sincronizar caja activa y movimientos
    try {
      await SyncCajaAndMovimientos();
    } catch (eCaja) {
      console.log('SyncCajaAndMovimientos error en SyncWithSupabase:', eCaja);
    }

    // 5.1 Sincronizar archivos multimedia y evidencias pendientes
    try {
      await syncPendingEvidencias();
    } catch (eEvi) {
      console.log('syncPendingEvidencias error:', eEvi);
    }

    // 5.2 Sincronizar conceptos parametrizados desde la base de datos
    try {
      await syncConcepts();
    } catch (eCon) {
      console.log('syncConcepts error:', eCon);
    }

    // Evaluación veraz de resultados para Toast (Requisito 3)
    const totalSynced = (ventasResult.syncedCount || 0) + (collectedResult.syncedCount || 0);
    const allErrors = [...(ventasResult.errors || []), ...(collectedResult.errors || [])];

    if (allErrors.length === 0) {
      if (totalSynced > 0) {
        toas && Toast.show({
          text1: '¡Sincronización exitosa!',
          text2: `Se enviaron ${totalSynced} registro(s) al sistema`,
        });
      } else {
        toas && Toast.show({
          text1: 'Todo al día',
          text2: 'No tienes operaciones pendientes por enviar',
        });
      }
      return true;
    } else {
      if (totalSynced > 0) {
        toas && Toast.show({
          type: 'info',
          text1: 'Sincronización parcial',
          text2: `Se enviaron ${totalSynced} registro(s), pero ${allErrors.length} operación(es) fallaron.`,
        });
      } else {
        const firstErr = allErrors[0]?.message || allErrors[0] || 'Error al sincronizar con el servidor';
        toas && Toast.show({
          type: 'error',
          text1: 'Error de sincronización',
          text2: String(firstErr).slice(0, 100),
        });
      }
      return false;
    }
  } catch (e) {
    console.log('executeSyncRun error:', e);
    toas && Toast.show({
      type: 'error',
      text1: 'Error de sincronización',
      text2: e.message || String(e),
    });
    return false;
  }
};

/**
 * Sincroniza ventas guardadas offline (ventas_pendientes)
 */
const SendVentas = async () => {
  const db = await getDbConnection();
  const resultSummary = { syncedCount: 0, errors: [] };

  try {
    await db.executeSql(`CREATE TABLE IF NOT EXISTS ventas_pendientes (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      temp_id TEXT UNIQUE,
      payload TEXT,
      estado TEXT DEFAULT 'pendiente',
      created_at TEXT
    )`);
    await db.executeSql(`UPDATE ventas_pendientes SET estado = 'pendiente' WHERE estado = 'enviando'`);

    const pending = await getData(db, `SELECT * FROM ventas_pendientes WHERE estado = 'pendiente' ORDER BY id ASC`);
    if (!pending || pending.length === 0) return resultSummary;

    for (const item of pending) {
      let payload;
      try {
        payload = typeof item.payload === 'string' ? JSON.parse(item.payload) : item.payload;
      } catch (e) {
        console.log('Error parseando payload de venta pendiente:', e);
        continue;
      }

      await db.executeSql(`UPDATE ventas_pendientes SET estado = 'enviando' WHERE id = ?`, [item.id]);

      // UUID determinista para idempotencia matemática contra reintentos (Requisito 3)
      const localSaleUuid = `00000000-0000-4000-7000-${Math.abs(Number(item.temp_id) || item.id || 1).toString(16).padStart(12, '0')}`;

      try {
        let rpcRes = await supabase.rpc('create_sale', {
          nombre: payload.nombre,
          apellido: payload.apellido || '',
          alias: payload.alias || '',
          email: payload.email || '',
          telefono: payload.telefono || '',
          direccion: payload.direccion || '',
          documento: payload.documento || '',
          monto: parseFloat(payload.monto),
          vendedor_id: payload.vendedor_id,
          caja_id: payload.caja_id,
          plazo_id: parseInt(payload.plazo_id, 10),
          interes_id: parseInt(payload.interes_id, 10),
          client_uuid: localSaleUuid,
          latitud: payload.latitud != null ? parseFloat(payload.latitud) : null,
          longitud: payload.longitud != null ? parseFloat(payload.longitud) : null,
          previous_invoice_id: payload.previous_invoice_id || null,
          fecha: payload.fecha || payload.created_at || null,
          periodicidad: payload.periodicidad || 'diario',
          num_cuotas: payload.num_cuotas ? parseInt(payload.num_cuotas, 10) : null,
          tasa_interes: payload.tasa_interes != null ? parseFloat(payload.tasa_interes) : null,
          pago_adelantado: !!payload.pago_adelantado,
          foto_documento: payload.foto_documento || null,
          currency_code: payload.currency_code || 'COP',
        });

        // Compatibilidad retroactiva si la base de datos remota aún tiene la versión previa de RPC (PGRST202)
        if (rpcRes.error && rpcRes.error.code === 'PGRST202') {
          console.log('create_sale: Firma extendida no encontrada en Supabase (PGRST202). Reintentando con firma estándar de 17 parámetros.');
          rpcRes = await supabase.rpc('create_sale', {
            nombre: payload.nombre,
            apellido: payload.apellido || '',
            alias: payload.alias || '',
            email: payload.email || '',
            telefono: payload.telefono || '',
            direccion: payload.direccion || '',
            documento: payload.documento || '',
            monto: parseFloat(payload.monto),
            vendedor_id: payload.vendedor_id,
            caja_id: payload.caja_id,
            plazo_id: parseInt(payload.plazo_id, 10),
            interes_id: parseInt(payload.interes_id, 10),
            client_uuid: localSaleUuid,
            latitud: payload.latitud != null ? parseFloat(payload.latitud) : null,
            longitud: payload.longitud != null ? parseFloat(payload.longitud) : null,
            previous_invoice_id: payload.previous_invoice_id || null,
            fecha: payload.fecha || payload.created_at || null,
          });
        }

        if (rpcRes.error) throw rpcRes.error;
        const result = rpcRes.data;

        const remoteInvoiceId = result.id_factura;
        console.log("Venta offline sincronizada con éxito. Factura remota:", remoteInvoiceId);

        // Marcar venta_pendiente como sincronizada
        await db.executeSql(`UPDATE ventas_pendientes SET estado = 'sincronizado' WHERE id = ?`, [item.id]);

        // Actualizar factura local preservando su estado comercial tramitado ('actualizado')
        await db.executeSql(`UPDATE facturas SET id = ? WHERE id = ?`, [String(remoteInvoiceId), String(item.temp_id)]);

        // Si se realizaron pagos o detalles locales para esa factura mientras estaba offline:
        await db.executeSql(`UPDATE pagos SET idFactura = ? WHERE idFactura = ?`, [String(remoteInvoiceId), String(item.temp_id)]);
        await db.executeSql(`UPDATE detallesCaja SET facturaId = ? WHERE facturaId = ?`, [String(remoteInvoiceId), String(item.temp_id)]);

        // Actualizar el movimiento de venta local (temp_id - 1) para reemplazar el id negativo con el id remoto/sincronizado
        const localSaleMovId = Number(item.temp_id) - 1;
        const newMovId = result && result.id_movimiento ? String(result.id_movimiento) : `sync_sale_${remoteInvoiceId}`;
        try {
          await db.executeSql(
            `UPDATE movimientos SET id = ?, estadoMovil = 'sincronizado', idFactura = ? WHERE id = ? OR id = ?`,
            [newMovId, String(remoteInvoiceId), localSaleMovId, String(localSaleMovId)]
          );
        } catch (errMovSync) {
          console.log('Error actualizando id de movimiento venta tras sync:', errMovSync);
        }

        // Reconciliar e incorporar cuotas remotas a SQLite (Requisito 11)
        try {
          const { data: serverCuotas, error: eCuotas } = await supabase
            .from('cuotas')
            .select('id, numero, fecha_vencimiento, monto, estado, monto_pagado')
            .eq('invoice_id', remoteInvoiceId)
            .order('numero', { ascending: true });

          if (!eCuotas && serverCuotas && serverCuotas.length > 0) {
            await db.executeSql(`DELETE FROM cuotas WHERE invoice_id = ? OR invoice_id = ?`, [String(item.temp_id), String(remoteInvoiceId)]);
            for (const sc of serverCuotas) {
              await db.executeSql(
                `INSERT OR REPLACE INTO cuotas (id, invoice_id, numero, fecha_vencimiento, monto, estado, monto_pagado)
                 VALUES (?, ?, ?, ?, ?, ?, ?)`,
                [String(sc.id), String(remoteInvoiceId), sc.numero, sc.fecha_vencimiento, Number(sc.monto), sc.estado || 'pendiente', Number(sc.monto_pagado || 0)]
              );
            }
          } else {
            await db.executeSql(`UPDATE cuotas SET invoice_id = ? WHERE invoice_id = ?`, [String(remoteInvoiceId), String(item.temp_id)]);
          }
        } catch (errCuotas) {
          console.log('Error reconciliando cuotas en SendVentas:', errCuotas);
          await db.executeSql(`UPDATE cuotas SET invoice_id = ? WHERE invoice_id = ?`, [String(remoteInvoiceId), String(item.temp_id)]);
        }

        resultSummary.syncedCount++;
      } catch (saleErr) {
        console.log(`Error enviando venta pendiente ${item.id}:`, saleErr);
        await db.executeSql(`UPDATE ventas_pendientes SET estado = 'pendiente' WHERE id = ?`, [item.id]);
        resultSummary.errors.push(saleErr);
      }
    }
  } catch (err) {
    console.log('SendVentas error:', err);
    resultSummary.errors.push(err);
  }
  return resultSummary;
};

/**
 * Prepara pagos pendientes locales
 */
const SendPay = async () => {
  const db = await getDbConnection();
  await db.executeSql(`UPDATE pagos SET estadoMovil = 'actualizado' WHERE estadoMovil = 'enviando'`);

  // Auto-recuperación de pagos locales que quedaron falsamente marcados como 'sincronizado'
  // pero que NO existen en Supabase (por ejemplo, interceptados erróneamente por monto coincidente)
  try {
    const suspectPagos = await getData(
      db,
      `SELECT id, idFactura, valor, tipo, client_uuid, sync_id FROM pagos 
       WHERE (CAST(id AS INTEGER) < 0 OR id LIKE '-%') 
         AND id NOT LIKE 'adv_%'
         AND (tipo IS NULL OR tipo != 'pago_adelantado')
         AND estadoMovil = 'sincronizado'`
    );
    if (suspectPagos && suspectPagos.length > 0) {
      for (const sp of suspectPagos) {
        let isRealInSupabase = false;
        let realSupabaseId = null;

        // 1. Validar por client_uuid único
        if (sp.client_uuid) {
          const { data: matchUuid } = await supabase
            .from('payments')
            .select('id')
            .eq('client_uuid', sp.client_uuid)
            .maybeSingle();
          if (matchUuid?.id) {
            isRealInSupabase = true;
            realSupabaseId = matchUuid.id;
          }
        }

        // 2. Si tenía sync_id (UUID remoto), validar que corresponda estrictamente a este client_uuid
        if (!isRealInSupabase && sp.sync_id && sp.sync_id.includes('-')) {
          const { data: matchId } = await supabase
            .from('payments')
            .select('id, client_uuid')
            .eq('id', sp.sync_id)
            .maybeSingle();
          if (matchId?.id && sp.client_uuid && matchId.client_uuid === sp.client_uuid) {
            isRealInSupabase = true;
            realSupabaseId = matchId.id;
          }
        }

        if (!isRealInSupabase) {
          // Falso positivo: el pago nunca llegó a Supabase.
          // Lo rearmamos como 'actualizado' para que se envíe inmediatamente.
          const freshUuid = sp.client_uuid || (typeof generateUUID === 'function' ? generateUUID() : null);
          await db.executeSql(
            `UPDATE pagos SET estadoMovil = 'actualizado', client_uuid = ?, sync_id = NULL WHERE id = ?`,
            [freshUuid, sp.id]
          );
          await db.executeSql(
            `UPDATE movimientos SET estadoMovil = 'actualizado' WHERE id = ?`,
            [sp.id]
          );
          await db.executeSql(
            `UPDATE facturas SET estadoMovil = 'actualizado' WHERE id = ?`,
            [sp.idFactura]
          );
          console.log(`[Sync] Pago local ${sp.id} ($${sp.valor}) recuperado y rearmado para envío a Supabase.`);
        } else if (sp.sync_id !== realSupabaseId) {
          await db.executeSql(`UPDATE pagos SET sync_id = ? WHERE id = ?`, [realSupabaseId, sp.id]);
        }
      }
    }
  } catch (errOrphan) {
    console.log('Error verificando pagos locales huérfanos:', errOrphan);
  }

  const pagos = await getData(db, `SELECT * FROM pagos WHERE estadoMovil = 'actualizado' ORDER BY horaDispositivo ASC`);
  if (!pagos || pagos.length === 0) return true;

  for (const p of pagos) {
    await db.executeSql(`UPDATE pagos SET estadoMovil = 'enviando' WHERE id = ?`, [p.id]);
    const pUuid = p.client_uuid || (typeof generateUUID === 'function' ? generateUUID() : null);
    if (!p.client_uuid && pUuid) {
      try { await db.executeSql(`UPDATE pagos SET client_uuid = ? WHERE id = ?`, [pUuid, p.id]); } catch { }
    }
    const payload = {
      id: p.id,
      client_uuid: pUuid,
      detalle: {
        tipo: p.tipo,
        valor: parseFloat(p.valor),
        hora_dispositivo: p.horaDispositivo,
        latitud: p.latitud,
        longitud: p.longitud,
        idFactura: p.idFactura,
        descripcion: p.descripcion || '',
        secuencia_pago: p.secuencia_pago,
        client_uuid: pUuid,
        currency_code: p.currency_code || null,
      },
    };
    addToSyncCollection(payload, p.id, 'payment');
  }
  return true;
};

/**
 * Prepara movimientos de caja pendientes locales (creaciones y modificaciones)
 */
const SendMovimientos = async () => {
  const db = await getDbConnection();
  await db.executeSql(`UPDATE movimientos SET estadoMovil = 'actualizado' WHERE estadoMovil = 'enviando'`);

  const movs = await getData(
    db,
    `SELECT * FROM movimientos 
     WHERE estadoMovil = 'actualizado' 
       AND (idFactura IS NULL OR idFactura = '' OR tipo NOT IN ('pago', 'nopago'))
     ORDER BY COALESCE(horaDispositivo, fecha) ASC`
  );
  if (!movs || movs.length === 0) return true;

  for (const m of movs) {
    await db.executeSql(`UPDATE movimientos SET estadoMovil = 'enviando' WHERE id = ?`, [m.id]);
    const valNum = parseFloat(m.monto != null ? m.monto : m.valor) || 0;
    const payload = {
      id: m.id,
      detalle: {
        tipo: m.tipo,
        valor: valNum,
        hora_dispositivo: m.horaDispositivo || m.fecha,
        latitud: m.latitud,
        longitud: m.longitud,
        descripcion: m.descripcion || '',
        idCaja: m.idCaja || m.caja_id,
        concepto_id: m.concepto_id || null,
        evidencia_path: m.evidencia_path || null,
        currency_code: m.currency_code || null,
      },
    };
    addToSyncCollection(payload, m.id, 'movimiento');
  }
  return true;
};

const addToSyncCollection = (item, originalId, type) => {
  const tempId = idCounter--;
  const syncKey = `${type}_${originalId}`;
  item._syncKey = syncKey;
  item._syncType = type;
  const info = { originalId, type, idFactura: item.detalle?.idFactura };
  idMapping.set(syncKey, info);
  idMapping.set(originalId, info);
  idMapping.set(String(originalId), info);
  if (typeof originalId === 'string' && !isNaN(Number(originalId))) {
    idMapping.set(Number(originalId), info);
  }
  globalSyncCollection.push(item);
  return tempId;
};

/**
 * Envia la coleccion de pagos y movimientos a Supabase
 */
const sendCollectedItems = async (sessionParam = null) => {
  const resultSummary = { syncedCount: 0, errors: [] };
  if (globalSyncCollection.length === 0) {
    return resultSummary;
  }

  try {
    const session = sessionParam || (await ensureAuthenticatedSession());
    if (!session?.user?.id) throw new Error('No autenticado');
    const db = await getDbConnection();

    const results = [];
    const routeOrdersToSync = [];
    for (const item of globalSyncCollection) {
      const mapping = (item._syncKey ? idMapping.get(item._syncKey) : null) || idMapping.get(item.id) || { type: item._syncType || 'payment' };
      try {
        if (mapping.type === 'payment' || item._syncType === 'payment') {
          let clientId = null;
          let cajaId = null;
          try {
            const { data: inv } = await supabase.from('invoice').select('client_id').eq('id', item.detalle.idFactura).single();
            clientId = inv?.client_id || null;
          } catch { }
          if (!clientId) {
            try {
              const f = await getData(db, `SELECT partnerId FROM facturas WHERE id = ?`, [item.detalle.idFactura]);
              clientId = f?.[0]?.partnerId || null;
            } catch { }
          }
          try {
            const { data: caja } = await supabase.from('cajas').select('id').eq('usuario_id', session.user.id).eq('estado', 'abierta').order('fecha_apertura', { ascending: false }).limit(1).maybeSingle();
            cajaId = caja?.id || null;
          } catch { }
          if (!cajaId) {
            try {
              const { getCajaActual } = require('../services/cajaService');
              const c = await getCajaActual();
              cajaId = c?.id || null;
            } catch { }
          }

          if (!clientId) throw new Error('No se pudo obtener client_id de la factura');
          if (!cajaId) throw new Error('No hay caja abierta para el usuario');

          const localPaymentUuid = item.detalle?.client_uuid || item.client_uuid || (typeof generateUUID === 'function' ? generateUUID() : `00000000-0000-4000-8000-${Math.abs(Number(item.id) || 1).toString(16).padStart(12, '0')}`);
          const pDate = new Date().toISOString().slice(0, 10);

          if (item.detalle.tipo === 'nopago' || Number(item.detalle.valor) === 0) {
            const { data: rpcId, error: rpcErr } = await supabase.rpc('create_payment', {
              p_invoice_id: item.detalle.idFactura,
              p_client_id: clientId,
              p_amount: 0,
              p_payment_date: pDate,
              p_method: 'nopago',
              p_caja_id: cajaId,
              p_client_uuid: localPaymentUuid,
            });
            if (rpcErr) throw rpcErr;
            if (Number(item.detalle?.secuencia_pago) > 0 && item.detalle?.idFactura) {
              routeOrdersToSync.push({ id: String(item.detalle.idFactura), orden: Number(item.detalle.secuencia_pago) });
            }
            results.push({ idv: item.id, idn: rpcId, ok: true, syncKey: item._syncKey, type: 'payment', factura: item.detalle.idFactura });
            continue;
          }

          const valNum = parseFloat(item.detalle.valor) || 0;
          const pMethod = item.detalle.tipo === 'parcial' ? 'parcial' : 'cash';

          const { data, error } = await supabase.rpc('create_payment', {
            p_invoice_id: item.detalle.idFactura,
            p_client_id: clientId,
            p_amount: valNum,
            p_payment_date: pDate,
            p_method: pMethod,
            p_caja_id: cajaId,
            p_client_uuid: localPaymentUuid,
          });

          console.log(" Payment synced: ", data, error);

          if (error) throw error;
          if (Number(item.detalle?.secuencia_pago) > 0 && item.detalle?.idFactura) {
            routeOrdersToSync.push({ id: String(item.detalle.idFactura), orden: Number(item.detalle.secuencia_pago) });
          }
          results.push({ idv: item.id, idn: data, ok: true, syncKey: item._syncKey, type: 'payment', factura: item.detalle.idFactura });
        } else if (mapping.type === 'movimiento') {
          let targetCajaId = item.detalle.idCaja || null;
          if (targetCajaId) {
            try {
              const { data: cCheck } = await supabase.from('cajas').select('id, estado').eq('id', targetCajaId).maybeSingle();
              if (!cCheck || cCheck.estado !== 'abierta') {
                targetCajaId = null;
              }
            } catch { }
          }
          if (!targetCajaId) {
            const { data: caja } = await supabase.from('cajas').select('id').eq('usuario_id', session.user.id).eq('estado', 'abierta').order('fecha_apertura', { ascending: false }).limit(1).maybeSingle();
            targetCajaId = caja?.id || null;
          }
          if (!targetCajaId) throw new Error('No hay caja abierta para registrar el movimiento');
          const valNum = parseFloat(item.detalle.valor) || 0;

          // Distinguir creación nueva (id negativo local) vs edición de movimiento remoto existente
          const isNegativeTemp = typeof item.id === 'number' ? item.id < 0 : (String(item.id).startsWith('-') || String(item.id).startsWith('temp-'));

          if (isNegativeTemp) {
            const localMovUuid = `00000000-0000-4000-9000-${Math.abs(Number(item.id) || 1).toString(16).padStart(12, '0')}`;
            let { data: mv, error } = await supabase.rpc('rpc_create_cash_movement', {
              p_caja_id: targetCajaId,
              p_tipo: item.detalle.tipo,
              p_descripcion: item.detalle.descripcion || 'Movimiento de caja',
              p_monto: valNum,
              p_client_uuid: localMovUuid,
              p_fecha: item.detalle.hora_dispositivo || null,
              p_concepto_id: item.detalle.concepto_id || null,
              p_evidencia_path: item.detalle.evidencia_path || null,
            });

            // Compatibilidad retroactiva si la base de datos remota aún tiene la versión previa de RPC (PGRST202)
            if (error && error.code === 'PGRST202') {
              console.log('rpc_create_cash_movement: Firma con concepto/evidencia no encontrada en Supabase (PGRST202). Reintentando con firma estándar de 6 parámetros.');
              const legacyRes = await supabase.rpc('rpc_create_cash_movement', {
                p_caja_id: targetCajaId,
                p_tipo: item.detalle.tipo,
                p_descripcion: item.detalle.descripcion || 'Movimiento de caja',
                p_monto: valNum,
                p_client_uuid: localMovUuid,
                p_fecha: item.detalle.hora_dispositivo || null,
              });
              mv = legacyRes.data;
              error = legacyRes.error;
            }

            if (error) throw error;
            results.push({ idv: item.id, idn: mv?.id || item.id, ok: true, syncKey: item._syncKey, type: 'movimiento' });
          } else {
            // Edición de movimiento existente sin crear duplicados (Requisitos 3, 6)
            let pendingAudit = null;
            try {
              const auditRows = await getData(
                db,
                `SELECT * FROM movimientos_audit WHERE movement_id = ? AND estadoMovil = 'pendiente' ORDER BY id DESC LIMIT 1`,
                [String(item.id)]
              );
              if (auditRows && auditRows.length > 0) {
                pendingAudit = auditRows[0];
              }
            } catch { }

            const auditId = pendingAudit?.audit_uuid || null;
            const auditMotivo = pendingAudit?.motivo || 'Edición de movimiento';
            const auditFecha = pendingAudit?.fecha || null;

            const { data: mv, error } = await supabase.rpc('rpc_update_cash_movement', {
              p_movement_id: item.id,
              p_descripcion: item.detalle.descripcion || 'Movimiento de caja',
              p_monto: valNum,
              p_tipo: item.detalle.tipo || null,
              p_motivo: auditMotivo,
              p_audit_id: auditId,
              p_created_at: auditFecha,
            });
            if (error) throw error;

            if (pendingAudit?.id) {
              try {
                await db.executeSql(
                  `UPDATE movimientos_audit SET estadoMovil = 'sincronizado' WHERE id = ?`,
                  [pendingAudit.id]
                );
              } catch { }
            }

            results.push({ idv: item.id, idn: item.id, ok: true });
          }
        }
      } catch (err) {
        const msg = err.message || String(err);
        const details = err.details ? ` ${err.details}` : '';
        const hint = err.hint ? ` (${err.hint})` : '';
        const fullMsg = `${msg}${details}${hint}`;
        console.log('sync item error', item.id, fullMsg, err);
        results.push({ idv: item.id, error: fullMsg, raw: err, factura: item.detalle.idFactura, monto: item.detalle.valor });
      }
    }

    const okItems = results.filter(r => r.ok);
    const errItems = results.filter(r => r.error);

    if (okItems.length > 0) {
      await processResponseAndUpdateTables(okItems);
      resultSummary.syncedCount = okItems.length;
    }
    if (routeOrdersToSync.length > 0) {
      try {
        await supabase.rpc('rpc_set_invoices_orden_ruta', { p_orders: routeOrdersToSync });
      } catch (eOrd) {
        console.log('rpc_set_invoices_orden_ruta sync skipped/error:', eOrd?.message || eOrd);
      }
    }

    if (errItems.length > 0) {
      resultSummary.errors = errItems;
      for (const er of errItems) {
        if (er.error.includes('excede el saldo') || er.error.includes('FACTURA_PAGADA') || er.error.includes('completamente pagada')) {
          try {
            await db.executeSql(`UPDATE pagos SET estadoMovil = 'error_sync' WHERE id = ?`, [er.idv]);
            try {
              const { data: inv } = await supabase.from('invoice').select('saldo').eq('id', er.factura).single();
              if (inv) await db.executeSql(`UPDATE facturas SET saldo = ? WHERE id = ?`, [inv.saldo, er.factura]);
            } catch { }
          } catch { }
        } else {
          try {
            await db.executeSql(`UPDATE pagos SET estadoMovil = 'actualizado' WHERE id = ? AND estadoMovil = 'enviando'`, [er.idv]);
            await db.executeSql(`UPDATE movimientos SET estadoMovil = 'actualizado' WHERE id = ? AND estadoMovil = 'enviando'`, [er.idv]);
          } catch { }
        }
      }
      globalSyncCollection = errItems.map(e => ({ id: e.idv, detalle: { idFactura: e.factura, valor: e.monto }, _error: e.error }));
      const newMap = new Map();
      for (const er of errItems) {
        const old = idMapping.get(er.idv);
        if (old) newMap.set(er.idv, old);
      }
      idMapping = newMap;
    } else {
      globalSyncCollection = [];
      idMapping.clear();
      idCounter = -1;
    }
  } catch (e) {
    console.log('sendCollectedItems fatal error', e);
    resultSummary.errors.push(e);
  }
  return resultSummary;
};

/**
 * Actualiza los registros locales de SQLite a 'sincronizado'
 */
const processResponseAndUpdateTables = async (response) => {
  const db = await getDbConnection();
  for (const item of response) {
    const mapping = (item.syncKey ? idMapping.get(item.syncKey) : null)
      || idMapping.get(item.idv)
      || idMapping.get(String(item.idv))
      || (typeof item.idv === 'string' && !isNaN(Number(item.idv)) ? idMapping.get(Number(item.idv)) : null)
      || (item.type ? { type: item.type } : null);
    if (!mapping) continue;
    if (mapping.type === 'payment' || item.type === 'payment') {
      const facturaId = mapping.idFactura || item.factura;
      try {
        await db.executeSql(
          `UPDATE pagos SET estadoMovil = 'sincronizado' WHERE id = ? OR id = '' || ?`,
          [item.idv, item.idv]
        );
      } catch (err) {
        console.log('Error updating pagos sincronizado:', err);
        try { await updateData(db, 'pagos', { id: item.idv, estadoMovil: 'sincronizado' }); } catch { }
      }
      try {
        await db.executeSql(
          `UPDATE detallesCaja SET estado = 'sincronizado' WHERE id = ? OR id = '' || ?`,
          [item.idv, item.idv]
        );
      } catch { }

      try {
        await db.executeSql(
          `UPDATE movimientos SET estadoMovil = 'sincronizado' WHERE id = ? OR id = '' || ? OR (idFactura = ? AND tipo IN ('pago', 'nopago'))`,
          [item.idv, item.idv, facturaId || '']
        );
      } catch { }

      try {
        if (item.idn) {
          await db.executeSql(`UPDATE pagos SET sync_id = ? WHERE id = ? OR id = '' || ?`, [String(item.idn), item.idv, item.idv]);
        }
      } catch (eSyncId) {
        console.log('Error setting sync_id:', eSyncId);
      }

      if (facturaId) {
        try {
          const { data: remoteCuotas } = await supabase
            .from('cuotas')
            .select('id, numero, fecha_vencimiento, monto, estado, monto_pagado')
            .eq('invoice_id', facturaId)
            .order('numero', { ascending: true });
          if (remoteCuotas && remoteCuotas.length > 0) {
            for (const rc of remoteCuotas) {
              await db.executeSql(
                `INSERT OR REPLACE INTO cuotas (id, invoice_id, numero, fecha_vencimiento, monto, estado, monto_pagado)
                 VALUES (?, ?, ?, ?, ?, ?, ?)`,
                [String(rc.id), String(facturaId), rc.numero, rc.fecha_vencimiento, Number(rc.monto), rc.estado || 'pendiente', Number(rc.monto_pagado || 0)]
              );
            }
          }
        } catch (errSyncCuotas) {
          console.log('Error refrescando cuotas en SQLite tras sincronizar pago:', errSyncCuotas);
        }
      }
    } else if (mapping.type === 'movimiento') {
      try {
        if (item.idn && String(item.idn) !== String(item.idv)) {
          await db.executeSql(
            `UPDATE movimientos SET id = ?, estadoMovil = 'sincronizado' WHERE id = ? OR id = '' || ?`,
            [String(item.idn), item.idv, item.idv]
          );
        } else {
          await db.executeSql(
            `UPDATE movimientos SET estadoMovil = 'sincronizado' WHERE id = ? OR id = '' || ?`,
            [item.idv, item.idv]
          );
        }
      } catch (errMov) {
        console.log('Error updating movimiento local sincronizado:', errMov);
        try {
          await db.executeSql(
            `UPDATE movimientos SET estadoMovil = 'sincronizado' WHERE id = ? OR id = '' || ?`,
            [item.idv, item.idv]
          );
        } catch { }
      }
    }
  }
};

/**
 * Descarga y sincroniza la caja activa del usuario y su historial
 */
/**
 * Sincroniza registros de auditoría de movimientos pendientes generados offline (Requisito 6)
 */
const SendMovementAudits = async () => {
  try {
    const db = await getDbConnection();
    const audits = await getData(
      db,
      `SELECT * FROM movimientos_audit WHERE estadoMovil = 'pendiente' ORDER BY id ASC LIMIT 50`
    );
    if (!audits || audits.length === 0) return;

    for (const a of audits) {
      if (!a.movement_id || String(a.movement_id).startsWith('-')) {
        continue;
      }
      try {
        const { error } = await supabase.rpc('rpc_sync_movement_audit', {
          p_movement_id: a.movement_id,
          p_tipo_anterior: a.tipo_anterior,
          p_tipo_nuevo: a.tipo_nuevo,
          p_monto_anterior: Number(a.monto_anterior || 0),
          p_monto_nuevo: Number(a.monto_nuevo || 0),
          p_motivo: a.motivo || 'Edición de movimiento',
          p_origen: a.origen || 'app_movil',
          p_created_at: a.fecha || null,
          p_audit_id: a.audit_uuid || null,
        });
        if (!error) {
          await db.executeSql(`UPDATE movimientos_audit SET estadoMovil = 'sincronizado' WHERE id = ?`, [a.id]);
        }
      } catch (errSyncAudit) {
        console.log('Error sincronizando auditoria individual:', errSyncAudit);
      }
    }
  } catch (err) {
    console.log('SendMovementAudits error:', err);
  }
};

export const SyncCajaAndMovimientos = async () => {
  try {
    const session = await ensureAuthenticatedSession();
    if (!session?.user?.id) return;
    const userId = session.user.id;
    const db = await getDbConnection();

    // 1. Obtener / auto-transicionar la caja activa del usuario en Supabase con JIT
    let caja = null;
    let cajaErr = null;
    try {
      const { getDeviceTimezone } = require('../services/cajaService');
      const tz = getDeviceTimezone();
      const { data: jitData, error: jitErr } = await supabase.rpc('rpc_check_or_open_caja', {
        p_user_id: userId,
        p_timezone: tz,
      });
      if (!jitErr && jitData?.success && jitData?.caja) {
        caja = jitData.caja;
      }
    } catch (eJit) {
      console.log('SyncCajaAndMovimientos JIT fallback:', eJit);
    }

    if (!caja) {
      const res = await supabase
        .from('cajas')
        .select('*')
        .eq('usuario_id', userId)
        .eq('estado', 'abierta')
        .order('fecha_apertura', { ascending: false })
        .limit(1)
        .maybeSingle();
      caja = res.data;
      cajaErr = res.error;
    }

    if (!cajaErr && caja) {
      await saveCajaLocal(db, caja, userId);

      // 2. Descargar todos los movimientos de esta caja desde Supabase
      const { data: movements, error: movErr } = await supabase
        .from('cash_movements')
        .select('*')
        .eq('caja_id', caja.id)
        .order('fecha', { ascending: false });

      if (!movErr && Array.isArray(movements)) {
        // Reconciliar SQLite: eliminar movimientos sincronizados que ya no existan en Supabase (ej. ventas anuladas)
        try {
          const remoteIds = movements.map(m => String(m.id));
          if (remoteIds.length > 0) {
            const placeholders = remoteIds.map(() => '?').join(',');
            await db.executeSql(
              `DELETE FROM movimientos WHERE (idCaja = ? OR caja_id = ?) AND estadoMovil = 'sincronizado' AND id NOT IN (${placeholders})`,
              [String(caja.id), String(caja.id), ...remoteIds]
            );
          } else {
            await db.executeSql(
              `DELETE FROM movimientos WHERE (idCaja = ? OR caja_id = ?) AND estadoMovil = 'sincronizado'`,
              [String(caja.id), String(caja.id)]
            );
          }
        } catch (eCleanMov) {
          console.log('Error reconciliando movimientos eliminados en SQLite:', eCleanMov);
        }

        for (const m of movements) {
          await saveMovimientoLocal(db, m, caja.id, 'sincronizado');
        }

        // Limpiar cualquier movimiento local temporal ya sincronizado
        for (const m of movements) {
          try {
            await db.executeSql(
              `DELETE FROM movimientos WHERE id < 0 AND (idCaja = ? OR caja_id = ?) AND tipo = ? AND monto = ? AND descripcion = ?`,
              [String(caja.id), String(caja.id), m.tipo, Number(m.monto), m.descripcion || '']
            );
          } catch { }
        }
      }
    } else if (!cajaErr && !caja) {
      try {
        await db.executeSql(`UPDATE cajas SET estado = 'cerrada' WHERE usuario_id = ?`, [userId]);
      } catch { }
    }

    // 3. Cachear historial de las ultimas 20 cajas para uso offline
    try {
      const { data: historialCajas } = await supabase
        .from('cajas')
        .select('id, estado, saldo_inicial, saldo_final, fecha_apertura, fecha_cierre, usuario_id')
        .eq('usuario_id', userId)
        .order('fecha_apertura', { ascending: false })
        .limit(20);

      if (historialCajas && historialCajas.length > 0) {
        for (const hc of historialCajas) {
          await saveCajaLocal(db, hc, userId);
        }
      }
    } catch (eHist) {
      console.log('Error cacheando historial de cajas:', eHist);
    }
  } catch (err) {
    console.log('SyncCajaAndMovimientos error:', err);
  }
};

/**
 * Sincroniza conceptos parametrizados desde la BD Supabase hacia SQLite para funcionamiento offline
 */
export const syncConcepts = async () => {
  try {
    const { data: remoteConcepts, error } = await supabase
      .from('concepts')
      .select('id, tipo, valor, nombre, tipo_movimiento, activo, orden, organizacion_id')
      .order('orden', { ascending: true });

    if (!error && remoteConcepts && remoteConcepts.length > 0) {
      const db = await getDbConnection();
      await db.executeSql(`CREATE TABLE IF NOT EXISTS concepts (
        id INTEGER PRIMARY KEY,
        tipo TEXT,
        valor TEXT,
        nombre TEXT,
        tipo_movimiento TEXT,
        activo INTEGER DEFAULT 1,
        orden INTEGER DEFAULT 0,
        organizacion_id TEXT
      )`);
      for (const rc of remoteConcepts) {
        await db.executeSql(
          `INSERT OR REPLACE INTO concepts (id, tipo, valor, nombre, tipo_movimiento, activo, orden, organizacion_id)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            rc.id,
            rc.tipo || null,
            rc.valor || null,
            rc.nombre || rc.valor || '',
            rc.tipo_movimiento || rc.tipo || null,
            rc.activo === false ? 0 : 1,
            rc.orden || 0,
            rc.organizacion_id || null,
          ]
        );
      }
      console.log(`syncConcepts: ${remoteConcepts.length} conceptos parametrizados sincronizados localmente.`);
    }
  } catch (err) {
    console.log('syncConcepts error:', err);
  }
};
