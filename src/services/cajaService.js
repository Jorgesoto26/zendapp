import NetInfo from '@react-native-community/netinfo';
import { supabase, ensureAuthenticatedSession } from '../lib/supabase';
import { getDbConnection, getData } from '../database/db';
import { eventBus, EVENTS } from '../utils/eventBus';
import { formatCurrency } from '../utils/currency';

export const getDeviceTimezone = () => {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'America/Bogota';
  } catch {
    return 'America/Bogota';
  }
};

export async function computeCajaSaldo(db, caja) {
  if (!caja || !caja.id) return caja;
  try {
    const rows = await getData(
      db,
      `SELECT COALESCE(SUM(
        CASE
          WHEN tipo IN ('ingreso', 'pago') THEN monto
          WHEN tipo IN ('retiro', 'venta', 'renovacion', 'gasto') THEN -monto
          ELSE 0
        END
      ), 0) AS total_movs
      FROM movimientos
      WHERE (idCaja = ? OR caja_id = ?)`,
      [String(caja.id), String(caja.id)]
    );
    const saldoIni = Number(caja.saldo_inicial) || 0;
    const totalMovs = Number(rows?.[0]?.total_movs || 0);
    const saldoCalculado = saldoIni + totalMovs;

    return {
      ...caja,
      saldo_final: saldoCalculado,
    };
  } catch (e) {
    return caja;
  }
}

export async function resetTramitadosForNewCaja(db, currentCajaId = null) {
  try {
    if (currentCajaId) {
      await db.executeSql(
        `UPDATE facturas
         SET estadoMovil = 'pendiente', consecutivoTramitado = 0
         WHERE estadoMovil = 'actualizado'
           AND id NOT IN (
             SELECT DISTINCT idFactura FROM pagos
             WHERE idFactura IS NOT NULL
               AND (idCaja = ? OR estadoMovil IN ('actualizado', 'enviando'))
           )`,
        [String(currentCajaId)]
      );
    } else {
      await db.executeSql(
        `UPDATE facturas
         SET estadoMovil = 'pendiente', consecutivoTramitado = 0
         WHERE estadoMovil = 'actualizado'
           AND id NOT IN (
             SELECT DISTINCT idFactura FROM pagos
             WHERE idFactura IS NOT NULL
               AND estadoMovil IN ('actualizado', 'enviando')
           )`
      );
    }
    await db.executeSql(`CREATE TABLE IF NOT EXISTS consecutivoTramitado (id INTEGER PRIMARY KEY, valor INTEGER)`);
    const maxRows = await getData(
      db,
      `SELECT COALESCE(MAX(consecutivoTramitado), 0) AS maxC FROM facturas WHERE estadoMovil = 'actualizado'`
    );
    const nextBase = Number(maxRows?.[0]?.maxC || 0);
    await db.executeSql(`INSERT OR REPLACE INTO consecutivoTramitado (id, valor) VALUES (1, ?)`, [nextBase]);
  } catch (e) {
    console.log('resetTramitadosForNewCaja error:', e);
  }
}

export async function saveCajaLocal(db, caja, userId = null) {
  if (!caja || !caja.id) return;
  const uid = userId || caja.usuario_id || null;
  const fecha = caja.fecha_apertura || caja.fecha || new Date().toISOString();
  const estado = caja.estado || 'abierta';
  const saldoIni = Number(caja.saldo_inicial) || 0;
  // Si saldo_final es nulo (caja recién abierta), inicializar con saldo_inicial
  const saldoFin = caja.saldo_final != null ? Number(caja.saldo_final) : saldoIni;
  const fechaCierre = caja.fecha_cierre || null;
  const adminCajaId = caja.admin_caja_id || null;

  let isNewOpenCaja = false;
  if (estado === 'abierta') {
    try {
      const existing = await getData(db, `SELECT id, estado FROM cajas WHERE id = ? LIMIT 1`, [String(caja.id)]);
      if (!existing || existing.length === 0 || existing[0].estado !== 'abierta') {
        isNewOpenCaja = true;
      }
    } catch {}
  }

  try {
    await db.executeSql(
      `INSERT OR REPLACE INTO cajas (
        id, estado, saldo_inicial, saldo_final, fecha_apertura, fecha_cierre, usuario_id, fecha, admin_caja_id
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [String(caja.id), estado, saldoIni, saldoFin, fecha, fechaCierre, uid, fecha, adminCajaId]
    );

    // Si la caja actual está abierta, asegurar que cualquier caja anterior en SQLite quede como 'cerrada'
    if (estado === 'abierta') {
      try {
        if (uid) {
          await db.executeSql(
            `UPDATE cajas SET estado = 'cerrada' WHERE id <> ? AND (usuario_id = ? OR usuario_id IS NULL OR usuario_id = '')`,
            [String(caja.id), uid]
          );
        } else {
          await db.executeSql(
            `UPDATE cajas SET estado = 'cerrada' WHERE id <> ?`,
            [String(caja.id)]
          );
        }
      } catch (errClose) {
        console.log('Error actualizando cajas anteriores a cerrada en SQLite:', errClose);
      }

      if (isNewOpenCaja) {
        await resetTramitadosForNewCaja(db, String(caja.id));
      }
    }
  } catch (err) {
    try {
      await db.executeSql(
        `INSERT OR REPLACE INTO cajas (
          id, estado, saldo_inicial, saldo_final, fecha_apertura, fecha
        ) VALUES (?, ?, ?, ?, ?, ?)`,
        [String(caja.id), estado, saldoIni, saldoFin, fecha, fecha]
      );
    } catch (e2) {
      console.log('saveCajaLocal fallback error:', e2);
    }
  }
}

export async function saveMovimientoLocal(db, m, cajaId = null, estadoMovil = 'sincronizado') {
  if (!m || !m.id) return;
  // Respetar SIEMPRE el caja_id propio del movimiento si ya existe; usar cajaId solo como fallback
  const targetCajaId = m.caja_id || m.idCaja || cajaId || null;
  const fecha = m.fecha || m.horaDispositivo || new Date().toISOString();
  const cid = targetCajaId ? String(targetCajaId) : null;
  const tipo = m.tipo || 'ingreso';
  const desc = m.descripcion || '';
  const monto = Number(m.monto != null ? m.monto : m.valor) || 0;
  const lat = m.latitud != null ? String(m.latitud) : null;
  const lng = m.longitud != null ? String(m.longitud) : null;
  const conceptoId = m.concepto_id != null ? Number(m.concepto_id) : null;
  const conceptoNombre = m.concepto_nombre || null;
  const evidenciaPath = m.evidencia_path || null;

  try {
    await db.executeSql(
      `INSERT OR REPLACE INTO movimientos (
        id, tipo, descripcion, monto, fecha, horaDispositivo, idCaja, caja_id, estadoMovil, latitud, longitud,
        concepto_id, concepto_nombre, evidencia_path
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [String(m.id), tipo, desc, monto, fecha, fecha, cid, cid, estadoMovil, lat, lng, conceptoId, conceptoNombre, evidenciaPath]
    );
  } catch (err) {
    try {
      await db.executeSql(
        `INSERT OR REPLACE INTO movimientos (
          id, tipo, descripcion, monto, fecha, horaDispositivo, idCaja, caja_id, estadoMovil
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [String(m.id), tipo, desc, monto, fecha, fecha, cid, cid, estadoMovil]
      );
    } catch (e2) {
      console.log('saveMovimientoLocal fallback error:', e2);
    }
  }
}

async function getCajaActualLocal(db) {
  try {
    let userId = null;
    try {
      const p = await getData(db, `SELECT valor FROM parametrizacion WHERE id = 5 LIMIT 1`);
      userId = p?.[0]?.valor || null;
    } catch { }

    let rows = [];
    if (userId) {
      try {
        rows = await getData(
          db,
          `SELECT * FROM cajas WHERE estado = 'abierta' AND (usuario_id = ? OR usuario_id IS NULL OR usuario_id = '') ORDER BY COALESCE(fecha_apertura, fecha) DESC LIMIT 1`,
          [userId]
        );
      } catch { }
    }
    if (!rows || rows.length === 0) {
      try {
        rows = await getData(
          db,
          `SELECT * FROM cajas WHERE estado = 'abierta' ORDER BY COALESCE(fecha_apertura, fecha) DESC LIMIT 1`
        );
      } catch { }
    }
    if (rows && rows.length > 0) {
      return await computeCajaSaldo(db, rows[0]);
    }
  } catch (err) {
    console.log('getCajaActualLocal error:', err);
  }
  return null;
}

async function reconcileCajaMovementsIfNeeded(db, cajaId) {
  if (!cajaId) return;
  try {
    const localRes = await getData(
      db,
      `SELECT COUNT(*) AS cnt FROM movimientos WHERE (idCaja = ? OR caja_id = ?) AND estadoMovil = 'sincronizado'`,
      [String(cajaId), String(cajaId)]
    );
    const localCount = Number(localRes?.[0]?.cnt || 0);

    const { count: remoteCount, error: countErr } = await supabase
      .from('cash_movements')
      .select('id', { count: 'exact', head: true })
      .eq('caja_id', cajaId);

    if (!countErr && remoteCount != null && localCount !== remoteCount) {
      const { data: movements, error: movErr } = await supabase
        .from('cash_movements')
        .select('*')
        .eq('caja_id', cajaId)
        .order('fecha', { ascending: false });

      if (!movErr && Array.isArray(movements)) {
        const remoteIds = movements.map(m => String(m.id));
        if (remoteIds.length > 0) {
          const pl = remoteIds.map(() => '?').join(',');
          await db.executeSql(
            `DELETE FROM movimientos WHERE (idCaja = ? OR caja_id = ?) AND estadoMovil = 'sincronizado' AND id NOT IN (${pl})`,
            [String(cajaId), String(cajaId), ...remoteIds]
          );
        } else {
          await db.executeSql(
            `DELETE FROM movimientos WHERE (idCaja = ? OR caja_id = ?) AND estadoMovil = 'sincronizado'`,
            [String(cajaId), String(cajaId)]
          );
        }
        for (const m of movements) {
          await saveMovimientoLocal(db, m, cajaId, 'sincronizado');
        }
      }
    }
  } catch (e) {
    console.log('reconcileCajaMovementsIfNeeded error:', e);
  }
}

export async function getCajaActual() {
  const db = await getDbConnection();

  // 1. Si no hay conexión (Offline-First), consultar SQLite de inmediato sin tocar Supabase
  try {
    const net = await NetInfo.fetch();
    if (!net.isConnected) {
      return await getCajaActualLocal(db);
    }
  } catch { }

  // 2. Si hay conexión, consultar Supabase
  try {
    const session = await ensureAuthenticatedSession();
    const userId = session?.user?.id;
    if (userId) {
      const tz = getDeviceTimezone();

      // Transición JIT: auto-cierra caja del día previo y resuelve caja de hoy
      try {
        const { data: jitData, error: jitError } = await supabase.rpc('rpc_check_or_open_caja', {
          p_user_id: userId,
          p_timezone: tz,
        });

        if (!jitError && jitData?.success && jitData?.caja) {
          await saveCajaLocal(db, jitData.caja, userId);

          // Si la caja de hoy es nueva, reconciliar SQLite para purgar cualquier
          // movimiento sincronizado que hubiera quedado mal etiquetado con el id de esta caja nueva
          try {
            const { data: serverMovs } = await supabase
              .from('cash_movements')
              .select('id')
              .eq('caja_id', jitData.caja.id);

            const validIds = (serverMovs || []).map(sm => String(sm.id));
            if (validIds.length > 0) {
              const pl = validIds.map(() => '?').join(',');
              await db.executeSql(
                `DELETE FROM movimientos WHERE (idCaja = ? OR caja_id = ?) AND estadoMovil = 'sincronizado' AND id NOT IN (${pl})`,
                [String(jitData.caja.id), String(jitData.caja.id), ...validIds]
              );
            } else {
              await db.executeSql(
                `DELETE FROM movimientos WHERE (idCaja = ? OR caja_id = ?) AND estadoMovil = 'sincronizado'`,
                [String(jitData.caja.id), String(jitData.caja.id)]
              );
            }
          } catch (eClean) {
            console.log('Error reconciliando movimientos de nueva caja en SQLite:', eClean);
          }

          await reconcileCajaMovementsIfNeeded(db, jitData.caja.id);
          return await computeCajaSaldo(db, jitData.caja);
        } else if (jitData?.caja_cerrada_hoy) {
          try {
            await db.executeSql(`UPDATE cajas SET estado = 'cerrada' WHERE usuario_id = ?`, [userId]);
          } catch {}
          return null;
        }
      } catch (eJit) {
        console.log('rpc_check_or_open_caja fallback query:', eJit);
      }

      const { data, error } = await supabase
        .from('cajas')
        .select('*')
        .eq('usuario_id', userId)
        .eq('estado', 'abierta')
        .order('fecha_apertura', { ascending: false })
        .limit(1)
        .maybeSingle();

      if (!error) {
        if (data) {
          await saveCajaLocal(db, data, userId);
          await reconcileCajaMovementsIfNeeded(db, data.id);
          return await computeCajaSaldo(db, data);
        } else {
          // Servidor confirma que no hay caja abierta
          try {
            await db.executeSql(`UPDATE cajas SET estado = 'cerrada' WHERE usuario_id = ?`, [userId]);
          } catch { }
          return null;
        }
      }
    }
  } catch (err) {
    console.log('getCajaActual: red o servidor error, usando fallback SQLite local:', err);
  }

  // 3. Fallback a SQLite local si la consulta a red falló
  return await getCajaActualLocal(db);
}

export async function getHistorialCajas(limit = 20, offset = 0) {
  const db = await getDbConnection();

  try {
    const net = await NetInfo.fetch();
    if (net.isConnected) {
      const session = await ensureAuthenticatedSession();
      const userId = session?.user?.id;
      if (userId) {
        const { data, error } = await supabase
          .from('cajas')
          .select('id, estado, saldo_inicial, saldo_final, fecha_apertura, fecha_cierre')
          .eq('usuario_id', userId)
          .order('fecha_apertura', { ascending: false })
          .range(offset, offset + limit - 1);

        if (!error && data) {
          for (const c of data) {
            await saveCajaLocal(db, c, userId);
          }
          return data;
        }
      }
    }
  } catch (err) {
    console.log('getHistorialCajas: error servidor, usando fallback SQLite:', err);
  }

  // Fallback offline desde SQLite local
  try {
    const rows = await getData(
      db,
      `SELECT id, estado, saldo_inicial, saldo_final, COALESCE(fecha_apertura, fecha) AS fecha_apertura, fecha_cierre FROM cajas ORDER BY COALESCE(fecha_apertura, fecha) DESC LIMIT ? OFFSET ?`,
      [limit, offset]
    );
    return rows || [];
  } catch {
    try {
      return (await getData(
        db,
        `SELECT id, estado, saldo_inicial, saldo_final, fecha_apertura FROM cajas ORDER BY fecha_apertura DESC LIMIT ? OFFSET ?`,
        [limit, offset]
      )) || [];
    } catch {
      return [];
    }
  }
}

export async function checkOrAutoOpenCaja(userId, profile) {
  const db = await getDbConnection();
  const tz = getDeviceTimezone();

  try {
    const { data, error } = await supabase.rpc('rpc_check_or_open_caja', {
      p_user_id: userId,
      p_timezone: tz,
    });
    if (!error && data?.success && data?.caja) {
      await saveCajaLocal(db, data.caja, userId);
      return data.caja;
    }
  } catch (e) {
    console.log('rpc_check_or_open_caja catch:', e);
  }
  return null;
}

export async function checkOrAutoOpenVendedorCaja(userId, profile) {
  return await checkOrAutoOpenCaja(userId, profile);
}

export async function abrirCaja(saldoInicial = 0) {
  const session = await ensureAuthenticatedSession();
  if (!session) throw new Error('No autenticado');
  const userId = session.user.id;

  const { data: profile } = await supabase
    .from('profiles')
    .select('rol, dinero_max_caja, modo_apertura_caja')
    .eq('id', userId)
    .maybeSingle();

  const isAdmin = profile?.rol === 'admin' || profile?.rol === 'superadmin';
  const isVendedorDia = profile?.rol === 'vendedor' && profile?.modo_apertura_caja === 'vendedor_dia';

  if (!isAdmin && !isVendedorDia) {
    throw new Error('Solo el administrador puede realizar la apertura de cajas en modo apertura masiva.');
  }

  const saldoNum = Number(saldoInicial) || 0;

  // Regla de negocio estricta: 1 sola caja abierta a la vez por usuario (admin o vendedor)
  const { data: abiertas } = await supabase
    .from('cajas')
    .select('id')
    .eq('usuario_id', userId)
    .eq('estado', 'abierta');

  if (abiertas && abiertas.length >= 1) {
    throw new Error('Ya tienes una caja abierta actualmente. Solo se permite tener 1 caja abierta a la vez.');
  }

  if (isVendedorDia) {
    const maxCaja = Number(profile?.dinero_max_caja) || 0;
    if (maxCaja > 0 && saldoNum > maxCaja) {
      const userCurr = profile?.currency_code || 'COP';
      throw new Error(`El saldo inicial (${formatCurrency(saldoNum, userCurr)}) excede tu límite permitido por caja (${formatCurrency(maxCaja, userCurr)}).`);
    }
  }

  // Validar que el usuario solo tenga una caja en el día:
  // Si hoy ya tiene una caja cerrada, reabrirla en lugar de crear una nueva
  const todayIso = new Date().toLocaleDateString('en-CA', { timeZone: getDeviceTimezone() });
  const { data: cajaHoy } = await supabase
    .from('cajas')
    .select('*')
    .eq('usuario_id', userId)
    .gte('fecha_apertura', `${todayIso}T00:00:00-05:00`)
    .lte('fecha_apertura', `${todayIso}T23:59:59.999-05:00`)
    .order('fecha_apertura', { ascending: false })
    .limit(1)
    .maybeSingle();

  if (cajaHoy) {
    if (cajaHoy.estado === 'cerrada') {
      throw new Error('Tu caja del día de hoy ya se encuentra cerrada. Solo tu administrador puede realizar la reapertura de tu caja.');
    } else {
      return cajaHoy;
    }
  }

  const userCurrency = profile?.currency_code || 'COP';
  const { data, error } = await supabase
    .from('cajas')
    .insert([{
      usuario_id: userId,
      estado: 'abierta',
      saldo_inicial: saldoNum,
      saldo_final: saldoNum,
      currency_code: userCurrency,
    }])
    .select()
    .single();
  if (error) throw error;

  // Guardar inmediatamente en SQLite local con estado 'abierta'
  if (data) {
    const db = await getDbConnection();
    await saveCajaLocal(db, data, userId);
  }

  return data;
}

/**
 * Registra no pagos masivos para clientes sin tramitar antes del cierre de caja
 * No genera dinero recibido, no incrementa saldo de caja, respeta idempotencia.
 */
export async function registrarNoPagosMasivos(facturasIds) {
  if (!facturasIds || facturasIds.length === 0) {
    return { count: 0, processed: [] };
  }
  const db = await getDbConnection();
  const caja = await getCajaActual();
  const currentCajaId = caja?.id || null;
  const nowIso = new Date().toISOString();
  const processed = [];

  let nextConsecutivo = 1;
  try {
    const r = await getData(db, 'SELECT valor FROM consecutivoTramitado WHERE id = 1');
    if (r && r.length > 0) nextConsecutivo = parseInt(r[0].valor || 0) + 1;
  } catch {}

  for (const fid of facturasIds) {
    try {
      const factRows = await getData(db, `SELECT * FROM facturas WHERE id = ?`, [String(fid)]);
      if (!factRows || factRows.length === 0) continue;
      const f = factRows[0];
      const clienteDesc = `${f.nombreUno || ''} ${f.apellidoUno || ''}`.trim() || 'Cliente';

      // Verificar si ya tiene no pago registrado
      const existePago = await getData(
        db,
        `SELECT id FROM pagos WHERE idFactura = ? AND (tipo = 'nopago' OR estadoMovil = 'actualizado') AND date(substr(horaDispositivo,1,10)) = date('now','localtime')`,
        [String(fid)]
      );
      if (existePago && existePago.length > 0) {
        await db.executeSql(`UPDATE facturas SET estadoMovil = 'actualizado' WHERE id = ?`, [String(fid)]);
        continue;
      }

      const idInsert = -Date.now() - Math.floor(Math.random() * 1000);
      const consecutivo = nextConsecutivo++;

      // 1. Actualizar estadoMovil en factura
      await db.executeSql(
        `UPDATE facturas SET estadoMovil = 'actualizado', consecutivoTramitado = ?, ordenRuta = ? WHERE id = ?`,
        [consecutivo, consecutivo, String(fid)]
      );

      // 2. Insertar pago con monto 0
      await db.executeSql(
        `INSERT OR REPLACE INTO pagos (
          id, tipo, valor, horaDispositivo, idFactura, valorFactura, estadoMovil, nombre, secuencia_pago, idCaja
        ) VALUES (?, 'nopago', 0, ?, ?, 0, 'actualizado', ?, ?, ?)`,
        [idInsert, nowIso, String(fid), clienteDesc, consecutivo, currentCajaId]
      );

      // 3. Insertar detalleCaja
      await db.executeSql(
        `INSERT OR REPLACE INTO detallesCaja (
          id, facturaId, valor, fecha, tipo, hora_dispositivo, nombre, nopago_factura_venta_id, editable
        ) VALUES (?, ?, 0, ?, 'nopago', ?, ?, ?, 'true')`,
        [idInsert, String(fid), nowIso.slice(0, 10), nowIso, clienteDesc, `${fid}_${idInsert}`]
      );

      // 4. Insertar movimiento con monto 0 (no incrementa saldo_final)
      await db.executeSql(
        `INSERT OR REPLACE INTO movimientos (
          id, descripcion, monto, horaDispositivo, tipo, estadoMovil, idCaja, fecha, idFactura, cliente_nombre
        ) VALUES (?, ?, 0, ?, 'nopago', 'actualizado', ?, ?, ?, ?)`,
        [idInsert, `No pago: ${clienteDesc}`, nowIso, currentCajaId, nowIso, String(fid), clienteDesc]
      );

      processed.push(fid);
    } catch (itemErr) {
      console.log(`Error registrando no pago masivo para factura ${fid}:`, itemErr);
    }
  }

  try {
    await db.executeSql('INSERT OR REPLACE INTO consecutivoTramitado (id, valor) VALUES (1, ?)', [nextConsecutivo]);
  } catch {}

  eventBus.emit(EVENTS.PAYMENT_REGISTERED);
  eventBus.emit(EVENTS.MOVEMENT_CHANGED);

  try {
    const { SyncWithSupabase } = require('../utils/sync');
    SyncWithSupabase(false, () => {});
  } catch {}

  return { count: processed.length, processed };
}

/**
 * Cuenta cuantos registros pendientes de sincronizar existen en SQLite local
 */
export async function exportPendingBackup() {
  const db = await getDbConnection();
  const safeQuery = async (sql) => {
    try {
      return (await getData(db, sql)) || [];
    } catch {
      return [];
    }
  };

  const movimientos = await safeQuery(
    `SELECT * FROM movimientos WHERE estadoMovil IN ('actualizado', 'enviando') OR id < 0`
  );
  const ventas_pendientes = await safeQuery(
    `SELECT * FROM ventas_pendientes WHERE estado IN ('pendiente', 'enviando')`
  );
  const pagos = await safeQuery(
    `SELECT * FROM pagos WHERE estadoMovil IN ('actualizado', 'enviando')`
  );

  const total = movimientos.length + ventas_pendientes.length + pagos.length;

  return {
    exported_at: new Date().toISOString(),
    total_pending: total,
    counts: {
      movimientos: movimientos.length,
      ventas_pendientes: ventas_pendientes.length,
      pagos: pagos.length,
    },
    data: {
      movimientos,
      ventas_pendientes,
      pagos,
    },
  };
}

export async function getPendingSyncCount() {
  const db = await getDbConnection();
  let count = 0;

  try {
    const movs = await getData(
      db,
      `SELECT COUNT(*) as c FROM movimientos
       WHERE estadoMovil IN ('actualizado', 'enviando')`
    );
    count += Number(movs?.[0]?.c || 0);
  } catch {}

  try {
    const ventas = await getData(
      db,
      `SELECT COUNT(*) as c FROM ventas_pendientes WHERE estado IN ('pendiente', 'enviando')`
    );
    count += Number(ventas?.[0]?.c || 0);
  } catch {}

  try {
    const pagos = await getData(
      db,
      `SELECT COUNT(*) as c FROM pagos
       WHERE estadoMovil IN ('actualizado', 'enviando')`
    );
    count += Number(pagos?.[0]?.c || 0);
  } catch {}

  return count;
}

export async function cerrarCaja(cajaId, { validateRoute = false } = {}) {
  // 1. Validar que no haya registros pendientes por sincronizar
  const pendingCount = await getPendingSyncCount();
  if (pendingCount > 0) {
    throw new Error(
      `Tienes ${pendingCount} movimiento(s) guardado(s) en tu teléfono pendientes por enviar. Activa tu internet y presiona 'Sincronizar' para asegurar tu dinero antes de cerrar la caja.`
    );
  }

  // 1.1 Si se solicita validación de ruta (cierre de vendedor), validar clientes pendientes
  if (validateRoute) {
    try {
      const db = await getDbConnection();
      const pend = await getData(db, `SELECT COUNT(*) as c FROM facturas WHERE estadoMovil = 'pendiente' AND saldo > 0`);
      const pendCount = Number(pend?.[0]?.c || 0);
      if (pendCount > 0) {
        throw new Error(
          `Aún tienes ${pendCount} cliente(s) por visitar hoy. Termina tu recorrido o registra los cobros antes de cerrar la caja.`
        );
      }
    } catch (e) {
      if (e.message && e.message.includes('cliente(s) por visitar')) {
        throw e;
      }
    }
  }

  // 2. Exigir conexión a internet para cerrar y cuadrar con el servidor
  let isConnected = false;
  try {
    const net = await NetInfo.fetch();
    isConnected = !!net.isConnected;
  } catch {}

  if (!isConnected) {
    throw new Error(
      'Necesitas conexión a internet para poder cerrar tu caja y cuadrar las cuentas del día. Activa tus datos móviles o conéctate a una red Wi-Fi e inténtalo de nuevo.'
    );
  }

  // 3. Invocar RPC rpc_close_box (valida que ningún subordinado tenga caja abierta y calcula saldo atómicamente)
  const { data: rpcRes, error: rpcErr } = await supabase.rpc('rpc_close_box', {
    p_caja_id: cajaId,
  });

  if (rpcErr) {
    throw new Error(rpcErr.message || 'Error cerrando la caja en el servidor');
  }

  const saldoFinal = rpcRes?.saldo_final || 0;
  const fechaCierre = new Date().toISOString();

  // 4. Actualizar inmediatamente en SQLite local con estado 'cerrada' y reiniciar tramitados de la jornada
  try {
    const db = await getDbConnection();
    await db.executeSql(
      `UPDATE cajas SET estado = 'cerrada', fecha_cierre = ?, saldo_final = ? WHERE id = ?`,
      [fechaCierre, saldoFinal, String(cajaId)]
    );
    await resetTramitadosForNewCaja(db, null);
  } catch (e) {
    console.log('Error actualizando cierre de caja local:', e);
  }

  return { id: cajaId, estado: 'cerrada', saldo_final: saldoFinal, fecha_cierre: fechaCierre };
}

export async function getMovimientosCajaCount(cajaId) {
  if (!cajaId) return 0;
  try {
    const db = await getDbConnection();
    const rows = await getData(
      db,
      `SELECT COUNT(*) AS cnt FROM movimientos WHERE (idCaja = ? OR caja_id = ?)`,
      [String(cajaId), String(cajaId)]
    );
    return Number(rows?.[0]?.cnt || 0);
  } catch {
    return 0;
  }
}

export async function getMovimientosCaja(cajaId, limit = 50, offset = 0, forceRemote = false) {
  if (!cajaId) return [];
  const db = await getDbConnection();

  // 1. OFFLINE-FIRST: Leer de inmediato desde SQLite local para respuesta instantánea (si no se forzó consulta remota)
  if (!forceRemote) {
    try {
      const rows = await getData(
        db,
        `SELECT id, tipo, descripcion, monto, COALESCE(horaDispositivo, fecha) AS fecha, estadoMovil
         FROM movimientos
         WHERE (idCaja = ? OR caja_id = ?)
         ORDER BY COALESCE(horaDispositivo, fecha) DESC
         LIMIT ? OFFSET ?`,
        [String(cajaId), String(cajaId), limit, offset]
      );
      if (rows && rows.length > 0) return rows;
    } catch (err) {
      console.log('getMovimientosCaja local query error:', err);
    }
  }

  // 2. Si no había datos locales o se forzó refresco, consultar Supabase
  try {
    const net = await NetInfo.fetch();
    if (net.isConnected) {
      const { data, error } = await supabase
        .from('cash_movements')
        .select('id, tipo, descripcion, monto, fecha')
        .eq('caja_id', cajaId)
        .order('fecha', { ascending: false })
        .range(offset, offset + limit - 1);

      if (!error && Array.isArray(data)) {
        // Reconciliar SQLite solo si obtuvimos la lista completa (offset 0 y menos filas que el límite);
        // si hay paginación (data.length >= limit o offset > 0), no borrar movimientos de otras páginas.
        if (offset === 0 && data.length < limit) {
          try {
            const remoteIds = data.map(m => String(m.id));
            if (remoteIds.length > 0) {
              const pl = remoteIds.map(() => '?').join(',');
              await db.executeSql(
                `DELETE FROM movimientos WHERE (idCaja = ? OR caja_id = ?) AND estadoMovil = 'sincronizado' AND id NOT IN (${pl})`,
                [String(cajaId), String(cajaId), ...remoteIds]
              );
            } else {
              await db.executeSql(
                `DELETE FROM movimientos WHERE (idCaja = ? OR caja_id = ?) AND estadoMovil = 'sincronizado'`,
                [String(cajaId), String(cajaId)]
              );
            }
          } catch (eRec) {
            console.log('getMovimientosCaja reconciliacion SQLite error:', eRec);
          }
        }

        for (const m of data) {
          await saveMovimientoLocal(db, m, cajaId, 'sincronizado');
        }
        return data;
      }
    }
  } catch (err) {
    console.log('getMovimientosCaja: error servidor, usando fallback SQLite:', err);
  }

  // Fallback final a SQLite
  try {
    const rows = await getData(
      db,
      `SELECT id, tipo, descripcion, monto, COALESCE(horaDispositivo, fecha) AS fecha, estadoMovil
       FROM movimientos
       WHERE (idCaja = ? OR caja_id = ?)
       ORDER BY COALESCE(horaDispositivo, fecha) DESC
       LIMIT ? OFFSET ?`,
      [String(cajaId), String(cajaId), limit, offset]
    );
    return rows || [];
  } catch {
    return [];
  }
}
